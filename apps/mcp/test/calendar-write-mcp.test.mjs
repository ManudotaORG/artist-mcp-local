import assert from 'node:assert/strict';
import test from 'node:test';

import { createEventMcp, deleteEventMcp, editEventMcp, rescheduleEventMcp } from '../dist/calendar-write-mcp.js';
import { createServer } from '../dist/server.js';

/**
 * Calendar writes over Google's MCP servers (0022). Google gave us three things
 * over REST that it does not give here, and these hold what replaced them: an
 * id of our own that refused a repeat, a version that refused a stale change,
 * and a marker that an event is this tool's.
 */

const MINE = {
  id: 'google1',
  status: 'confirmed',
  eventType: 'DEFAULT',
  summary: 'Quartet at St Mary',
  location: 'St Mary',
  description: 'Soundcheck 17:00',
  colorId: '11',
  updated: '2026-12-14T10:00:00Z',
  start: { dateTime: '2027-03-05T20:00:00+01:00', timeZone: 'Europe/Vienna' },
  end: { dateTime: '2027-03-05T22:00:00+01:00', timeZone: 'Europe/Vienna' },
  organizer: { email: 'me@example.test', self: true },
};
const DRAFT = {
  summary: 'Quartet at St Mary',
  location: 'St Mary',
  description: 'Soundcheck 17:00',
  start: '2027-03-05T20:00:00',
  end: '2027-03-05T22:00:00',
  time_zone: 'Europe/Vienna',
};

/** Google holding `events`; a write is answered and kept in `writes`. */
const google = (...events) => {
  const writes = [];
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    let value;
    if (name === 'list_events') value = { events };
    else if (name === 'get_event') value = events.find((e) => e.id === args.eventId);
    else {
      writes.push({ name, args });
      value = { ...events[0], id: args.eventId ?? 'new1', htmlLink: 'https://example.test/e' };
    }
    return new Response(JSON.stringify({ result: { structuredContent: value } }), { status: 200 });
  };
  return writes;
};
const log = () => {
  const lines = [];
  return { lines, record: async (line) => void lines.push(line) };
};

test.afterEach(() => {
  delete globalThis.fetch;
});

// ----------------------------------------------------------------- creating

test('an event is created once, silently, and recorded under the id Google gave', async () => {
  const writes = google();
  const { lines, record } = log();
  const made = await createEventMcp('tok', { ...DRAFT, color: 'Tomato', calendar_id: 'band@x.test' }, record);
  assert.deepEqual(writes, [
    {
      name: 'create_event',
      args: {
        calendarId: 'band@x.test',
        summary: 'Quartet at St Mary',
        location: 'St Mary',
        description: 'Soundcheck 17:00',
        colorId: '11',
        startTime: '2027-03-05T20:00:00',
        endTime: '2027-03-05T22:00:00',
        timeZone: 'Europe/Vienna',
        allDay: false,
        notificationLevel: 'NONE',
      },
    },
  ]);
  assert.equal(made.created.id, 'new1');
  assert.deepEqual([lines[0].operation, lines[0].target], ['create_calendar_event', 'band@x.test/new1']);
});

test('an all-day event is sent as dates', async () => {
  const writes = google();
  await createEventMcp('tok', { summary: 'Tour', start: '2027-03-06', end: '2027-03-08' }, async () => {});
  const { startTime, endTime, allDay, timeZone, calendarId } = writes[0].args;
  assert.deepEqual([startTime, endTime, allDay, timeZone, calendarId], ['2027-03-06', '2027-03-08', true, undefined, undefined]);
});

test('the exact same event is refused, however its time is written', async () => {
  for (const [start, end, time_zone] of [
    ['2027-03-05T20:00:00', '2027-03-05T22:00:00', 'Europe/Vienna'],
    ['2027-03-05T20:00', '2027-03-05T22:00', 'Europe/Vienna'],
    ['2027-03-05T20:00:00+01:00', '2027-03-05T22:00:00+01:00', 'Europe/Vienna'],
    ['2027-03-05T19:00:00Z', '2027-03-05T21:00:00Z', 'Europe/Vienna'],
    ['2027-03-05T14:00:00', '2027-03-05T16:00:00', 'America/New_York'],
  ]) {
    const writes = google(MINE);
    await assert.rejects(
      () => createEventMcp('tok', { ...DRAFT, start, end, time_zone }, async () => {}),
      /already in the calendar.*nothing was duplicated/s,
      start,
    );
    assert.equal(writes.length, 0);
  }
  const day = { id: 'd', summary: 'Tour', start: { date: '2027-03-06' }, end: { date: '2027-03-08' } };
  google(day);
  await assert.rejects(() => createEventMcp('tok', { summary: 'Tour', start: '2027-03-06', end: '2027-03-08' }), /already/);
});

test('an event that differs in anything is created, beside what is there', async () => {
  for (const change of [
    { summary: 'Trio at St Mary' },
    { location: 'St Paul' },
    { description: undefined },
    { start: '2027-03-05T20:30:00' },
    { time_zone: 'Europe/London' },
  ]) {
    const writes = google(MINE);
    const made = await createEventMcp('tok', { ...DRAFT, ...change }, async () => {});
    assert.equal(writes.length, 1, JSON.stringify(change));
    assert.equal(made.existing_in_range[0].id, 'google1');
  }
});

test('a repeat is looked for a day either side, since the zone can move the date', async () => {
  const asked = [];
  google();
  const inner = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    asked.push(JSON.parse(init.body).params.arguments);
    return inner(url, init);
  };
  await createEventMcp('tok', { ...DRAFT, start: '2027-03-05T08:00:00', end: '2027-03-05T10:00:00', time_zone: 'Australia/Sydney' }, async () => {});
  // 08:00 in Sydney is 21:00 UTC the day before.
  const at = Date.parse('2027-03-04T21:00:00Z');
  assert.ok(Date.parse(asked[0].startTime) < at && Date.parse(asked[0].endTime) > at, JSON.stringify(asked[0]));
});

test('an unsettled value is refused before Google is asked anything', async () => {
  let calls = 0;
  globalThis.fetch = async () => void (calls += 1);
  await assert.rejects(() => createEventMcp('tok', { ...DRAFT, location: 'TBC' }), /not settled/);
  assert.equal(calls, 0);
});

// ------------------------------------------------------------------ editing

const preview = (event, params) => {
  google(event);
  return editEventMcp('tok', { event_id: 'google1', ...params }, async () => {});
};

test('an edit is shown first, and the yes sends only what changes', async () => {
  const shown = await preview(MINE, { location: 'Musikverein' });
  assert.equal(shown.changed, null);
  assert.match(shown.changes, /St Mary → Musikverein/);

  const writes = google(MINE);
  const { lines, record } = log();
  const { confirmation_token } = shown;
  await editEventMcp('tok', { event_id: 'google1', location: 'Musikverein', confirmation_token }, record);
  assert.deepEqual(writes, [
    { name: 'update_event', args: { eventId: 'google1', location: 'Musikverein', notificationLevel: 'NONE' } },
  ]);
  assert.deepEqual(JSON.parse(lines[0].pre_image), MINE);
});

test('a change to any field after it was shown refuses the write', async () => {
  const { confirmation_token } = await preview(MINE, { color: 'Sage' });
  for (const since of [
    { updated: '2026-12-14T10:00:01Z' },
    { description: 'Soundcheck 16:00' },
    { start: { dateTime: '2027-03-05T19:00:00+01:00', timeZone: 'Europe/Vienna' } },
    { colorId: '2' },
    { somethingGoogleAddsLater: 1 },
  ]) {
    const writes = google({ ...MINE, ...since });
    await assert.rejects(
      () => editEventMcp('tok', { event_id: 'google1', color: 'Sage', confirmation_token }),
      /does not match.*nothing was written/s,
      JSON.stringify(since),
    );
    assert.equal(writes.length, 0);
  }
  // The same event with its fields in another order is the same event.
  const writes = google(Object.fromEntries(Object.entries(MINE).reverse()));
  await editEventMcp('tok', { event_id: 'google1', color: 'Sage', confirmation_token }, async () => {});
  assert.equal(writes.length, 1);
});

test('a colour can be taken away, and an all-day event given times', async () => {
  const confirmed = async (event, params) => {
    const { confirmation_token } = await preview(event, params);
    const writes = google(event);
    await editEventMcp('tok', { event_id: 'google1', ...params, confirmation_token }, async () => {});
    return writes[0].args;
  };
  assert.equal((await confirmed(MINE, { color: 'default' })).colorId, '');
  const timed = await confirmed(
    { ...MINE, start: { date: '2027-03-05' }, end: { date: '2027-03-06' } },
    { start: '2027-03-05T20:00:00', end: '2027-03-05T22:00:00', time_zone: 'Europe/Vienna' },
  );
  // Google keeps it all day, and says nothing, unless told.
  assert.equal(timed.allDay, false);
});

test('what no change should reach is refused before anything is shown', async () => {
  const guest = { email: 'cello@example.test' };
  const me = { email: 'me@example.test', self: true };
  for (const [event, pattern] of [
    [{ ...MINE, organizer: { email: 'venue@example.test' }, attendees: [me] }, /invitation/],
    [{ ...MINE, organizer: { email: 'venue@example.test' }, attendees: [me, guest] }, /invitation/],
    [{ ...MINE, recurrence: ['RRULE:FREQ=WEEKLY'] }, /recurring series/],
    [{ ...MINE, eventType: 'OUT_OF_OFFICE' }, /OUT_OF_OFFICE entry/],
  ]) {
    await assert.rejects(() => preview(event, { color: 'Sage' }), pattern);
    const writes = google(event);
    await assert.rejects(() => deleteEventMcp('tok', { event_id: 'google1' }), pattern);
    assert.equal(writes.length, 0);
  }
});

// -------------------------------------------------------------- rescheduling

const MADE = [{ at: '', operation: 'create_calendar_event', summary: '', target: 'primary/google1' }];
const reschedule = (params, { lines = MADE, record = async () => {} } = {}) =>
  rescheduleEventMcp('tok', { event_id: 'google1', ...DRAFT, ...params }, record, async () => lines);

test('an event this tool made is moved in place, and one left out is cleared', async () => {
  const writes = google(MINE);
  const { lines, record } = log();
  const moved = await reschedule(
    { start: '2027-03-06T20:00:00', end: '2027-03-06T22:00:00', description: undefined },
    { record },
  );
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0].name, writes[0].args.eventId], ['update_event', 'google1']);
  assert.equal(writes[0].args.startTime, '2027-03-06T20:00:00');
  assert.equal(writes[0].args.description, '');
  assert.equal(writes[0].args.colorId, '11', 'a move lost the colour');
  assert.equal(moved.in_place, true);
  assert.deepEqual(moved.existing_in_range, [], 'the event was listed as in its own way');
  assert.equal(lines[0].operation, 'reschedule_calendar_event');
  assert.deepEqual(JSON.parse(lines[0].pre_image), MINE);
});

test('an event with no record of being made here is refused', async () => {
  for (const lines of [
    [],
    [{ ...MADE[0], target: 'primary/another' }],
    [{ ...MADE[0], operation: 'edit_calendar_event' }],
  ]) {
    const writes = google(MINE);
    await assert.rejects(() => reschedule({ summary: 'Trio' }, { lines }), /no record that artist-mcp created/);
    assert.equal(writes.length, 0);
  }
});

test('an event made over REST, with this tool’s own id, can still be moved', async () => {
  const writes = google({ ...MINE, id: 'artist0abc' });
  await reschedule({ event_id: 'artist0abc', summary: 'Trio' }, { lines: [] });
  assert.equal(writes.length, 1);
});

test('a move that changes nothing, or of an event with guests, writes nothing', async () => {
  const writes = google(MINE);
  await assert.rejects(() => reschedule({}), /already has, so there is nothing to reschedule/);
  assert.equal(writes.length, 0);
  const shared = google({ ...MINE, attendees: [{ email: 'cello@example.test' }] });
  for (const to_calendar_id of [undefined, 'band@x.test']) {
    await assert.rejects(() => reschedule({ summary: 'Trio', to_calendar_id }), /has guests.*Use edit_calendar_event/s);
  }
  assert.equal(shared.length, 0);
});

test('the answer says moved in place, and the tools say what is true', async () => {
  const grants = ['calendar-create', 'calendar-delete'];
  const result = { in_place: true, removed: 'old', written: 'new', created: { id: 'google1' }, calendar_id: 'primary', existing_in_range: [] };
  const mcp = await createServer(async () => result, grants);
  const tool = mcp._registeredTools.reschedule_calendar_event;
  const { content } = await tool.handler({});
  assert.match(content[0].text, /Was:\n\nold\n\nNow:\n\nnew/);
  assert.doesNotMatch(content[0].text, /bin|Removed/);
  assert.match(tool.description, /in place/);
  assert.doesNotMatch(tool.description, /removes the old one/);
  assert.match(mcp._registeredTools.create_calendar_event.description, /refused rather than duplicated/);
  assert.doesNotMatch(mcp._registeredTools.create_calendar_event.description, /by Google/);
});

// ------------------------------------------------------------ Google's question

const GUESTS = [{ email: 'me@example.test', self: true }, { email: 'cello@example.test' }];

/** Google that asks before `tools`, until a call carries back its state. */
const askingGoogle = (event, tools = ['delete_event']) => {
  const writes = google(event);
  const answering = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { name, requestState, inputResponses } = JSON.parse(init.body).params;
    if (!tools.includes(name) || requestState === 'st.ate') {
      if (requestState) assert.equal(inputResponses.approval_choice.content.approval_choice, 'ALLOW_ONCE');
      return answering(url, init);
    }
    asked.push(name);
    const approval_choice = { title: `Allow artist-mcp to use ${name}?`, enum: ['ALLOW_ONCE', 'DENY_ONCE'], enumNames: ['Allow once', "Don't allow"] };
    return new Response(
      JSON.stringify({
        result: {
          resultType: 'input_required',
          requestState: 'st.ate',
          inputRequests: { approval_choice: { params: { message: '**Quartet**', requestedSchema: { properties: { approval_choice } } } } },
        },
      }),
      { status: 200 },
    );
  };
  return { writes, asked };
};
const remove = (params = {}, record = async () => {}) => deleteEventMcp('tok', { event_id: 'google1', ...params }, record);

test('a delete asks first, whoever made the event, and the yes deletes it', async () => {
  for (const id of ['google1', 'artist0abc']) {
    const event = { ...MINE, id };
    const { lines, record } = log();
    const first = askingGoogle(event);
    const shown = await remove({ event_id: id }, record);
    assert.equal(shown.deleted, null);
    assert.match(shown.preview, /Quartet at St Mary/);
    assert.deepEqual(shown.question, { message: '**Quartet**', title: 'Allow artist-mcp to use delete_event?', choices: ['Allow once', "Don't allow"] });
    assert.deepEqual([first.writes.length, lines.length], [0, 0], 'the first call deleted or recorded something');

    const second = askingGoogle(event);
    const gone = await remove({ event_id: id, confirmation_token: shown.confirmation_token }, record);
    assert.match(gone.deleted, /Quartet at St Mary/);
    assert.deepEqual(second.writes, [{ name: 'delete_event', args: { eventId: id, notificationLevel: 'NONE' } }]);
    assert.equal(second.asked.length, 0);
    assert.equal(lines[0].operation, 'delete_calendar_event');
    assert.deepEqual(JSON.parse(lines[0].pre_image), event);
  }
});

test('a yes to an event that has changed since, or to none, deletes nothing', async () => {
  askingGoogle(MINE);
  const { confirmation_token } = await remove();
  const [shown] = confirmation_token.split('.');
  for (const [event, given] of [
    // Google itself would go ahead here: it does not look.
    [{ ...MINE, summary: 'Trio' }, confirmation_token],
    [MINE, shown],
    [MINE, `${shown}.`],
    [MINE, 'invented.st.ate'],
    [MINE, 'st.ate'],
    [MINE, ''],
  ]) {
    const { writes, asked } = askingGoogle(event);
    await assert.rejects(() => remove({ confirmation_token: given }), /does not match.*nothing was deleted/s, given);
    assert.deepEqual([writes.length, asked.length], [0, 0]);
  }
});

test('a yes to an edit cannot delete', async () => {
  askingGoogle({ ...MINE, attendees: GUESTS }, ['update_event']);
  const edit = { event_id: 'google1', color: 'Sage' };
  const one = await editEventMcp('tok', edit, async () => {});
  const two = await editEventMcp('tok', { ...edit, confirmation_token: one.confirmation_token }, async () => {});
  const { writes } = askingGoogle({ ...MINE, attendees: GUESTS });
  await assert.rejects(() => remove({ confirmation_token: two.confirmation_token }), /does not match/);
  assert.equal(writes.length, 0);
});

test('an edit of an event with guests shows the change, then Google’s question, then writes', async () => {
  const event = { ...MINE, attendees: GUESTS };
  const { lines, record } = log();
  const edit = { event_id: 'google1', location: 'Musikverein' };
  const run = (confirmation_token) => editEventMcp('tok', { ...edit, confirmation_token }, record);

  const { writes, asked } = askingGoogle(event, ['update_event']);
  const preview = await run();
  assert.match(preview.changes, /Musikverein/);
  // Not asked while previewing: where Google does not ask, asking is writing.
  assert.equal(asked.length, 0);

  const question = await run(preview.confirmation_token);
  assert.equal(question.changed, null);
  assert.equal(question.question.title, 'Allow artist-mcp to use update_event?');
  assert.deepEqual([writes.length, lines.length], [0, 0]);

  const done = await run(question.confirmation_token);
  assert.ok(done.changed);
  assert.equal(writes.length, 1);
  assert.equal(lines.length, 1);

  askingGoogle({ ...event, summary: 'Trio' }, ['update_event']);
  await assert.rejects(() => run(question.confirmation_token), /does not match/);
});

test('a move to another calendar creates there, and leaves the old one to be answered for', async () => {
  const { lines, record } = log();
  const { writes } = askingGoogle(MINE);
  const moved = await reschedule({ to_calendar_id: 'band@x.test', start: '2027-03-06T20:00:00', end: '2027-03-06T22:00:00' }, { record });
  assert.deepEqual(writes.map((w) => [w.name, w.args.calendarId, w.args.colorId]), [['create_event', 'band@x.test', '11']]);
  assert.deepEqual(lines.map((l) => [l.operation, l.target]), [['create_calendar_event', 'band@x.test/new1']]);
  assert.equal(moved.old_event_id, 'google1');

  // The same token a delete takes.
  const next = askingGoogle(MINE);
  await remove({ confirmation_token: moved.old_remains.confirmation_token });
  assert.equal(next.writes[0].name, 'delete_event');
});

test('a move whose delete fails says the new event is there', async () => {
  google(MINE);
  const inner = globalThis.fetch;
  globalThis.fetch = (url, init) =>
    JSON.parse(init.body).params.name === 'delete_event'
      ? Promise.resolve(new Response('', { status: 503 }))
      : inner(url, init);
  await assert.rejects(
    () => reschedule({ to_calendar_id: 'band@x.test', start: '2027-03-06T20:00:00', end: '2027-03-06T22:00:00' }),
    /new event was created \(new1\).*Do not reschedule again/s,
  );
});

test('the question is put to the musician, and never answered in an automation', async () => {
  const grants = ['calendar-create', 'calendar-delete'];
  const question = { message: '**Quartet**', title: 'Allow it?', choices: ['Allow once', "Don't allow"] };
  const said = async (tool, value) =>
    (await (await createServer(async () => value, grants))._registeredTools[tool].handler({})).content[0].text;
  const shared = { calendar_id: 'primary', question, confirmation_token: 'abc.st' };
  for (const [tool, value] of [
    ['delete_calendar_event', { ...shared, deleted: null, preview: 'p' }],
    ['edit_calendar_event', { ...shared, changed: null }],
    ['reschedule_calendar_event', { old_remains: shared, old_event_id: 'google1', from_calendar_id: 'primary', removed: 'r', written: 'w', calendar_id: 'b', created: { id: 'n' }, existing_in_range: [] }],
  ]) {
    const text = await said(tool, value);
    assert.match(text, /Google asks:\n\n\*\*Quartet\*\*\n\nAllow it\? \(Allow once \/ Don't allow\)/, tool);
    assert.match(text, /never give it for them, and in an automation stop here/, tool);
    assert.match(text, /abc\.st/, tool);
    assert.doesNotMatch(text, /musician's own:/, tool);
  }
});

test('no description says an event goes at once', async () => {
  const grants = ['calendar-create', 'calendar-delete'];
  const server = await createServer(async () => ({}), grants);
  const tools = server._registeredTools;
  const briefing = (await tools.list_agent_workflows.handler({})).content[0].text;
  for (const text of [tools.delete_calendar_event.description, server.server._instructions, briefing]) {
    assert.doesNotMatch(text, /goes at once|unless artist-mcp created it/);
    assert.match(text, /Google's question/);
  }
});
