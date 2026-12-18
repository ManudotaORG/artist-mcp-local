import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_QUERY_CHARS } from '../dist/mail.js';
import { listEmailsMcp } from '../dist/mail-mcp.js';

/**
 * A Gmail search is sent whole, or refused — never cut.
 *
 * It used to be sliced at 500 characters. The digest's search is an OR group
 * of a project's counterparts with `has:userlabels` and the date at the end, so
 * the slice removed the very terms that bounded it, and every message past the
 * cut stopped matching while the reply named the whole query. Found when a
 * three-week digest search on hosted came back with nothing at all.
 */

const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

const capture = () => {
  const queries = [];
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    if (name === 'search_threads') queries.push(args.query);
    return new Response(
      JSON.stringify({ id: 1, jsonrpc: '2.0', result: { structuredContent: { threads: [] } } }),
      { status: 200 },
    );
  };
  return queries;
};

const digestQuery = (count) =>
  `{${Array.from({ length: count }, (_, i) => `from:counterpart${i}@example.org`).join(' ')} has:userlabels} after:2026/11/01`;

test('a long digest search reaches Gmail whole, its last terms included', async () => {
  const queries = capture();
  const query = digestQuery(40);
  assert.ok(query.length > 500 && query.length <= MAX_QUERY_CHARS, `fixture is ${query.length}`);
  await listEmailsMcp('token', query);
  assert.ok(queries.length > 0);
  for (const sent of queries) assert.ok(sent.includes(query), sent);
});

test('a search over the limit is refused, says how to split it, and searches nothing', async () => {
  const queries = capture();
  const query = digestQuery(80);
  assert.ok(query.length > MAX_QUERY_CHARS);
  await assert.rejects(listEmailsMcp('token', query), /nothing was searched.*Split it into several searches/s);
  assert.deepEqual(queries, []);
});
