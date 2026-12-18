import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { OPERATIONS, WRITE_OPERATIONS } from '../dist/dispatch.js';

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

/**
 * Tripwires: these fail when someone adds an operation or a write path. Google
 * has no insert-only Calendar scope, so the operation table and the grant check
 * are the boundary, and both are our own code. If one fails and the change is
 * intended, read 0001 and update the literal in the same commit.
 */

/** Written out by hand, deliberately. A derived expectation would assert nothing. */
const SANCTIONED = {
  list_notebooks: 'read',
  list_notes: 'read',
  map_notes: 'read',
  read_note: 'read',
  list_emails: 'read',
  read_email: 'read',
  read_thread: 'read',
  read_gmail_attachment: 'read',
  map_gmail_attachment: 'read',
  load_gmail_image: 'read',
  read_page_attachment: 'read',
  map_page_attachment: 'read',
  list_events: 'read',
  read_event: 'read',
  list_calendars: 'read',
  create_calendar_event: 'write',
  delete_calendar_event: 'write',
  reschedule_calendar_event: 'write',
  edit_calendar_event: 'write',
  create_onenote_page: 'write',
  create_onenote_section: 'write',
  edit_onenote_page: 'write',
  undo_write: 'write',
};

test('the operation table is exactly what was sanctioned', () => {
  const actual = Object.fromEntries(
    Object.entries(OPERATIONS).map(([op, meta]) => [op, meta.effect]),
  );
  assert.deepEqual(
    actual,
    SANCTIONED,
    'An operation was added, removed, or changed effect. This is a boundary change.',
  );
});

test('write operations are exactly the rows marked write', () => {
  const marked = Object.keys(OPERATIONS).filter((op) => OPERATIONS[op].effect === 'write');
  assert.deepEqual([...WRITE_OPERATIONS].sort(), marked.sort());
});

/** Written out by hand, like SANCTIONED: a wrong capability here is a grant widened. */
const REQUIRES = {
  create_calendar_event: ['calendar-create'],
  delete_calendar_event: ['calendar-delete'],
  reschedule_calendar_event: ['calendar-create', 'calendar-delete'],
  edit_calendar_event: ['calendar-create', 'calendar-delete'],
  create_onenote_page: ['onenote-create'],
  create_onenote_section: ['onenote-create-section'],
  edit_onenote_page: ['onenote-edit'],
  undo_write: ['onenote-edit'],
};

test('every write requires exactly the capabilities sanctioned for it', () => {
  const actual = Object.fromEntries(
    Object.entries(OPERATIONS)
      .filter(([, meta]) => meta.effect === 'write')
      .map(([op, meta]) => [op, [...meta.requires]]),
  );
  assert.deepEqual(actual, REQUIRES, 'What a write requires changed. This is a boundary change.');
});

test('every operation names a provider, so no call can pick a token by accident', () => {
  for (const [op, meta] of Object.entries(OPERATIONS)) {
    assert.ok(
      meta.provider === 'microsoft' || meta.provider === 'google',
      `${op} has no usable provider`,
    );
  }
});

/**
 * The layer below the table: `dispatch` can only be as narrow as the HTTP
 * helpers it is built on. Asserted against the source, since an unexported
 * helper is still a write path for its file.
 */
test('the HTTP layer sends only the counted set of non-GET requests', async () => {
  const api = await readFile(resolve(srcRoot, 'api.ts'), 'utf8');
  const methods = [...api.matchAll(/method\s*:\s*['"`](\w+)['"`]/g)].map((m) => m[1].toUpperCase());
  const nonGet = methods.filter((m) => m !== 'GET');
  assert.deepEqual(
    nonGet,
    // 0022 took the calendar's POST, DELETE and PATCH to Google's MCP servers.
    ['POST', 'POST', 'POST', 'PATCH'],
    `api.ts sends ${nonGet.join(', ') || 'nothing but GET'}. Any change here is a boundary change.`,
  );
});

test('a Graph batch carries only GETs of OneNote paths', async () => {
  const { graphBatchGet } = await import('../dist/api.js');
  let sent;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(
      JSON.stringify({ responses: sent.requests.map((r) => ({ id: r.id, status: 200, body: {} })) }),
      { status: 200 },
    );
  };
  try {
    await graphBatchGet(['/me/onenote/sections/0-AB!s1/pages?$top=100', '/me/onenote/pages/p1/preview'], 't');
    assert.deepEqual([...new Set(sent.requests.map((r) => r.method))], ['GET']);

    sent = undefined;
    for (const path of ['/me/events', '/me/onenote/pages/p1/content?x=1#', '/users/x/onenote/pages/p1', 'https://graph.microsoft.com/v1.0/me/onenote/pages/p1']) {
      await assert.rejects(() => graphBatchGet([path], 't'), /only OneNote reads can be batched/, path);
    }
    assert.equal(sent, undefined, 'a refused batch still reached the network');
  } finally {
    globalThis.fetch = original;
  }
});

/**
 * No DELETE of a OneNote page, ever: a deleted page is not in the recycle bin.
 * And `Notes.ReadWrite.CreatedByApp`, never bare `Notes.ReadWrite`.
 */
test('a OneNote page can be edited but never deleted', async () => {
  const api = await readFile(resolve(srcRoot, 'api.ts'), 'utf8');
  assert.doesNotMatch(
    api,
    /onenote\/pages\/[^`'"]*`?,?\s*\{[^}]*method\s*:\s*['"`](DELETE|PUT)/i,
    'api.ts can delete or overwrite a OneNote page. A Graph delete leaves ' +
      'nothing in the recycle bin, so there is no undo to build on — see 0004.',
  );

  const readWrite = [...api.matchAll(/Notes\.ReadWrite(?:\.\w+)?/g)].map((m) => m[0]);
  assert.deepEqual(
    readWrite.filter((scope) => scope !== 'Notes.ReadWrite.CreatedByApp'),
    [],
    'Bare Notes.ReadWrite appears in api.ts. It grants edit and delete over ' +
      'every page in the notebook, which makes the boundary ours again.',
  );
});

/**
 * Since 0022 no calendar write goes over REST: every one is a tool call on
 * Google's MCP server, sent with nobody notified. Google grants update and
 * delete with the same scope as create, so only this repository stops them.
 * See 0001.
 */
test('every calendar write goes to Google\'s MCP server, silently, and api.ts sends none', async () => {
  const api = await readFile(resolve(srcRoot, 'api.ts'), 'utf8');
  assert.doesNotMatch(api, /method\s*:\s*['"`](PUT|DELETE)/i, 'api.ts can send PUT or DELETE');
  assert.doesNotMatch(api, /calendar\/v3|\/calendars\//, 'api.ts can reach the Calendar REST API');

  const google = await readFile(resolve(srcRoot, 'google-mcp.ts'), 'utf8');
  assert.match(google, /\{ \.\.\.args, notificationLevel: 'NONE' \}/, 'a calendar write can notify guests');
});

test('an existing event is changed or deleted only after it is shown', async () => {
  const calendar = await readFile(resolve(srcRoot, 'calendar.ts'), 'utf8');
  const mcp = await readFile(resolve(srcRoot, 'calendar-write-mcp.ts'), 'utf8');
  // Every edit is bound to a token; every delete to Google's question and the
  // event as it was shown.
  assert.match(calendar, /const expected = await confirmationFor\('edit'/);
  assert.match(mcp, /const expected = await confirmationFor\('delete'/);
  assert.match(mcp, /callGoogleAsking/);
});

/**
 * Names are a weaker signal than behaviour, but catch the realistic failure: a
 * write helper added beside the reads.
 */
test('no module outside the sanctioned list exports a write-shaped helper', async () => {
  // Case-insensitive, and including the words a write is named for (reschedule,
  // edit, append, update, undo, tick), not only HTTP verbs.
  const suspicious =
    /export\s+(?:const|function|async function)\s+(\w*(?:post|put|patch|delete|insert|create|send|write|reschedule|move|replace|edit|append|update|undo|remove|tick)\w*)/gi;
  // Every module that can reach the network; a module absent from this list is
  // not scanned.
  const files = [
    'api.ts',
    'google-mcp.ts',
    'calendar.ts',
    'calendar-mcp.ts',
    'calendar-write-mcp.ts',
    'mail.ts',
    'mail-mcp.ts',
    'gmail-attachment.ts',
    'notes.ts',
    'attachments.ts',
    'onenote-write.ts',
    'onenote-patch.ts',
    'onenote-rows.ts',
    'onenote-undo.ts',
    'tasks.ts',
    'task-tick.ts',
  ];
  // The sanctioned write path, named in full. Anything else matching the shape
  // is a boundary change and fails here.
  const SANCTIONED = [
    // 0013: the rules of an edit; the write itself is the MCP route's.
    'calendar.ts:editEvent',
    // Reads the parameters of a reschedule; writes nothing.
    'calendar.ts:rescheduleFrom',
    // 0022: the calendar writes, over Google's MCP servers only.
    'google-mcp.ts:GOOGLE_WRITE_TOOLS',
    'google-mcp.ts:callGoogleWrite',
    'google-mcp.ts:callGoogleAsking',
    'calendar-write-mcp.ts:createEventMcp',
    'calendar-write-mcp.ts:deleteEventMcp',
    'calendar-write-mcp.ts:editEventMcp',
    'calendar-write-mcp.ts:rescheduleEventMcp',
    'api.ts:onenoteCreatePage',
    'onenote-write.ts:createPage',
    // 0011: one section per call, under the same Notes.Create boundary.
    'api.ts:onenoteCreateSection',
    'onenote-write.ts:createSection',
    'onenote-write.ts:draftFrom',
    'api.ts:onenotePatchPage',
    'onenote-patch.ts:replaceCommand',
    'onenote-patch.ts:appendCommand',
    'onenote-patch.ts:insertCommand',
    'onenote-patch.ts:preImage',
    'onenote-patch.ts:editFrom',
    'onenote-patch.ts:editablePartsFrom',
    'onenote-patch.ts:applyEdit',
    'onenote-rows.ts:appendRows',
    'onenote-rows.ts:updateRow',
    'onenote-undo.ts:undoWrite',
    'task-tick.ts:planTick',
    'task-tick.ts:tickTask',
    // 0027: the same writes as tickTask, for several tasks of one page, through the dispatcher.
    'task-tick.ts:tickTasks',
    'task-tick.ts:isTick',
    // Pure, like isTick: it matches a logged tick to its task's text.
    'task-tick.ts:isTickOf',
    'task-tick.ts:undoTick',
  ];
  const found = [];
  for (const file of files) {
    const text = await readFile(resolve(srcRoot, file), 'utf8');
    for (const m of text.matchAll(suspicious)) found.push(`${file}:${m[1]}`);
  }
  assert.deepEqual(
    found.filter((name) => !SANCTIONED.includes(name)),
    [],
    `Unsanctioned write-shaped exports: ${found.join(', ')}`,
  );
});
