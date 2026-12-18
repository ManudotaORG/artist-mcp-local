/**
 * Creating, editing, rescheduling and deleting over Google's MCP servers (0022). The rules
 * are `calendar.ts`'s own; what Google no longer does for us is done here: it
 * takes no event id, so a repeat is looked for, and no version, so an event is
 * read again just before it is changed. Google asks a person before a delete and
 * before changing an event with guests: its question is shown in the chat, and
 * only the musician's yes is passed on.
 */

import { readWriteLog, recordWrite, type RecordWrite, type WrittenRecord } from './audit.js';
import {
  ARTIST_ID_PREFIX,
  attendeeNote,
  calendarIdFrom,
  confirmationFor,
  draftFrom,
  editEvent,
  eventBody,
  fetchForChange,
  refuseUnsettled,
  renderDraft,
  renderExisting,
  rescheduleFrom,
  shapeEvent,
  type CalendarEvent,
  type EventDraft,
  type EventStore,
} from './calendar.js';
import { eventsFor, getEvent, listEventsMcp } from './calendar-mcp.js';
import { GraphError } from './client.js';
import { callGoogleAsking, callGoogleWrite, type GoogleQuestion } from './google-mcp.js';

const DAY = 86_400_000;

type ReadLog = (query: { limit?: number }) => Promise<WrittenRecord[]>;

const on = (calendarId: string) => (calendarId === 'primary' ? {} : { calendarId });

/** The same change, as Google's tools name its parts. */
const asArguments = (body: Record<string, unknown>): Record<string, unknown> => {
  const { start, end, colorId, summary, location, description } = body as {
    start?: { date?: string; dateTime?: string; timeZone?: string };
    end?: { date?: string; dateTime?: string };
    colorId?: string | null;
    summary?: string;
    location?: string;
    description?: string;
  };
  return {
    ...(summary === undefined ? {} : { summary }),
    ...(location === undefined ? {} : { location }),
    ...(description === undefined ? {} : { description }),
    // Empty takes an event's own colour away.
    ...(colorId === undefined ? {} : { colorId: colorId ?? '' }),
    // allDay is always said: without `false`, times given to an all-day event
    // are dropped and it stays all day.
    ...(start === undefined
      ? {}
      : start.date
        ? { startTime: start.date, endTime: end?.date, allDay: true }
        : {
            startTime: start.dateTime,
            endTime: end?.dateTime,
            timeZone: start.timeZone,
            allDay: false,
          }),
  };
};

/** One text for one content: keys sorted, so their order cannot look like a change. */
const inOrder = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(inOrder);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, held]) => [key, inOrder(held)]),
  );
};

/**
 * Google asks a person before changing an event with guests, and a reschedule
 * has no step to show a question in. `edit_calendar_event` has.
 */
const refuseGuests = (event: CalendarEvent): CalendarEvent => {
  if ((event.attendees ?? []).some((a) => !a.self)) {
    throw new GraphError(
      'That event has guests, and Google wants a person to approve a change to it. Nothing ' +
        'was changed. Use edit_calendar_event, which can show the question.',
      false,
    );
  }
  return event;
};

const MCP: EventStore = {
  read: async (token, calendarId, eventId) => getEvent(token, calendarId, eventId),
  // Every field, since Google gives no version. The confirming call reads the
  // event again and is refused unless all of it is as it was shown; what is
  // left open is the moment between that read and the write (0022).
  version: (event) => JSON.stringify(inOrder(event)),
  update: (token, calendarId, event, body) =>
    callGoogleWrite<CalendarEvent>(
      'update_event',
      { ...on(calendarId), eventId: event.id, ...asArguments(body) },
      token,
    ),
};

/**
 * A confirmation that has passed Google's question carries two things: what the
 * musician was shown, and Google's state, which hands their yes back.
 */
const joinToken = (shown: string, state: string): string => `${shown}.${state}`;
const splitToken = (given: unknown): { shown?: string; state?: string } => {
  if (typeof given !== 'string') return {};
  const at = given.indexOf('.');
  return at < 0 ? { shown: given } : { shown: given.slice(0, at), state: given.slice(at + 1) };
};

/** What a person needs to see, without the state, which is in the token. */
const shownTo = ({ message, title, choices }: GoogleQuestion) => ({ message, title, choices });

/** Google asked about an edit. Thrown so that nothing after the write runs. */
class Asked extends Error {
  constructor(readonly question: GoogleQuestion) {
    super('Google asks first.');
  }
}

/**
 * Edit an event, as over REST: shown first, written on the yes. Where Google
 * asks too, its question is a second thing to show: the call that carries the
 * yes to our preview returns it, and one more call carries the yes to it.
 */
export const editEventMcp = async (
  token: string,
  params: Record<string, unknown>,
  record: RecordWrite = recordWrite,
) => {
  const { shown, state } = splitToken(params.confirmation_token);
  try {
    return await editEvent(token, { ...params, confirmation_token: shown }, record, {
      ...MCP,
      update: async (tok, calendarId, event, body) => {
        const reply = await callGoogleAsking<CalendarEvent>(
          'update_event',
          { ...on(calendarId), eventId: event.id, ...asArguments(body) },
          tok,
          state,
        );
        if ('asked' in reply) throw new Asked(reply.asked);
        return reply.done;
      },
    });
  } catch (err) {
    if (!(err instanceof Asked)) throw err;
    return {
      changed: null,
      question: shownTo(err.question),
      confirmation_token: joinToken(shown ?? '', err.question.state),
      calendar_id: calendarIdFrom(params),
      event_id: String(params.event_id).trim(),
    };
  }
};

/** Delete an event as it was shown, or bring back Google's question about it. */
const deleteAsking = async (
  token: string,
  calendarId: string,
  event: CalendarEvent,
  allowed: string | undefined,
  source: unknown,
  record: RecordWrite,
) => {
  const written = renderExisting(event, calendarId);
  const shared = { calendar_id: calendarId, event_id: event.id };
  const reply = await callGoogleAsking(
    'delete_event',
    { ...on(calendarId), eventId: event.id },
    token,
    allowed,
  );
  if ('asked' in reply) {
    const shown = await confirmationFor('delete', calendarId, event.id, MCP.version(event), null);
    return {
      deleted: null,
      preview: written,
      attendees: attendeeNote(event),
      question: shownTo(reply.asked),
      confirmation_token: joinToken(shown, reply.asked.state),
      ...shared,
    };
  }
  await record({
    operation: 'delete_calendar_event',
    summary: written,
    target: `${calendarId}/${event.id}`,
    source_page: typeof source === 'string' ? source : null,
    pre_image: JSON.stringify(event),
  });
  return { deleted: written, ...shared };
};

/**
 * Delete one event, in two calls whoever made it. The first gets Google's
 * question, the second carries the musician's yes to it.
 *
 * Google does not look at whether the event changed after it asked, so this
 * does: the second call is refused unless every field is as it was shown.
 */
export const deleteEventMcp = async (
  token: string,
  params: Record<string, unknown>,
  record: RecordWrite = recordWrite,
) => {
  const calendarId = calendarIdFrom(params);
  const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : '';
  const event = await fetchForChange(token, calendarId, eventId, 'deleted', MCP);

  const given = params.confirmation_token ?? undefined;
  const { shown, state } = splitToken(given);
  if (given !== undefined) {
    const expected = await confirmationFor('delete', calendarId, eventId, MCP.version(event), null);
    if (shown !== expected || !state) {
      throw new GraphError(
        'That confirmation does not match the event as it is now, so nothing was ' +
          'deleted. It may have changed since it was shown. Ask again to see it.',
        false,
      );
    }
  }
  return deleteAsking(token, calendarId, event, state, params.source_page, record);
};

/** `2026-10-16T20:00:00`, the clock on the wall at an instant in a zone. */
const wallClock = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' })
    .format(at)
    .replace(' ', 'T');

const sameTime = (
  asked: string,
  zone: string | null,
  held: { date?: string; dateTime?: string } | undefined,
): boolean => {
  if (zone === null) return held?.date === asked;
  if (!held?.dateTime) return false;
  const at = new Date(held.dateTime);
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(asked)) return new Date(asked).getTime() === at.getTime();
  try {
    const seconds = /T\d{2}:\d{2}$/.test(asked) ? `${asked}:00` : asked.replace(/\.\d+$/, '');
    return wallClock(at, zone) === seconds;
  } catch {
    // A zone nobody knows. Google refuses the write, and says why.
    return false;
  }
};

/** Whether an event already reads exactly as this one would. */
const isSame = (draft: EventDraft, event: CalendarEvent): boolean =>
  event.status !== 'cancelled' &&
  (event.summary ?? '') === draft.summary &&
  (event.location ?? '') === (draft.location ?? '') &&
  (event.description ?? '') === (draft.description ?? '') &&
  sameTime(draft.start, draft.time_zone, event.start) &&
  sameTime(draft.end, draft.time_zone, event.end);

/** What is already on the stretch an event would occupy, as a create lists it. */
const occupying = async (token: string, draft: EventDraft) =>
  (
    await listEventsMcp(
      token,
      draft.calendar_id,
      undefined,
      `${draft.start.slice(0, 10)}T00:00:00Z`,
      `${draft.end.slice(0, 10)}T23:59:59Z`,
    )
  ).events;

/**
 * Write one settled draft. Google takes no id from us any more, which is what
 * used to refuse a repeat, so the same event is looked for first.
 */
const createDraft = async (
  token: string,
  draft: EventDraft,
  source: unknown,
  record: RecordWrite,
) => {
  refuseUnsettled(draft);

  // A day either way: the zone can put the start on the day before or after.
  const around = new Date(draft.start).getTime();
  const near = await eventsFor(token, {
    calendarId: draft.calendar_id,
    timeMin: new Date(around - DAY).toISOString(),
    timeMax: new Date(around + 2 * DAY).toISOString(),
    query: '',
  });
  if (near.some((event) => isSame(draft, event))) {
    throw new GraphError(
      'That event is already in the calendar, with exactly these details, so nothing was ' +
        'duplicated.',
      false,
    );
  }

  const existing = await occupying(token, draft);
  const { id: _id, ...body } = await eventBody(draft);
  const created = await callGoogleWrite<CalendarEvent>(
    'create_event',
    { ...on(draft.calendar_id), ...asArguments(body) },
    token,
  );

  // The only sign later that this tool made it, now that the id is Google's.
  await record({
    operation: 'create_calendar_event',
    summary: renderDraft(draft),
    target: `${draft.calendar_id}/${created.id ?? 'unknown'}`,
    source_page: typeof source === 'string' ? source : null,
  });

  return {
    created: shapeEvent(created),
    link: created.htmlLink ?? null,
    calendar_id: draft.calendar_id,
    written: renderDraft(draft),
    existing_in_range: existing,
  };
};

/** Create the event, in one call. */
export const createEventMcp = async (
  token: string,
  params: Record<string, unknown>,
  record: RecordWrite = recordWrite,
) => createDraft(token, draftFrom(params), params.source_page, record);

/**
 * Whether this tool made an event: an id it set itself, over REST, or a create
 * in this user's write log. The log goes when Google is disconnected, and then
 * the answer is no, which refuses rather than allows.
 */
const madeHere = async (eventId: string, readLog: ReadLog): Promise<boolean> =>
  eventId.startsWith(ARTIST_ID_PREFIX) ||
  (await readLog({ limit: 500 })).some(
    (line) => line.operation === 'create_calendar_event' && line.target.endsWith(`/${eventId}`),
  );

/**
 * Move an event to another calendar, which Google has no tool for: the new one
 * is created, then Google's question about deleting the old one comes back. Until
 * that is answered both are there, a duplicate in sight rather than a gap.
 */
const moveToCalendar = async (
  token: string,
  fromCalendarId: string,
  event: CalendarEvent,
  draft: EventDraft,
  source: unknown,
  record: RecordWrite,
) => {
  const made = await createDraft(token, draft, source, record);
  const moved = {
    ...made,
    from_calendar_id: fromCalendarId,
    old_event_id: event.id,
    removed: renderExisting(event, fromCalendarId),
  };
  try {
    const old = await deleteAsking(token, fromCalendarId, event, undefined, source, record);
    return 'question' in old
      ? { ...moved, old_remains: { question: old.question, confirmation_token: old.confirmation_token } }
      : moved;
  } catch (err) {
    throw new GraphError(
      `The new event was created (${made.created.id}) in ${draft.calendar_id}, but nothing ` +
        `came back that confirms the old one is gone (${event.id}) in ${fromCalendarId}. Look ` +
        'with list_events, and call delete_calendar_event for it if it is still there. Do not ' +
        `reschedule again. ${err instanceof Error ? err.message : String(err)}`,
      false,
    );
  }
};

/**
 * Give an event this tool made new values, in place: the id no longer describes
 * the content, so there is nothing left to replace it for.
 */
export const rescheduleEventMcp = async (
  token: string,
  params: Record<string, unknown>,
  record: RecordWrite = recordWrite,
  readLog: ReadLog = readWriteLog,
) => {
  const { fromCalendarId, eventId, draft } = rescheduleFrom(params);
  if (!(await madeHere(eventId, readLog))) {
    throw new GraphError(
      'There is no record that artist-mcp created that event, so it cannot be rescheduled ' +
        'here. edit_calendar_event can change it, after showing the musician the change.',
      false,
    );
  }

  const event = refuseGuests(
    await fetchForChange(token, fromCalendarId, eventId, 'rescheduled', MCP),
  );
  refuseUnsettled(draft);
  // A move is not a recolour: without a colour named, the event keeps its own.
  const recolour = params.color !== undefined && params.color !== null;
  if (!recolour) draft.color_id = event.colorId ?? null;
  if (draft.calendar_id !== fromCalendarId) {
    return moveToCalendar(token, fromCalendarId, event, draft, params.source_page, record);
  }
  if (isSame(draft, event) && (draft.color_id ?? null) === (event.colorId ?? null)) {
    throw new GraphError(
      'Those are the values the event already has, so there is nothing to reschedule. ' +
        'Change the date or the title, or leave the event alone.',
      false,
    );
  }

  const occupied = (await occupying(token, draft)).filter((e) => e.id !== eventId);
  const before = renderExisting(event, fromCalendarId);
  const { id: _id, ...body } = await eventBody(draft);
  const after = await MCP.update(token, fromCalendarId, event, {
    ...body,
    // Said even when empty: a value left out stays, and these are all of them.
    location: draft.location ?? '',
    description: draft.description ?? '',
    ...(recolour ? { colorId: draft.color_id } : {}),
  });

  await record({
    operation: 'reschedule_calendar_event',
    summary: `${renderDraft(draft)}\nBefore:\n${before}`,
    target: `${fromCalendarId}/${eventId}`,
    source_page: typeof params.source_page === 'string' ? params.source_page : null,
    pre_image: JSON.stringify(event),
  });

  return {
    in_place: true,
    removed: before,
    written: renderDraft(draft),
    created: shapeEvent(after),
    link: after.htmlLink ?? null,
    from_calendar_id: fromCalendarId,
    calendar_id: fromCalendarId,
    old_event_id: eventId,
    existing_in_range: occupied,
  };
};
