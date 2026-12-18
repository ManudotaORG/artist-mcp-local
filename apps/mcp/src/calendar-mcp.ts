/**
 * The three calendar reads over Google's MCP servers (0022), answering in the
 * shape `calendar.ts` does.
 */

import { CALENDAR_LIST_NEED, FANOUT_LIMIT, mapWithConcurrency } from './api.js';
import {
  FETCHED,
  eventAddress,
  eventInFull,
  eventPage,
  eventSearch,
  partialCalendars,
  type CalendarEvent,
} from './calendar.js';
import { GraphError } from './client.js';
import { callGoogleRead } from './google-mcp.js';

/**
 * Every kind of event, by name: asked for none, Google leaves birthdays and
 * working locations out and does not say so.
 */
const EVENT_TYPES = [
  'DEFAULT',
  'OUT_OF_OFFICE',
  'FOCUS_TIME',
  'WORKING_LOCATION',
  'BIRTHDAY',
  'FROM_GMAIL',
];

type McpEvents = {
  events?: CalendarEvent[];
  nextPageToken?: string;
  summary?: string;
  timeZone?: string;
  accessRole?: string;
};

/** Pages read for one search; Google may return a page short of what was asked. */
const MAX_PAGES = 5;

/** Every event of a search, up to the number thinned from. */
export const eventsFor = async (
  token: string,
  { calendarId, timeMin, timeMax, query }: ReturnType<typeof eventSearch>,
): Promise<CalendarEvent[]> => {
  const items: CalendarEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page === 0 || (pageToken && items.length < FETCHED); page += 1) {
    if (page >= MAX_PAGES) {
      throw new GraphError(
        'Google Calendar gave that window in too many parts to read in one go. Nothing is ' +
          'listed, because the list would have gaps; narrow it with time_min and time_max.',
        false,
      );
    }
    const result = await callGoogleRead<McpEvents>(
      'calendar',
      'list_events',
      {
        // Left out, Google reads the primary calendar.
        ...(calendarId === 'primary' ? {} : { calendarId }),
        startTime: timeMin,
        endTime: timeMax,
        orderBy: 'startTime',
        pageSize: FETCHED,
        eventType: EVENT_TYPES,
        ...(query ? { fullText: query } : {}),
        ...(pageToken ? { pageToken } : {}),
      },
      token,
    );
    items.push(...(result.events ?? []));
    pageToken = result.nextPageToken || undefined;
  }
  return items;
};

export const listEventsMcp = async (token: string, ...asked: Parameters<typeof eventSearch>) =>
  eventPage(await eventsFor(token, eventSearch(...asked)));

export const getEvent = (token: string, calendarId: string, eventId: string) =>
  callGoogleRead<CalendarEvent>(
    'calendar',
    'get_event',
    { eventId, ...(calendarId === 'primary' ? {} : { calendarId }) },
    token,
  );

export const readEventMcp = async (token: string, rawEventId: unknown, rawCalendarId: unknown) => {
  const { calendarId, eventId } = eventAddress(rawEventId, rawCalendarId);
  const event = await getEvent(token, calendarId, eventId);
  return {
    ...eventInFull(event),
    // Google gives some places by name only, dropping the address the musician
    // sees, and marks nothing. A comma is where the address would have begun.
    location_may_be_short: Boolean(event.location) && !event.location?.includes(','),
  };
};

/** One event at most, from a minute that is over: only what is said of the calendar is wanted. */
const PROBE = { pageSize: 1, startTime: '2020-01-01T00:00:00Z', endTime: '2020-01-01T00:01:00Z' };

/**
 * Google's list names the calendars and says neither which is the primary nor
 * which can only be read; both come from asking a calendar for its events. That
 * is a request per calendar, so `namesOnly` leaves the second out.
 */
export const listCalendarsMcp = async (token: string, namesOnly: boolean) => {
  const items: { id?: string; summary?: string; timeZone?: string }[] = [];
  try {
    let pageToken: string | undefined;
    do {
      const result = await callGoogleRead<{ calendars?: typeof items; nextPageToken?: string }>(
        'calendar',
        'list_calendars',
        { pageSize: 250, ...(pageToken ? { pageToken } : {}) },
        token,
        CALENDAR_LIST_NEED,
      );
      items.push(...(result.calendars ?? []));
      // A page that repeats its own token would never end.
      pageToken = result.nextPageToken === pageToken ? undefined : result.nextPageToken;
    } while (pageToken);
  } catch (err) {
    return partialCalendars(err);
  }
  const listed = items.filter((c): c is typeof c & { id: string } => typeof c.id === 'string');

  const main = await callGoogleRead<McpEvents>('calendar', 'list_events', PROBE, token);
  let same = listed.filter((c) => c.summary === main.summary && c.timeZone === main.timeZone);
  // Two of one name: the primary's id is an account's address, never a group's.
  if (same.length > 1) same = same.filter((c) => !c.id.endsWith('calendar.google.com'));
  // Still two: neither is called primary, rather than the wrong one.
  const primary = same.length === 1 ? same[0].id : null;

  const roles = namesOnly
    ? []
    : await mapWithConcurrency(listed, FANOUT_LIMIT, async (c) => {
        if (c.id === primary) return main.accessRole ?? null;
        try {
          const probe = { ...PROBE, calendarId: c.id };
          return (
            (await callGoogleRead<McpEvents>('calendar', 'list_events', probe, token)).accessRole ??
            null
          );
        } catch {
          // Said as unknown. The calendar exists, and the list is what matters.
          return null;
        }
      });

  return {
    calendars: listed.map((c, i) => ({
      id: c.id,
      summary: c.summary ?? '(no name)',
      primary: c.id === primary,
      access_role: roles[i] ?? null,
      time_zone: c.timeZone ?? null,
    })),
    complete: true,
    limitation: null,
  };
};
