import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_ATTACHMENT_BYTES } from '../dist/attachments.js';
import { dispatchWith } from '../dist/dispatch.js';
import { gmailLoaderMcp } from '../dist/gmail-attachment.js';
import { minimalPdf } from './helpers/pdf.mjs';

/**
 * Attachments for a user on Google's MCP servers (0022). Google's tools cannot
 * open one, so the download stays on the Gmail API: that call and no other,
 * with a switch that stops it.
 */

const pdf = minimalPdf([{ text: 'Honorar 4.500 Euro, zahlbar nach dem letzten Konzert. '.repeat(5), image: null }]);
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

const google = (answer) => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const name = init.body ? JSON.parse(init.body).params.name : undefined;
    calls.push({ url: String(url), method: init.method ?? 'GET', name });
    if (name === 'get_message') {
      const structuredContent = {
        id: 'm1',
        attachments: [
          { id: 'handle-a', partId: '1', filename: 'vertrag.pdf', mimeType: 'application/pdf' },
          { id: 'handle-b', partId: '2.0', filename: 'foto.jpg', mimeType: 'image/jpeg' },
        ],
      };
      return new Response(JSON.stringify({ id: 1, jsonrpc: '2.0', result: { structuredContent } }));
    }
    return answer ? answer() : new Response(JSON.stringify({ size: pdf.length, data: b64url(pdf) }));
  };
  return calls;
};

const onMcp = (options = {}) =>
  dispatchWith(async () => 'tok', [], undefined, options);

test.afterEach(() => {
  delete globalThis.fetch;
});

test('a file is read, and the download is the only call to the Gmail API', async () => {
  const calls = google();
  const file = await onMcp()('read_gmail_attachment', { email_id: 'm1', attachment_id: '2' });
  assert.equal(file.kind, 'text');
  assert.match(file.text, /Honorar 4\.500 Euro/);
  assert.equal(file.size, pdf.length);
  assert.deepEqual(calls, [
    { url: 'https://gmailmcp.googleapis.com/mcp/v1', method: 'POST', name: 'get_message' },
    {
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/handle-a',
      method: 'GET',
      name: undefined,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(file), /handle-/, "Gmail's own handle was published");
});

test('switched off, the file is named, the way round is given, and nothing is fetched', async () => {
  for (const op of ['map_gmail_attachment', 'read_gmail_attachment', 'load_gmail_image']) {
    const calls = google();
    await assert.rejects(
      () => onMcp({ gmailDownloads: false })(op, { email_id: 'm1', attachment_id: '2' }),
      (err) => {
        assert.match(err.message, /vertrag\.pdf \(application\/pdf\) is attached/);
        assert.match(err.message, /nothing in it was read/);
        assert.match(err.message, /OneNote page; read_page_attachment/);
        assert.equal(err.reconnectNeeded, false);
        return true;
      },
      op,
    );
    assert.deepEqual(calls.map((c) => c.name), ['get_message'], op);
  }
});

test('a file over the limit is stopped at its stated size, not downloaded', async () => {
  const size = MAX_ATTACHMENT_BYTES + 1;
  let pulled = 0;
  let cancelled = false;
  google(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1;
            const text = pulled === 1 ? `{\n  "size": ${size},\n  "data": "` : 'A'.repeat(64 * 1024);
            controller.enqueue(new TextEncoder().encode(text));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  const file = await onMcp()('read_gmail_attachment', { email_id: 'm1', attachment_id: '2' });
  assert.equal(file.kind, 'too_large');
  assert.equal(file.size, size);
  assert.ok(cancelled && pulled < 5, `read ${pulled} chunks`);
});

test('without a stated size the read still stops at the limit', async () => {
  let sent = 0;
  google(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            const chunk = sent === 0 ? '{"data":"' : 'A'.repeat(1024 * 1024);
            sent += chunk.length;
            controller.enqueue(new TextEncoder().encode(chunk));
          },
        }),
      ),
  );
  const loaded = await gmailLoaderMcp('tok', 'm1', '2', true)();
  assert.deepEqual([loaded.oversized, loaded.meta.size], [true, null]);
  assert.ok(sent < MAX_ATTACHMENT_BYTES * 1.6, `read ${sent} bytes`);
});

test('an unknown attachment names what is there, and an answer without a file is an error', async () => {
  google();
  await assert.rejects(
    gmailLoaderMcp('tok', 'm1', '9', true)(),
    /no attachment 9\. Available: 2 \(vertrag\.pdf\), 3\.1 \(foto\.jpg\)/,
  );
  for (const body of ['{}', '', '{"size":5,"data":']) {
    google(() => new Response(body));
    await assert.rejects(gmailLoaderMcp('tok', 'm1', '2', true)(), /no data for that attachment/, body);
  }
});

test('malformed ids are refused before any request', () => {
  const calls = google();
  assert.throws(() => gmailLoaderMcp('tok', '../x', '1', true), /email_id is missing or malformed/);
  assert.throws(() => gmailLoaderMcp('tok', 'm1', '../x', true), /attachment_id is missing or malformed/);
  assert.equal(calls.length, 0);
});

test('the modules of the new route reach the Gmail API in this one place', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (name) => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');
  const rest = /\b(gmailGet|calendarGet|getWithRetry|GMAIL|CALENDAR)\(|\$\{(GMAIL|CALENDAR)\}|\bfetch\(/g;
  const found = {};
  for (const name of ['mail-mcp.ts', 'calendar-mcp.ts', 'calendar-write-mcp.ts', 'gmail-attachment.ts']) {
    found[name] = [...(await read(name)).matchAll(rest)].map((m) => m[0]);
  }
  assert.deepEqual(found, {
    'mail-mcp.ts': [],
    'calendar-mcp.ts': [],
    'calendar-write-mcp.ts': [],
    'gmail-attachment.ts': ['getWithRetry(', '${GMAIL}'],
  });
});
