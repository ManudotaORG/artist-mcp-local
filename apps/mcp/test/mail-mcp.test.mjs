import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_LISTED } from '../dist/mail.js';
import { listEmailsMcp, readEmailMcp, readThreadMcp, searchWindow } from '../dist/mail-mcp.js';
import { createServer } from '../dist/server.js';

/**
 * Mail over Google's MCP servers (0022). The digest treats a search that lists
 * fewer than 25 messages as complete and then records the mail as read, so a
 * short list that left something out loses mail for good. Most of these hold
 * that line; the shapes are what Google returned on 2026-12-14.
 */

const DAY = 86_400_000;
const at = (iso) => ({ date: new Date(iso).toISOString(), internalDate: String(Date.parse(iso)) });
const mail = (id, when, extra = {}) => ({
  id,
  ...at(when),
  subject: 'Honorar',
  sender: 'agnes@example.test',
  toRecipients: ['musician@example.test'],
  snippet: id,
  labelIds: ['INBOX'],
  ...extra,
});

/** Google's side: whole conversations, at most the last five messages shown. */
const google = (threads, { pageSize = 50 } = {}) => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    calls.push({ name, args });
    let answer;
    if (name === 'search_threads') {
      const start = Number(args.pageToken ?? 0);
      const page = threads.slice(start, start + pageSize);
      answer = {
        threads: page.map((t) => ({ id: t.id, messageCount: t.messages.length, messages: t.messages.slice(-5) })),
        ...(start + pageSize < threads.length ? { nextPageToken: String(start + pageSize) } : {}),
      };
    } else if (name === 'get_thread') answer = threads.find((t) => t.id === args.threadId);
    else answer = threads.flatMap((t) => t.messages).find((m) => m.id === args.messageId);
    return new Response(
      JSON.stringify({ id: 1, jsonrpc: '2.0', result: { structuredContent: answer } }),
      { status: 200 },
    );
  };
  return calls;
};

test.afterEach(() => {
  delete globalThis.fetch;
});

test('a message Google cut from a long conversation is still listed', async () => {
  const messages = Array.from({ length: 12 }, (_, i) => mail(`m${i + 1}`, `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00Z`));
  const calls = google([{ id: 't1', messages }]);
  const { emails, whole_conversations } = await listEmailsMcp('tok', 'from:agnes');
  assert.deepEqual(emails.map((e) => e.id), messages.map((m) => m.id).reverse());
  assert.equal(whole_conversations, true);
  assert.deepEqual(calls.map((c) => c.name), ['search_threads', 'get_thread']);
});

test('a conversation shown whole costs no second request', async () => {
  const calls = google([{ id: 't1', messages: [mail('m1', '2026-12-01T10:00:00Z')] }]);
  const { emails, whole_conversations } = await listEmailsMcp('tok', 'x');
  assert.equal(emails.length, 1);
  assert.equal(whole_conversations, false);
  assert.equal(calls.length, 1);
});

test('fewer than 25 means everything: pages are read until none is left', async () => {
  const threads = Array.from({ length: 20 }, (_, i) => ({
    id: `t${i}`,
    messages: [mail(`m${i}`, new Date(Date.UTC(2026, 11, 1) + i * DAY).toISOString())],
  }));
  google(threads, { pageSize: 8 });
  assert.equal((await listEmailsMcp('tok', 'x')).emails.length, 20);
});

test('more than 25 lists exactly 25, the newest, so the digest sees it was cut', async () => {
  const threads = Array.from({ length: 30 }, (_, i) => ({
    id: `t${i}`,
    messages: [mail(`m${i}`, new Date(Date.UTC(2026, 10, 1) + i * DAY).toISOString())],
  }));
  google(threads);
  const { emails } = await listEmailsMcp('tok', 'x');
  assert.equal(emails.length, MAX_LISTED);
  assert.equal(emails[0].id, 'm29');
});

test('a search that never fills up is refused rather than listed with gaps', async () => {
  // Every match sits in the bin, so each page adds nothing and more remain.
  const threads = Array.from({ length: 50 }, (_, i) => ({
    id: `t${i}`,
    messages: [mail(`m${i}`, '2026-12-01T10:00:00Z', { labelIds: ['TRASH'] })],
  }));
  google(threads, { pageSize: 5 });
  await assert.rejects(() => listEmailsMcp('tok', 'x'), /the list would have gaps/);
});

test('mail in the bin is left out unless the search asks for it', async () => {
  const messages = [
    mail('m1', '2026-12-01T10:00:00Z', { labelIds: ['TRASH'] }),
    mail('m2', '2026-12-02T10:00:00Z'),
  ];
  google([{ id: 't1', messages }]);
  assert.deepEqual((await listEmailsMcp('tok', 'x')).emails.map((e) => e.id), ['m2']);
  const calls = google([{ id: 't1', messages }]);
  assert.equal((await listEmailsMcp('tok', 'in:trash')).emails.length, 2);
  assert.equal(calls[0].args.includeTrash, true);
});

test('a search for drafts says they cannot be seen, not that there are none', async () => {
  const calls = google([]);
  for (const q of ['in:drafts', 'is:draft', 'subject:x in:draft', '{in:drafts in:sent}']) {
    await assert.rejects(() => listEmailsMcp('tok', q), /do not report it as no drafts/, q);
  }
  assert.equal(calls.length, 0);
  // Leaving drafts out, or a label that merely starts with the word, is fine.
  await listEmailsMcp('tok', '-in:drafts');
  await listEmailsMcp('tok', 'label:draft-contracts');
});

test('a conversation adds only its messages from the days asked for', async () => {
  google([
    { id: 't1', messages: [mail('old', '2026-03-01T10:00:00Z'), mail('new', '2026-12-05T10:00:00Z')] },
  ]);
  const { emails } = await listEmailsMcp('tok', '{from:agnes has:userlabels} after:2026/12/04');
  assert.deepEqual(emails.map((e) => e.id), ['new']);
});

test('a date bounds the list only where it surely bounds the search', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const H = 3_600_000;
  // Midnight on the musician's clock may be up to 14 hours from midnight UTC.
  assert.deepEqual(searchWindow('a after:2026/12/04 before:2026/12/05', now), {
    from: Date.UTC(2026, 11, 4) - 14 * H,
    to: Date.UTC(2026, 11, 5) + 14 * H,
  });
  assert.equal(searchWindow('newer_than:3d', now).from, now - 5 * DAY);
  for (const q of [
    '',
    'after:2026/12/04 OR from:agnes',
    '{after:2026/12/04 from:agnes}',
    '(from:agnes after:2026/12/04)',
    '-after:2026/12/04',
    '"after:2026/12/04"',
    'subject:(x after:2026/12/04)',
    '{a after:2026/12/04',
    'before:soon',
  ]) {
    assert.deepEqual(searchWindow(q, now), { from: -Infinity, to: Infinity }, q);
  }
});

test('names and dates read as a mail header does', async () => {
  google([
    {
      id: 't1',
      messages: [
        mail('m1', '2026-12-01T10:00:00Z', {
          ccRecipients: ['plain@example.test'],
          addressDisplayNames: [
            { displayName: 'Agentur Example, Wien', emailAddress: 'Agnes@example.test' },
            { displayName: 'The Musician', emailAddress: 'musician@example.test' },
          ],
        }),
      ],
    },
  ]);
  const read = await readEmailMcp('tok', 'm1');
  assert.equal(read.from, '"Agentur Example, Wien" <agnes@example.test>');
  assert.equal(read.to, 'The Musician <musician@example.test>');
  assert.equal(read.cc, 'plain@example.test');
  assert.equal(read.date, 'Tue, 01 Dec 2026 10:00:00 GMT');
});

test('an attachment id is its MIME position, counted from one, never Gmail\'s volatile id', async () => {
  google([
    {
      id: 't1',
      messages: [
        mail('m1', '2026-12-01T10:00:00Z', {
          // Gmail numbers parts from zero.
          attachments: ['1.0', '2'].map((partId) => ({ partId, id: 'volatile', filename: 'r.pdf', mimeType: 'application/pdf' })),
        }),
      ],
    },
  ]);
  const read = await readEmailMcp('tok', 'm1');
  // The ids REST gave before 0022's move, so one a model already holds still works.
  assert.deepEqual(read.attachments.map((a) => a.id), ['2.1', '3']);
  assert.doesNotMatch(JSON.stringify(read), /volatile/);
});

test('a conversation is read oldest first, replies cut, HTML-only ones too', async () => {
  google([
    {
      id: 't1',
      messages: [
        mail('m2', '2026-12-02T10:00:00Z', {
          plaintextBody: 'Agreed, 4.500 € then.\n\nOn Tue, 1 Dec 2026 at 10:00, Agnes <agnes@example.test> wrote:\n> We offer 4.000 €.',
        }),
        mail('m3', '2026-12-03T10:00:00Z', {
          htmlBody: '<p>Fine.</p><div class="gmail_quote">On Wed someone wrote: 4.500 €</div>',
        }),
        mail('m1', '2026-12-01T10:00:00Z', { plaintextBody: 'We offer 4.000 €.' }),
      ],
    },
  ]);
  const thread = await readThreadMcp('tok', 't1');
  assert.deepEqual(thread.messages.map((m) => [m.position, m.id, m.text]), [
    [1, 'm1', 'We offer 4.000 €.'],
    [2, 'm2', 'Agreed, 4.500 € then.'],
    [3, 'm3', 'Fine.'],
  ]);
  assert.equal(thread.next_message, null);
  const rest = await readThreadMcp('tok', 't1', 3);
  assert.deepEqual([rest.total, rest.messages.length], [3, 1]);
});

test('malformed ids are refused before any request', async () => {
  const calls = google([]);
  await assert.rejects(() => readEmailMcp('tok', '../x'), /email_id is missing or malformed/);
  await assert.rejects(() => readThreadMcp('tok', '../x'), /thread_id is missing or malformed/);
  await assert.rejects(() => listEmailsMcp('tok', 'x'.repeat(2_001)), /nothing was searched/);
  assert.equal(calls.length, 0);
});

test('the list says when it holds whole conversations, and only then', async () => {
  const email = { id: 'm1', thread_id: 't1', subject: 'S', from: 'A', date: 'D', snippet: null };
  const text = async (result) => {
    const server = await createServer(async () => result, []);
    const { content } = await server._registeredTools.list_emails.handler({ query: 'x' });
    return content[0].text;
  };
  assert.match(await text({ emails: [email], whole_conversations: true }), /^Google lists whole conversations/);
  assert.match(await text({ emails: [email] }), /^- S/);
});
