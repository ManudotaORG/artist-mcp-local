import assert from 'node:assert/strict';
import test from 'node:test';

import { THREAD_BUDGET_CHARS, stripQuoted, threadPart } from '../dist/mail.js';
import { createServer } from '../dist/server.js';

/**
 * read_thread exists for one failure: a fee agreed in
 * the first message and revised three replies later reads as settled when the
 * messages are read one at a time. These pin the two halves of that — every
 * reply is reached, and each shows what its sender added rather than the
 * history it quotes — and the conservative direction of the stripper, since
 * cutting new text is worse than leaving a quote in.
 */

// --- A long thread is read in parts, on every route ---------------------------

const entry = (n, text) => ({
  id: `m${n}`, from: 'Anna', to: null, cc: null, date: null,
  draft: false, trashed: false, text, quoted_lines_removed: 0, attachments: [],
});

test('a long thread comes back in parts and says where to continue', () => {
  const long = 'x'.repeat(Math.ceil(THREAD_BUDGET_CHARS / 3));
  const all = [1, 2, 3, 4, 5].map((n) => entry(n, `${n} ${long}`));

  const firstRead = threadPart(all);
  assert.ok(firstRead.messages.length < 5);
  assert.equal(firstRead.next_message, firstRead.messages.length + 1);

  // Following next_message reaches every message exactly once.
  const positions = firstRead.messages.map((m) => m.position);
  let next = firstRead.next_message;
  while (next !== null) {
    const part = threadPart(all, next);
    assert.equal(part.messages[0].position, next);
    positions.push(...part.messages.map((m) => m.position));
    next = part.next_message;
  }
  assert.deepEqual(positions, [1, 2, 3, 4, 5]);
});

test('one message longer than the budget is still returned, so paging advances', () => {
  const thread = threadPart([entry(1, 'y'.repeat(THREAD_BUDGET_CHARS * 2))]);
  assert.equal(thread.messages.length, 1);
});

// --- What the tools say, where the rule is carried by the output ------------

const toolText = async (results, tool, args) => {
  const server = await createServer(async (op) => {
    if (op in results) return results[op];
    throw new Error(`unexpected ${op}`);
  }, []);
  return (await server._registeredTools[tool].handler(args)).content.map((c) => c.text).join('');
};

const threadMsg = (position, extra = {}) => ({
  position,
  id: `m${position}`,
  from: 'Anna',
  to: 'René',
  cc: null,
  date: `${position} Nov 2026`,
  draft: false,
  trashed: false,
  text: `message ${position}`,
  quoted_lines_removed: 0,
  attachments: [],
  ...extra,
});

test('a partial read says the rest may revise it, and where to continue', async () => {
  const text = await toolText(
    {
      read_thread: {
        id: 't1',
        subject: 'Honorar',
        total: 9,
        messages: [threadMsg(1), threadMsg(2)],
        next_message: 3,
      },
    },
    'read_thread',
    { thread_id: 't1' },
  );
  assert.match(text, /messages 1–2 of 9/);
  assert.match(text, /Not read yet: messages 3–9/);
  assert.match(text, /from_message 3/);
});

test('a whole read carries no continuation, and flags drafts and quote-only replies', async () => {
  const text = await toolText(
    {
      read_thread: {
        id: 't1',
        subject: 'Honorar',
        total: 2,
        messages: [threadMsg(1, { draft: true }), threadMsg(2, { text: '', quoted_lines_removed: 4 })],
        next_message: null,
      },
    },
    'read_thread',
    { thread_id: 't1' },
  );
  assert.match(text, /^# Honorar\n\n2 message\(s\)/);
  assert.match(text, /draft — never sent/);
  assert.match(text, /only quotes earlier messages/);
  assert.doesNotMatch(text, /Not read yet/);
});

const email = (id, thread_id) => ({
  id,
  thread_id,
  subject: 'Honorar',
  from: 'Anna',
  to: 'René',
  cc: null,
  date: '3 Nov 2026',
  snippet: null,
  text: 'Agreed.',
  attachments: [],
});

test('read_email points a reply at its thread, and a first message at nothing', async () => {
  const reply = await toolText({ read_email: email('m2', 't1') }, 'read_email', { email_id: 'm2' });
  assert.match(reply, /read_thread with thread_id t1/);

  const first = await toolText({ read_email: email('t1', 't1') }, 'read_email', { email_id: 't1' });
  assert.doesNotMatch(first, /read_thread/);
});

test('list_emails names the thread only for replies', async () => {
  const text = await toolText(
    { list_emails: { emails: [email('m2', 't1'), email('t9', 't9')] } },
    'list_emails',
    {},
  );
  assert.match(text, /id: m2 — reply in thread t1/);
  assert.match(text, /id: t9\n|id: t9$/);
  assert.doesNotMatch(text, /reply in thread t9/);
});
