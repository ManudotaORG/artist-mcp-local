/**
 * Google Calendar: supporting evidence, like Gmail. An event corroborates a
 * page; it is never the working unit.
 */

import { GraphError, ScopeError } from './client.js';
import { recordWrite, type RecordWrite } from './audit.js';

const failure = (message: string): GraphError => new GraphError(message, false);

type CalendarTime = { dateTime?: string; date?: string; timeZone?: string };

export type CalendarEvent = {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: CalendarTime;
  end?: CalendarTime;
  recurringEventId?: string;
  attendees?: { email?: string; displayName?: string; responseStatus?: string; self?: boolean }[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
  colorId?: string;
  etag?: string;
  /** Present on the master of a recurring series, never on one occurrence. */
  recurrence?: string[];
  eventType?: string;
};

/**
 * Google's event palette, by the names its Calendar UI shows; `/colors` returns
 * only hex.
 */
const EVENT_COLORS = {
  '1': 'Lavender',
  '2': 'Sage',
  '3': 'Grape',
  '4': 'Flamingo',
  '5': 'Banana',
  '6': 'Tangerine',
  '7': 'Peacock',
  '8': 'Graphite',
  '9': 'Blueberry',
  '10': 'Basil',
  '11': 'Tomato',
} as const;

export const COLOR_NAMES = Object.values(EVENT_COLORS) as [string, ...string[]];

/**
 * An event without its own colour shows its calendar's, from a different
 * palette: said as such, not matched to the nearest.
 */
export const colorName = (colorId: string | undefined | null): string =>
  colorId ? (EVENT_COLORS as Record<string, string>)[colorId] ?? `colour ${colorId}` : 'calendar default';

/** A colour name to Google's id, or null for `default`. Refuses anything else. */
export const colorIdFor = (name: unknown): string | null => {
  if (typeof name !== 'string') throw failure('color must be one of the event colours, by name.');
  if (name.trim().toLowerCase() === 'default') return null;
  const found = Object.entries(EVENT_COLORS).find(
    ([, n]) => n.toLowerCase() === name.trim().toLowerCase(),
  );
  if (!found) {
    throw failure(`"${name}" is not a Google Calendar event colour. The colours are ${COLOR_NAMES.join(', ')}.`);
  }
  return found[0];
};

/**
 * `primary` or an email-shaped address; checked because it is a caller-supplied
 * path segment.
 */
const CALENDAR_ID = /^[A-Za-z0-9._%+@#-]{1,320}$/;
const MALFORMED_CALENDAR_ID =
  "calendar_id is malformed. Pass a calendar's id as list_calendars returns it, not its name.";
/** Event ids are base32hex-ish; recurring instances append `_<timestamp>`. */
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;

/**
 * Normalise a Calendar time. An event carries `dateTime` (timed) or `date`
 * (all-day), never both; reading only `dateTime` silently drops every all-day
 * event.
 */
export function eventTime(t: CalendarTime | undefined): {
  value: string | null;
  all_day: boolean;
  time_zone: string | null;
} {
  if (!t) return { value: null, all_day: false, time_zone: null };
  if (t.date) return { value: t.date, all_day: true, time_zone: t.timeZone ?? null };
  return { value: t.dateTime ?? null, all_day: false, time_zone: t.timeZone ?? null };
}

/**
 * Times are returned as the API states them, always paired with their zone,
 * never rendered into an ambient local time.
 */
export function shapeEvent(e: CalendarEvent) {
  const start = eventTime(e.start);
  const end = eventTime(e.end);
  return {
    id: e.id,
    summary: e.summary ?? "(no title)",
    status: e.status ?? null,
    location: e.location ?? null,
    start: start.value,
    end: end.value,
    all_day: start.all_day,
    time_zone: start.time_zone ?? end.time_zone,
    // Present only on an instance of a recurring series, which is worth saying:
    // "every Tuesday" and "this Tuesday" are different claims about a page.
    recurring: Boolean(e.recurringEventId),
    color: colorName(e.colorId),
  };
}

/** Events returned per call, and how many occurrences of one series may fill it. */
const PAGE = 25;
const MAX_PER_SERIES = 3;

/**
 * Keep at most `limit` occurrences of any recurring series, so a weekly
 * rehearsal cannot crowd out the rest. Non-recurring events are never thinned,
 * and the dropped count is returned.
 */
export function thinRecurring(
  events: CalendarEvent[],
  limit: number,
): { kept: CalendarEvent[]; omitted: number } {
  const seen = new Map<string, number>();
  const kept: CalendarEvent[] = [];
  let omitted = 0;

  for (const e of events) {
    const series = e.recurringEventId;
    if (!series) {
      kept.push(e);
      continue;
    }
    const n = (seen.get(series) ?? 0) + 1;
    seen.set(series, n);
    if (n <= limit) kept.push(e);
    else omitted += 1;
  }
  return { kept, omitted };
}

/** Fetched wide and thinned after, or one weekly series fills the page. */
export const FETCHED = 100;

/** What a search asks for, checked, with the default window filled in. */
export function eventSearch(
  rawCalendarId: unknown,
  rawQuery: unknown,
  rawTimeMin: unknown,
  rawTimeMax: unknown,
) {
  const calendarId = typeof rawCalendarId === "string" && rawCalendarId.trim()
    ? rawCalendarId.trim()
    : "primary";
  if (!CALENDAR_ID.test(calendarId)) {
    throw failure(MALFORMED_CALENDAR_ID);
  }

  const iso = (v: unknown, fallback: string): string => {
    if (typeof v !== "string" || !v.trim()) return fallback;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw failure(`Not a date: ${v}`);
    return d.toISOString();
  };

  // The default window opens slightly in the past: a page about last week still
  // needs its evidence.
  const now = Date.now();
  return {
    calendarId,
    timeMin: iso(rawTimeMin, new Date(now - 7 * 86_400_000).toISOString()),
    timeMax: iso(rawTimeMax, new Date(now + 365 * 86_400_000).toISOString()),
    query: typeof rawQuery === "string" ? rawQuery.slice(0, 500).trim() : "",
  };
}

/** The events one search answers with, thinned, and how many it left out. */
export function eventPage(items: CalendarEvent[]) {
  // Cancelled instances of a series are dropped; read_event still reports
  // status by id.
  const live = items.filter((e) => e.status !== "cancelled");

  const { kept, omitted } = thinRecurring(live, MAX_PER_SERIES);
  return {
    events: kept.slice(0, PAGE).map(shapeEvent),
    // Stated rather than silent: "nothing else is booked" and "the rest of the
    // page was rehearsals" are different answers about a musician's diary.
    omitted_occurrences: omitted + Math.max(0, kept.length - PAGE),
  };
}

/** The event a caller named, checked before it reaches a request. */
export function eventAddress(rawEventId: unknown, rawCalendarId: unknown) {
  if (typeof rawEventId !== "string" || !EVENT_ID.test(rawEventId)) {
    throw failure("event_id is missing or malformed.");
  }
  const calendarId = typeof rawCalendarId === "string" && rawCalendarId.trim()
    ? rawCalendarId.trim()
    : "primary";
  if (!CALENDAR_ID.test(calendarId)) {
    throw failure(MALFORMED_CALENDAR_ID);
  }

  return { calendarId, eventId: rawEventId };
}

export function eventInFull(e: CalendarEvent) {
  return {
    ...shapeEvent(e),
    description: e.description ?? null,
    organizer: e.organizer?.email ?? e.organizer?.displayName ?? null,
    attendees: (e.attendees ?? []).map((a) => ({
      email: a.email ?? null,
      name: a.displayName ?? null,
      response: a.responseStatus ?? null,
    })),
  };
}

/**
 * The answer of a connection that cannot list calendars, or the error itself:
 * only that one gap can be worked around.
 */
export const partialCalendars = (err: unknown) => {
  if (!(err instanceof ScopeError && err.optional)) throw err;
  return {
    calendars: [],
    complete: false,
    // Phrased for the reader of an answer, not for a log. Whatever calls
    // this has to be able to repeat it verbatim beside its own result.
    limitation:
      'Only the primary calendar could be searched: this Google connection ' +
      'was made before artist-mcp could see your calendar list. Anything on ' +
      'another calendar would not have been found. Run `artist-mcp connect ' +
      'google` to widen it.',
  };
};

// ------------------------------------------------------- creating an event

/**
 * The fields that define an event, in a fixed order: the confirmation token and
 * the idempotency id are hashes of this.
 */
export type EventDraft = {
  calendar_id: string;
  summary: string;
  /** `YYYY-MM-DD` for an all-day event, or an RFC3339 datetime. */
  start: string;
  end: string;
  /** IANA name. Required for a timed event, meaningless for an all-day one. */
  time_zone: string | null;
  location: string | null;
  description: string | null;
  /**
   * Google's colour id, or null for the calendar's own. Absent from
   * `canonical`, which would change every existing id.
   */
  color_id?: string | null;
};

const canonical = (d: EventDraft): string =>
  [
    d.calendar_id,
    d.summary,
    d.start,
    d.end,
    d.time_zone ?? '',
    d.location ?? '',
    d.description ?? '',
  ].join(' ');

/**
 * Google accepts a client-set event id, so a retry collides with 409 instead of
 * double-booking. base32hex, 5 to 1024 characters.
 */
const base32hex = (bytes: Uint8Array): string => {
  const alphabet = '0123456789abcdefghijklmnopqrstuv';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
};

const digest = async (prefix: string, draft: EventDraft): Promise<string> => {
  const data = new TextEncoder().encode(`${prefix} ${canonical(draft)}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return base32hex(new Uint8Array(hash));
};

/**
 * The event's id in Google, derived from the payload alone, never from a
 * confirmation, so double-booking protection does not depend on one.
 */
export const ARTIST_ID_PREFIX = 'artist';

export const idempotencyId = async (draft: EventDraft): Promise<string> =>
  // Prefixed and trimmed to 160 bits. The prefix marks an event this tool
  // created, which is what lets it be deleted in one call.
  `${ARTIST_ID_PREFIX}${(await digest('event', draft)).slice(0, 32)}`;

/**
 * Anything a page left unsettled. Case-sensitive for the placeholder words
 * ("Unknown Pleasures tribute night" is a real title); a field that is only the
 * word is caught in any case.
 */
const PLACEHOLDERS = ['UNKNOWN', 'TBC', 'TBD', 'T.B.C', 'T.B.D'];
const unsettled = (value: string): boolean => {
  const trimmed = value.trim();
  if (PLACEHOLDERS.some((word) => trimmed.toUpperCase() === word)) return true;
  if (/\?\?+/.test(trimmed)) return true;
  return PLACEHOLDERS.some((word) =>
    new RegExp(`(^|[^A-Za-z])${word.replace(/\./g, '\\.')}([^A-Za-z]|$)`).test(trimmed),
  );
};

/**
 * Refuse to write a value the notebook has not settled. Here rather than only
 * in a playbook: a playbook governs a session, this governs the write.
 */
export const refuseUnsettled = (draft: EventDraft): void => {
  const fields: [string, string | null][] = [
    ['title', draft.summary],
    ['start', draft.start],
    ['end', draft.end],
    ['location', draft.location],
    ['notes', draft.description],
  ];
  for (const [name, value] of fields) {
    if (value && unsettled(value)) {
      throw failure(
        `The ${name} is not settled - it still reads "${value.trim()}". A calendar ` +
          'event is durable and other people see it, so an unsettled value is not ' +
          'written. Settle it on the page first, then ask again.',
      );
    }
  }
};

/** Shape-check what a caller gave us, before any of it is hashed or written. */
export const draftFrom = (params: Record<string, unknown>): EventDraft => {
  const text = (v: unknown, name: string, required: boolean): string | null => {
    if (v === undefined || v === null || v === '') {
      if (required) throw failure(`${name} is required to create an event.`);
      return null;
    }
    if (typeof v !== 'string') throw failure(`${name} must be text.`);
    if (v.length > 1024) throw failure(`${name} is too long.`);
    return v.trim();
  };

  const calendarId = text(params.calendar_id, 'calendar_id', false) ?? 'primary';
  if (!CALENDAR_ID.test(calendarId)) throw failure(MALFORMED_CALENDAR_ID);

  const start = text(params.start, 'start', true) as string;
  const end = text(params.end, 'end', true) as string;
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(start);

  if (allDay !== /^\d{4}-\d{2}-\d{2}$/.test(end)) {
    throw failure(
      'start and end must be the same kind: both dates for an all-day event, or ' +
        'both date-times.',
    );
  }
  if (!allDay) {
    for (const [name, value] of [['start', start], ['end', end]] as const) {
      if (Number.isNaN(new Date(value).getTime())) throw failure(`${name} is not a date-time.`);
    }
  }

  // A timed event must carry its zone: an assumed one writes a gig an hour out.
  const timeZone = text(params.time_zone, 'time_zone', false);
  if (!allDay && !timeZone) {
    throw failure(
      'time_zone is required for a timed event, as an IANA name such as ' +
        'Europe/Madrid. Without it the time is guesswork, and a gig written an ' +
        'hour out looks exactly like a correct one.',
    );
  }

  if (new Date(end).getTime() < new Date(start).getTime()) {
    throw failure('The event ends before it starts.');
  }

  // Google treats an all-day `end.date` as exclusive, so `end` equal to `start`
  // is an empty range; a timed event of zero length is refused too.
  if (end === start) {
    throw failure(
      allDay
        ? `An all-day event ends on the following day: Google reads the end date as ` +
            `exclusive, so a single day on ${start} is start ${start}, end ` +
            `${new Date(new Date(start).getTime() + 86_400_000).toISOString().slice(0, 10)}.`
        : 'The event starts and ends at the same moment. Give it a duration.',
    );
  }

  return {
    calendar_id: calendarId,
    summary: text(params.summary, 'summary', true) as string,
    start,
    end,
    time_zone: allDay ? null : timeZone,
    location: text(params.location, 'location', false),
    description: text(params.description, 'description', false),
    color_id: params.color === undefined || params.color === null || params.color === ''
      ? null
      : colorIdFor(params.color),
  };
};

/** How an event reads to a person checking it against a page. */
export const renderDraft = (draft: EventDraft): string => {
  const allDay = draft.time_zone === null;
  const lines = [
    `Title:    ${draft.summary}`,
    allDay
      ? `When:     ${draft.start} to ${draft.end} (all day)`
      : `When:     ${draft.start} to ${draft.end} (${draft.time_zone})`,
  ];
  if (draft.location) lines.push(`Where:    ${draft.location}`);
  if (draft.description) lines.push(`Notes:    ${draft.description}`);
  if (draft.color_id) lines.push(`Colour:   ${colorName(draft.color_id)}`);
  lines.push(`Calendar: ${draft.calendar_id}`);
  return lines.join('\n');
};

/** The Google payload for a draft, id included. Shared so a create and a
 * reschedule cannot drift into writing different shapes for the same values. */
export const eventBody = async (draft: EventDraft) => {
  const allDay = draft.time_zone === null;
  return {
    id: await idempotencyId(draft),
    summary: draft.summary,
    start: allDay ? { date: draft.start } : { dateTime: draft.start, timeZone: draft.time_zone },
    end: allDay ? { date: draft.end } : { dateTime: draft.end, timeZone: draft.time_zone },
    ...(draft.location ? { location: draft.location } : {}),
    ...(draft.description ? { description: draft.description } : {}),
    ...(draft.color_id ? { colorId: draft.color_id } : {}),
  };
};

// -------------------------------------------------------- removing an event

/**
 * The events no change or removal should reach, whoever made them: someone
 * else's invitation, a whole recurring series, an entry that is not an ordinary
 * event. Every path that writes to an existing event goes through it.
 */
const refuseUnchangeable = (event: CalendarEvent, verb: string): CalendarEvent => {
  // Your copy of someone else's invitation. Editing it changes nothing for
  // them, and deleting it is declining, which is a message to the organiser.
  // Google leaves `self` out when the organiser is someone else; it never says
  // false, so anything but true counts.
  if (event.organizer && event.organizer.self !== true && (event.attendees ?? []).some((a) => a.self)) {
    throw failure(
      `That event is an invitation from ${event.organizer.displayName ?? event.organizer.email ?? 'someone else'}, ` +
        `so it cannot be ${verb} here. Respond to it in Google Calendar.`,
    );
  }
  if (event.recurrence) {
    throw failure(
      `That is a whole recurring series, which cannot be ${verb} here: a mistake ` +
        'would rewrite every occurrence at once. Name one occurrence instead; ' +
        'list_events returns them separately.',
    );
  }
  // `default` from one Google service, `DEFAULT` from the other.
  if (event.eventType && event.eventType.toLowerCase() !== 'default') {
    throw failure(`That is a ${event.eventType} entry, not an ordinary event, so it cannot be ${verb} here.`);
  }
  return event;
};

/**
 * An instant, written in the zone it belongs to: Google often answers in UTC,
 * and printed beside the event's zone it reads as local time.
 */
const inZone = (value: string | null, zone: string | null): string => {
  if (value === null) return 'unknown';
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  if (!zone) return `${at.toISOString().replace('.000Z', 'Z')} (UTC)`;
  try {
    const shown = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(at);
    return `${shown} (${zone})`;
  } catch {
    // An unknown zone name is not a reason to render nothing; say the instant
    // and admit the zone could not be applied.
    return `${at.toISOString().replace('.000Z', 'Z')} (UTC; ${zone} not recognised)`;
  }
};

/** How a deletion reads to someone deciding whether to allow it. */
export const renderExisting = (e: CalendarEvent, calendarId: string): string => {
  const start = eventTime(e.start);
  const end = eventTime(e.end);
  const zone = start.time_zone ?? end.time_zone;
  const lines = [
    `Title:    ${e.summary ?? '(no title)'}`,
    start.all_day
      ? `When:     ${start.value} to ${end.value} (all day)`
      : `When:     ${inZone(start.value, zone)} to ${inZone(end.value, zone)}`,
  ];
  if (e.location) lines.push(`Where:    ${e.location}`);
  if (e.description) lines.push(`Notes:    ${e.description}`);
  if (e.colorId) lines.push(`Colour:   ${colorName(e.colorId)}`);
  lines.push(`Calendar: ${calendarId}`);
  return lines.join('\n');
};

// ------------------------------------------- changing any event (0013)

/**
 * How an existing event is read and changed. The rules of an edit are the same
 * whichever way the user's requests travel; only this differs.
 */
export type EventStore = {
  read: (token: string, calendarId: string, eventId: string) => Promise<CalendarEvent>;
  /** What a confirmation is bound to: it must differ whenever the event does. */
  version: (event: CalendarEvent) => string | undefined;
  update: (
    token: string,
    calendarId: string,
    event: CalendarEvent,
    body: Record<string, unknown>,
  ) => Promise<CalendarEvent>;
};

/**
 * Fetch any event for a change, and refuse what no change should reach (see
 * `refuseUnchangeable`).
 */
export const fetchForChange = async (
  token: string,
  calendarId: string,
  eventId: string,
  verb: string,
  store: EventStore,
): Promise<CalendarEvent> => {
  if (!EVENT_ID.test(eventId)) throw failure('event_id is malformed.');
  if (!CALENDAR_ID.test(calendarId)) throw failure(MALFORMED_CALENDAR_ID);
  return refuseUnchangeable(await store.read(token, calendarId, eventId), verb);
};

/**
 * The confirmation for a change: binds the event as it is now (its etag) and
 * exactly what would happen to it.
 */
export const confirmationFor = async (
  kind: string,
  calendarId: string,
  eventId: string,
  etag: string | undefined,
  change: unknown,
): Promise<string> => {
  const data = new TextEncoder().encode(
    JSON.stringify([kind, calendarId, eventId, etag ?? '', change]),
  );
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

export const attendeeNote = (e: CalendarEvent): string | null => {
  const others = (e.attendees ?? []).filter((a) => !a.self).length;
  return others > 0
    ? `This event has ${others} other attendee${others === 1 ? '' : 's'}. Their copies change ` +
        'too, and none of them is emailed about it.'
    : null;
};

export const calendarIdFrom = (params: Record<string, unknown>): string =>
  typeof params.calendar_id === 'string' && params.calendar_id.trim()
    ? params.calendar_id.trim()
    : 'primary';

/** The fields an edit may change, as a caller names them. */
const EDITABLE = ['summary', 'start', 'end', 'time_zone', 'location', 'description', 'color'] as const;

/**
 * Change one event in place: title, times, location, notes or colour. Two
 * calls: the first returns the event, the change and a token binding both; the
 * second reads the event again and writes only if it is as shown. See 0013
 * and 0022.
 */
export async function editEvent(
  token: string,
  params: Record<string, unknown>,
  record: RecordWrite = recordWrite,
  store: EventStore,
) {
  const calendarId = calendarIdFrom(params);
  const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : '';

  const given = EDITABLE.filter((f) => params[f] !== undefined && params[f] !== null);
  if (given.length === 0) {
    throw failure(`Name what to change: ${EDITABLE.join(', ')}.`);
  }
  if (given.includes('start') !== given.includes('end')) {
    throw failure('Give start and end together, so the event cannot end before it starts.');
  }

  const event = await fetchForChange(token, calendarId, eventId, 'changed', store);
  const current = eventTime(event.start);
  const currentEnd = eventTime(event.end);

  // Validated as a whole event, so every rule a create keeps holds for the
  // result: same kind of start and end, a zone for a timed event, a real span.
  const merged = draftFrom({
    calendar_id: calendarId,
    summary: params.summary ?? event.summary ?? '(no title)',
    start: params.start ?? current.value,
    end: params.end ?? currentEnd.value,
    time_zone: params.time_zone ?? current.time_zone ?? currentEnd.time_zone,
    location: params.location ?? event.location,
    description: params.description ?? event.description,
  });

  // Unsettled values are refused only where they are being written: an edit is
  // not blocked by something the musician already had on the event.
  refuseUnsettled({
    calendar_id: calendarId,
    summary: given.includes('summary') ? merged.summary : '',
    start: given.includes('start') ? merged.start : '',
    end: given.includes('end') ? merged.end : '',
    time_zone: null,
    location: given.includes('location') ? merged.location : null,
    description: given.includes('description') ? merged.description : null,
  });

  const allDay = merged.time_zone === null;
  const body: Record<string, unknown> = {};
  const changes: string[] = [];
  if (given.includes('summary')) {
    body.summary = merged.summary;
    changes.push(`Title:    ${event.summary ?? '(no title)'} → ${merged.summary}`);
  }
  if (given.includes('start') || given.includes('time_zone')) {
    body.start = allDay ? { date: merged.start } : { dateTime: merged.start, timeZone: merged.time_zone };
    body.end = allDay ? { date: merged.end } : { dateTime: merged.end, timeZone: merged.time_zone };
    changes.push(
      `When:     → ${merged.start} to ${merged.end} ${allDay ? '(all day)' : `(${merged.time_zone})`}`,
    );
  }
  if (given.includes('location')) {
    body.location = merged.location ?? '';
    changes.push(`Where:    ${event.location ?? '(none)'} → ${merged.location ?? '(none)'}`);
  }
  if (given.includes('description')) {
    body.description = merged.description ?? '';
    changes.push('Notes:    replaced');
  }
  if (given.includes('color')) {
    const colorId = colorIdFor(params.color);
    body.colorId = colorId;
    changes.push(`Colour:   ${colorName(event.colorId)} → ${colorName(colorId)}`);
  }

  const expected = await confirmationFor('edit', calendarId, eventId, store.version(event), body);
  if (params.confirmation_token !== expected) {
    if (params.confirmation_token !== undefined && params.confirmation_token !== null) {
      throw failure(
        'That confirmation does not match this change to the event as it is now, ' +
          'so nothing was written. Ask again to see it.',
      );
    }
    return {
      changed: null,
      before: renderExisting(event, calendarId),
      changes: changes.join('\n'),
      attendees: attendeeNote(event),
      confirmation_token: expected,
      calendar_id: calendarId,
      event_id: eventId,
    };
  }

  const after = await store.update(token, calendarId, event, body);
  const written = renderExisting(after, calendarId);

  await record({
    operation: 'edit_calendar_event',
    summary: `${changes.join('; ')}\n${written}`,
    target: `${calendarId}/${eventId}`,
    source_page: typeof params.source_page === 'string' ? params.source_page : null,
    pre_image: JSON.stringify(event),
  });

  return { changed: written, changes: changes.join('\n'), calendar_id: calendarId, event_id: eventId };
}

// ---------------------------------------------------- rescheduling an event

/**
 * The source event and the destination draft. `to_calendar_id` defaults to the
 * event's own calendar, so a move in time and a move between calendars are one
 * operation.
 */
export const rescheduleFrom = (params: Record<string, unknown>) => {
  const fromCalendarId =
    typeof params.calendar_id === 'string' && params.calendar_id.trim()
      ? params.calendar_id.trim()
      : 'primary';
  const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : '';
  const toCalendarId =
    typeof params.to_calendar_id === 'string' && params.to_calendar_id.trim()
      ? params.to_calendar_id.trim()
      : fromCalendarId;

  const draft = draftFrom({ ...params, calendar_id: toCalendarId });
  return { fromCalendarId, eventId, draft };
};
