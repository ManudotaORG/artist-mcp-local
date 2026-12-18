import assert from 'node:assert/strict';
import test from 'node:test';

import { listCalendarsMcp, listEventsMcp, readEventMcp } from '../dist/calendar-mcp.js';
import { createServer } from '../dist/server.js';

/** Calendar reads over Google's MCP servers (0022); shapes as seen on 2026-12-14. */

const DENIED = Symbol('denied');

/** `answers` maps a tool to its result, or to a function of the arguments. */
const google = (answers) => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    calls.push({ name, args });
    const found = answers[name];
    const value = typeof found === 'function' ? found(args) : found;
    if (value === DENIED) {
      const text = 'Request had insufficient authentication scopes.';
      return new Response(JSON.stringify({ result: { isError: true, content: [{ type: 'text', text }] } }), { status: 403 });
    }
    return new Response(JSON.stringify({ result: { structuredContent: value } }), { status: 200 });
  };
  return calls;
};

const event = (id, extra = {}) => ({
  id,
  summary: id,
  status: 'confirmed',
  start: { dateTime: '2027-03-01T10:00:00+01:00', timeZone: 'Europe/Vienna' },
  end: { dateTime: '2027-03-01T11:00:00+01:00', timeZone: 'Europe/Vienna' },
  eventType: 'DEFAULT',
  ...extra,
});

test.afterEach(() => {
  delete globalThis.fetch;
});

test('every kind of event is asked for, since Google leaves some out unsaid', async () => {
  const calls = google({ list_events: { events: [] } });
  await listEventsMcp('tok', undefined, ' Tosca ', '2027-01-01', '2027-02-01');
  assert.deepEqual(calls[0].args, {
    startTime: '2027-01-01T00:00:00.000Z',
    endTime: '2027-02-01T00:00:00.000Z',
    orderBy: 'startTime',
    pageSize: 100,
    eventType: ['DEFAULT', 'OUT_OF_OFFICE', 'FOCUS_TIME', 'WORKING_LOCATION', 'BIRTHDAY', 'FROM_GMAIL'],
    fullText: 'Tosca',
  });
  await listEventsMcp('tok', 'band@group.calendar.google.com');
  assert.equal(calls[1].args.calendarId, 'band@group.calendar.google.com');
});

test('a series is thinned and counted, and a cancelled event is left out', async () => {
  google({
    list_events: {
      events: [
        ...Array.from({ length: 5 }, (_, i) => event(`w_${i}`, { recurringEventId: 'w' })),
        event('gone', { status: 'cancelled' }),
        event('gig', { colorId: '11' }),
      ],
    },
  });
  const { events, omitted_occurrences } = await listEventsMcp('tok');
  assert.deepEqual(events.map((e) => [e.id, e.recurring]), [
    ['w_0', true],
    ['w_1', true],
    ['w_2', true],
    ['gig', false],
  ]);
  assert.equal(events[3].color, 'Tomato');
  assert.equal(omitted_occurrences, 2);
});

test('a short page is not taken for the end, and an endless one is refused', async () => {
  google({
    list_events: ({ pageToken }) =>
      pageToken ? { events: [event('b')] } : { events: [event('a')], nextPageToken: '2' },
  });
  assert.deepEqual((await listEventsMcp('tok')).events.map((e) => e.id), ['a', 'b']);

  google({ list_events: { events: [], nextPageToken: 'again' } });
  await assert.rejects(() => listEventsMcp('tok'), /the list would have gaps/);
});

test('an event is read in full, and a place by name alone is said to be uncertain', async () => {
  google({
    get_event: event('e1', {
      location: 'Musikverein',
      description: 'Soundcheck 17:00',
      organizer: { displayName: 'Agentur', email: 'agentur@example.test' },
      attendees: [{ email: 'agnes@example.test', responseStatus: 'accepted' }],
    }),
  });
  const read = await readEventMcp('tok', 'e1', 'primary');
  assert.equal(read.organizer, 'agentur@example.test');
  assert.deepEqual(read.attendees, [{ email: 'agnes@example.test', name: null, response: 'accepted' }]);
  assert.equal(read.location_may_be_short, true);

  for (const location of ['Musikverein, Musikvereinsplatz 1, Wien', undefined]) {
    google({ get_event: event('e1', { location }) });
    assert.equal((await readEventMcp('tok', 'e1')).location_may_be_short, false, String(location));
  }
});

const CALENDARS = [
  { id: 'band@group.calendar.google.com', summary: 'Band', timeZone: 'Europe/Vienna' },
  { id: 'musician@example.test', summary: 'Konzerte', timeZone: 'Europe/Vienna' },
  { id: 'hall@group.calendar.google.com', summary: 'Hall', timeZone: 'Europe/Vienna' },
];
const roles = ({ calendarId }) => ({
  ...(CALENDARS.find((c) => c.id === (calendarId ?? 'musician@example.test')) ?? {}),
  accessRole: calendarId === 'hall@group.calendar.google.com' ? 'reader' : 'owner',
});

test('the primary calendar and the read-only ones are still told apart', async () => {
  google({ list_calendars: { calendars: CALENDARS }, list_events: roles });
  const { calendars, complete } = await listCalendarsMcp('tok', false);
  assert.equal(complete, true);
  assert.deepEqual(calendars.map((c) => [c.summary, c.primary, c.access_role]), [
    ['Band', false, 'owner'],
    ['Konzerte', true, 'owner'],
    ['Hall', false, 'reader'],
  ]);
});

test('names alone cost two requests, however many calendars there are', async () => {
  const calls = google({ list_calendars: { calendars: CALENDARS }, list_events: roles });
  const { calendars } = await listCalendarsMcp('tok', true);
  assert.equal(calls.length, 2);
  assert.equal(calendars.find((c) => c.primary).summary, 'Konzerte');
});

test('two calendars of one name: the account’s own is primary, or neither is', async () => {
  const twin = (id) => ({ id, summary: 'Konzerte', timeZone: 'Europe/Vienna' });
  google({
    list_calendars: { calendars: [twin('x@group.calendar.google.com'), CALENDARS[1]] },
    list_events: roles,
  });
  assert.deepEqual((await listCalendarsMcp('tok', true)).calendars.map((c) => c.primary), [false, true]);

  google({ list_calendars: { calendars: [twin('b@example.test'), CALENDARS[1]] }, list_events: roles });
  assert.deepEqual((await listCalendarsMcp('tok', true)).calendars.map((c) => c.primary), [false, false]);
});

test('a calendar whose access cannot be told is listed as unknown, not as writable', async () => {
  google({
    list_calendars: { calendars: CALENDARS },
    list_events: (args) => (args.calendarId?.startsWith('hall') ? DENIED : roles(args)),
  });
  const result = await listCalendarsMcp('tok', false);
  assert.equal(result.calendars[2].access_role, null);
  const server = await createServer(async () => result, []);
  const { content } = await server._registeredTools.list_calendars.handler({});
  assert.match(content[0].text, /Hall \(access unknown, Europe\/Vienna\)/);
});

test('a connection that cannot list calendars says so instead of listing none', async () => {
  google({ list_calendars: DENIED });
  const { calendars, complete, limitation } = await listCalendarsMcp('tok', false);
  assert.deepEqual([calendars, complete], [[], false]);
  assert.match(limitation, /Only the primary calendar could be searched/);
});

test('an empty search asks for the names only', async () => {
  const asked = [];
  const server = await createServer(async (op, params) => {
    asked.push([op, params?.names_only]);
    return op === 'list_events' ? { events: [] } : { calendars: [], complete: true };
  }, []);
  await server._registeredTools.list_events.handler({});
  assert.deepEqual(asked, [['list_events', undefined], ['list_calendars', true]]);
});

test('malformed ids are refused before any request', async () => {
  const calls = google({});
  await assert.rejects(() => readEventMcp('tok', '../x'), /event_id is missing or malformed/);
  await assert.rejects(() => readEventMcp('tok', 'e1', 'a/b'), /calendar_id is malformed/);
  await assert.rejects(() => listEventsMcp('tok', 'a/b'), /calendar_id is malformed/);
  await assert.rejects(() => listEventsMcp('tok', 'Band Proben (Shared)'), /as list_calendars returns it, not its name/);
  assert.equal(calls.length, 0);
});
