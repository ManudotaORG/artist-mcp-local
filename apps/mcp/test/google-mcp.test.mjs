import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ApprovalNeededError, GraphError, ScopeError } from '../dist/client.js';
import { dispatchWith } from '../dist/dispatch.js';
import { callGoogleAsking, callGoogleRead, callGoogleWrite, GOOGLE_READ_TOOLS, GOOGLE_WRITE_TOOLS } from '../dist/google-mcp.js';

/** The answers below are the shapes Google's servers returned on 2026-12-14. */

const withFetch = async (impl, run) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
};

const reply = (body, init = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, ...init });
const result = (value) => ({ id: 1, jsonrpc: '2.0', result: { resultType: 'complete', ...value } });
const refused = (text) => result({ isError: true, content: [{ type: 'text', text }] });

const searching = (impl) =>
  withFetch(impl, () => callGoogleRead('gmail', 'search_threads', { query: 'x' }, 'tok'));

test('the tools that may be called are exactly these, and none of them writes', () => {
  // By hand: the servers also send, forward and trash mail, and delete events.
  assert.deepEqual(GOOGLE_READ_TOOLS, {
    gmail: ['search_threads', 'get_thread', 'get_message'],
    calendar: ['list_calendars', 'list_events', 'get_event'],
  });
});

test('a tool outside the list, or on the wrong server, never reaches the network', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      return reply(result({ structuredContent: {} }));
    },
    async () => {
      for (const [server, tool] of [
        ['gmail', 'send_message'],
        ['gmail', 'trash_thread'],
        ['calendar', 'delete_event'],
        ['calendar', 'search_threads'],
      ]) {
        await assert.rejects(() => callGoogleRead(server, tool, {}, 'tok'), /not a .* tool artist-mcp may call/);
      }
    },
  );
  assert.equal(calls, 0);
});

test('a call goes to the main endpoint, with the headers the protocol requires', async () => {
  let sent;
  const answer = await searching(async (url, init) => {
    sent = { url, headers: init.headers, body: JSON.parse(init.body) };
    return reply(result({ structuredContent: { threads: [{ id: 't1' }] } }));
  });
  assert.deepEqual(answer, { threads: [{ id: 't1' }] });
  // Not /mcp/v1self, which drops results without saying so.
  assert.equal(sent.url, 'https://gmailmcp.googleapis.com/mcp/v1');
  assert.equal(sent.headers.authorization, 'Bearer tok');
  // Google answers "Header mismatch" without these two.
  assert.equal(sent.headers['mcp-method'], 'tools/call');
  assert.equal(sent.headers['mcp-name'], 'search_threads');
  assert.deepEqual(sent.body.params.arguments, { query: 'x' });
  assert.deepEqual(sent.body.params._meta['io.modelcontextprotocol/clientCapabilities'], {});
});

test('the same answer is read as JSON text and as server-sent events', async () => {
  const body = result({ content: [{ type: 'text', text: '{"threads":[]}' }] });
  assert.deepEqual(await searching(async () => reply(body)), { threads: [] });
  assert.deepEqual(
    await searching(async () => reply(`event: message\r\ndata: ${JSON.stringify(body)}\r\n\r\n`)),
    { threads: [] },
  );
});

test('a read that needs a person to approve it is refused, never empty', async () => {
  const error = { id: 1, jsonrpc: '2.0', error: { code: -32021, message: 'requires user confirmation' } };
  const asking = { id: 1, jsonrpc: '2.0', result: { resultType: 'input_required', inputRequests: {} } };
  for (const respond of [
    async () => reply(error),
    async () => reply(error, { status: 400 }),
    async () => reply(asking),
  ]) {
    await assert.rejects(() => searching(respond), (err) => {
      assert.ok(err instanceof ApprovalNeededError, err.message);
      assert.equal(err.reconnectNeeded, false, 'reconnecting would not help');
      assert.match(err.message, /do not report it as empty/);
      return true;
    });
  }
});

test('a refusal inside a successful reply is an error, sent once', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      searching(async () => {
        calls += 1;
        return reply(refused('The requested calendar could not be found or has been deleted.'));
      }),
    /could not be found or has been deleted/,
  );
  assert.equal(calls, 1, 'a refusal was retried, which spends the daily limit');
});

test('an answer that cannot be read is an error, not an empty result', async () => {
  for (const body of ['', '<html>', result({}), result({ content: [{ type: 'text', text: 'hello' }] })]) {
    await assert.rejects(() => searching(async () => reply(body)), GraphError);
  }
});

test('a connection without the scope is told to reconnect, or that it can do without', async () => {
  const missing = async () => reply(refused('Request had insufficient authentication scopes.'), { status: 403 });
  await assert.rejects(() => searching(missing), (err) => err.reconnectNeeded === true);
  await assert.rejects(
    () =>
      withFetch(missing, () =>
        callGoogleRead('calendar', 'list_calendars', {}, 'tok', {
          capability: 'list your calendars',
          optional: true,
        }),
      ),
    (err) => err instanceof ScopeError && err.optional,
  );
});

test('a throttled read waits and is asked again', async () => {
  let calls = 0;
  await searching(async () => {
    calls += 1;
    return calls === 1
      ? reply('{}', { status: 429, headers: { 'retry-after': '0' } })
      : reply(result({ structuredContent: {} }));
  });
  assert.equal(calls, 2);
});

// ------------------------------------------------------------------- writing

const writing = (impl, args = { summary: 'x' }, tool = 'update_event') =>
  withFetch(impl, () => callGoogleWrite(tool, args, 'tok'));

test('what may be written, and with what, is exactly this', () => {
  // By hand. No guests, recurrence, reminders, attachments or visibility:
  // Google's tools take them all.
  const event = ['calendarId', 'summary', 'startTime', 'endTime', 'timeZone', 'allDay', 'location', 'description', 'colorId'];
  assert.deepEqual(GOOGLE_WRITE_TOOLS, {
    create_event: event,
    update_event: ['calendarId', 'eventId', ...event.slice(1)],
    delete_event: ['calendarId', 'eventId'],
  });
});

test('a write outside that never reaches the network', async () => {
  let calls = 0;
  const impl = async () => {
    calls += 1;
    return reply(result({ structuredContent: {} }));
  };
  for (const [tool, args] of [
    ['delete_event', { eventId: 'e1', attendees: [] }],
    ['respond_to_event', {}],
    ['constructor', {}],
    ['create_event', { attendees: [{ email: 'a@example.test' }] }],
    ['update_event', { notificationLevel: 'ALL' }],
    ['update_event', { recurrenceData: [] }],
  ]) {
    await assert.rejects(() => writing(impl, args, tool), /may not send .* Nothing was changed/, tool);
  }
  assert.equal(calls, 0);
});

test('nobody is ever emailed, since Google would email everyone', async () => {
  let sent;
  await writing(async (_url, init) => {
    sent = JSON.parse(init.body).params.arguments;
    return reply(result({ structuredContent: {} }));
  });
  assert.equal(sent.notificationLevel, 'NONE');
});

test('a write is sent once, and an unclear end says to look before trying again', async () => {
  for (const [name, respond] of [
    ['no answer', async () => { throw new TypeError('fetch failed'); }],
    ['a server error', async () => reply('', { status: 503 })],
    ['an answer that is none', async () => reply('<html>')],
  ]) {
    let calls = 0;
    await assert.rejects(
      () => writing(async () => { calls += 1; return respond(); }),
      /not known whether the change was made.*list_events/s,
      name,
    );
    assert.equal(calls, 1, name);
  }
});

test('a write Google surely did not make says nothing was changed', async () => {
  const needs = { error: { code: -32021, message: 'requires user confirmation' } };
  for (const [respond, pattern] of [
    [async () => reply(needs), /person to approve this change.*Nothing was changed/s],
    [async () => reply({ result: { resultType: 'input_required' } }), /Nothing was changed/],
    [async () => reply('{}', { status: 429 }), /Nothing was changed; try again/],
    [async () => reply(refused('Request had insufficient authentication scopes.'), { status: 403 }), /Reconnect.*Nothing was changed/s],
  ]) {
    await assert.rejects(() => writing(respond), pattern);
  }
});

// -------------------------------------------------------- Google's questions

const question = (over = {}) => ({
  result: {
    resultType: 'input_required',
    requestState: 'st.ate==',
    inputRequests: {
      approval_choice: {
        method: 'elicitation/create',
        params: {
          message: '**Concert**',
          requestedSchema: {
            properties: {
              approval_choice: {
                title: 'Allow artist-mcp to use delete_event?',
                enum: ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'],
                enumNames: ['Allow once', 'Always allow this tool', "Don't allow"],
              },
            },
          },
        },
      },
    },
    ...over,
  },
});
const asking = (impl, state) =>
  withFetch(impl, () => callGoogleAsking('delete_event', { eventId: 'e1' }, 'tok', state));

test('a question comes back, and nothing is answered in asking it', async () => {
  let sent;
  const { asked } = await asking(async (_url, init) => {
    sent = JSON.parse(init.body).params;
    return reply(question());
  });
  assert.deepEqual(asked, {
    message: '**Concert**',
    title: 'Allow artist-mcp to use delete_event?',
    // "Always allow" is left out: it would not be passed on.
    choices: ['Allow once', "Don't allow"],
    state: 'st.ate==',
  });
  assert.equal(sent.inputResponses, undefined);
  assert.equal(sent.requestState, undefined);
  assert.deepEqual(sent._meta['io.modelcontextprotocol/clientCapabilities'], { elicitation: { form: {} } });
});

test('a yes goes back once, with its own question, and is never a lasting one', async () => {
  const sent = [];
  const { done } = await asking(async (_url, init) => {
    sent.push(JSON.parse(init.body).params);
    return reply(result({ structuredContent: { status: 'cancelled' } }));
  }, 'st.ate==');
  assert.equal(done.status, 'cancelled');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestState, 'st.ate==');
  assert.deepEqual(sent[0].inputResponses, {
    approval_choice: { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } },
  });
});

test('an answer Google no longer takes is not given again', async () => {
  let calls = 0;
  await assert.rejects(
    () => asking(async () => { calls += 1; return reply(question()); }, 'old'),
    /no longer accepts that answer, so nothing was changed/,
  );
  assert.equal(calls, 1);
});

test('a question that cannot be shown whole is refused', async () => {
  for (const over of [{ requestState: undefined }, { inputRequests: undefined }, { inputRequests: { other: {} } }]) {
    await assert.rejects(() => asking(async () => reply(question(over))), /Nothing was changed/);
  }
});

// ------------------------------------------------- one route, no way back (0022)

test('Google is reached over its MCP servers, with no option to choose', async () => {
  const urls = [];
  await withFetch(
    async (url) => {
      urls.push(String(url));
      return reply({ result: { structuredContent: { threads: [], calendars: [] } } });
    },
    async () => {
      const dispatch = dispatchWith(async () => 'tok', []);
      await dispatch('list_emails', { query: 'x' }).catch(() => {});
      await dispatch('list_calendars', { names_only: true }).catch(() => {});
    },
  );
  assert.ok(urls.length >= 2);
  assert.ok(urls.every((u) => /^https:\/\/(gmailmcp|calendarmcp)\.googleapis\.com\/mcp\//.test(u)), urls.join(' '));
});

test('nothing but the one attachment download names a Google REST address', async () => {
  const { readdir } = await import('node:fs/promises');
  const dir = new URL('../src/', import.meta.url);
  const found = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.ts'))) {
    const src = await readFile(new URL(name, dir), 'utf8');
    // OAuth endpoints and scope names are not API calls.
    for (const m of src.matchAll(/https:\/\/[a-z0-9.-]*googleapis\.com\/[^'"`\s]*/g)) {
      if (/^https:\/\/(gmailmcp|calendarmcp)\.googleapis\.com\/mcp\//.test(m[0])) continue;
      if (/^https:\/\/(oauth2\.googleapis\.com\/token|www\.googleapis\.com\/auth\/)/.test(m[0])) continue;
      found.push(`${name}: ${m[0]}`);
    }
  }
  assert.deepEqual(found, ['api.ts: https://gmail.googleapis.com/gmail/v1']);
  // And that address is used only for the download.
  const users = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.ts') && n !== 'api.ts')) {
    if (/\bGMAIL\b/.test(await readFile(new URL(name, dir), 'utf8'))) users.push(name);
  }
  assert.deepEqual(users, ['gmail-attachment.ts']);
});

test('the connection holds no module state a second user could inherit', async () => {
  const src = await readFile(new URL('../src/google-mcp.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^(let|var)\s/m);
});
