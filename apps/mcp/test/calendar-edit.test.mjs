import assert from 'node:assert/strict';
import test from 'node:test';

import { colorIdFor, colorName, shapeEvent } from '../dist/calendar.js';
import { createServer } from '../dist/server.js';

/**
 * Editing and deleting any event, and colours.
 * See docs/decisions/0013-editing-any-calendar-event.md.
 */

const MINE = {
  id: 'musician1',
  etag: '"100"',
  summary: 'Quartet at St Mary',
  location: 'St Mary',
  start: { dateTime: '2026-10-16T20:00:00+02:00', timeZone: 'Europe/Madrid' },
  end: { dateTime: '2026-10-16T22:00:00+02:00', timeZone: 'Europe/Madrid' },
  organizer: { email: 'me@example.com', self: true },
};

// ------------------------------------------------------------------ colours

test('colours are read by the names Google Calendar shows', () => {
  assert.equal(colorName('11'), 'Tomato');
  assert.equal(colorName(undefined), 'calendar default');
  assert.equal(shapeEvent({ ...MINE, colorId: '2' }).color, 'Sage');
  assert.equal(shapeEvent(MINE).color, 'calendar default');
});

test('a colour name maps to its id, default clears it, and anything else is refused', () => {
  assert.equal(colorIdFor('Basil'), '10');
  assert.equal(colorIdFor('tomato'), '11');
  assert.equal(colorIdFor('default'), null);
  assert.throws(() => colorIdFor('Crimson'), /Lavender, Sage/);
});

// ------------------------------------------------------------------ editing


// -------------------------------------------------------------------- tools

test('editing needs both calendar grants, and nobody is asked for a new one', async () => {
  const names = async (grants) =>
    Object.keys((await createServer(async () => ({}), grants))._registeredTools);
  assert.ok((await names(['calendar-create', 'calendar-delete'])).includes('edit_calendar_event'));
  assert.ok(!(await names(['calendar-create'])).includes('edit_calendar_event'));
  assert.ok(!(await names(['calendar-delete'])).includes('edit_calendar_event'));
});

test('the preview tells the reader to wait for a yes before confirming', async () => {
  const server = await createServer(
    async () => ({
      changed: null,
      before: 'Title: X',
      changes: 'Colour: calendar default → Sage',
      attendees: null,
      confirmation_token: 'abc',
      calendar_id: 'primary',
    }),
    ['calendar-create', 'calendar-delete'],
  );
  const result = await server._registeredTools.edit_calendar_event.handler({ event_id: 'e', color: 'Sage' });
  assert.match(result.content[0].text, /Not changed yet/);
  assert.match(result.content[0].text, /after their yes/);
});
