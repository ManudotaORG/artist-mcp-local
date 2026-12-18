import assert from 'node:assert/strict';
import test from 'node:test';

import { OPERATIONS, WRITE_OPERATIONS, dispatchWith } from '../dist/dispatch.js';
import { WRITE_CAPABILITIES } from '../dist/grants.js';
import { createServer } from '../dist/server.js';

/**
 * The dispatcher refuses a write its caller was not granted, before a token is
 * resolved, whoever the caller is. Registration is the first gate; these hold
 * with no server in front of the dispatcher at all.
 */

const CAPABILITIES = Object.keys(WRITE_CAPABILITIES);
const noRecord = async () => {};
/** Every combination of capabilities, including none and all. */
const GRANT_SETS = Array.from({ length: 2 ** CAPABILITIES.length }, (_, bits) =>
  CAPABILITIES.filter((_, at) => bits & (2 ** at)),
);

const REACHED = 'reached the token lookup';
/** Stops at the token lookup, so nothing here can reach a network. */
const probe = (grants, options) => {
  const asked = [];
  const call = dispatchWith(
    async (provider) => {
      asked.push(provider);
      throw new Error(REACHED);
    },
    grants,
    noRecord,
    options,
  );
  return { call, asked };
};

const messageFrom = (promise) => promise.then(() => null, (err) => err.message);

test('with no grant, every write is refused before a token is resolved', async () => {
  for (const op of WRITE_OPERATIONS) {
    for (const options of [undefined, { budgetMs: 1_000 }]) {
      const { call, asked } = probe([], options);
      const message = await messageFrom(call(op, {}));
      assert.match(message, /was not granted/, op);
      assert.match(message, /Nothing was changed/, op);
      for (const capability of OPERATIONS[op].requires) assert.ok(message.includes(capability), op);
      assert.deepEqual(asked, [], `${op} asked for a token`);
    }
  }
});

test('a read needs no grant', async () => {
  for (const op of Object.keys(OPERATIONS).filter((name) => !WRITE_OPERATIONS.includes(name))) {
    const { call, asked } = probe([]);
    assert.equal(await messageFrom(call(op, {})), REACHED, op);
    assert.deepEqual(asked, [OPERATIONS[op].provider], op);
  }
});

/**
 * The two gates agree for every set of grants. A tool offered and then refused
 * would cost a user access they hold; a write allowed with no tool offered
 * would be a gap only this gate was covering.
 */
test('the dispatcher allows a write exactly when its tool is registered', async () => {
  for (const grants of GRANT_SETS) {
    const server = await createServer(async () => ({}), grants);
    const tools = Object.keys(server._registeredTools ?? {});
    assert.ok(tools.includes('list_notes'), 'no tools registered: the probe is wrong');
    for (const op of WRITE_OPERATIONS) {
      const allowed = (await messageFrom(probe(grants).call(op, {}))) === REACHED;
      assert.equal(allowed, tools.includes(op), `${op} with [${grants.join(', ')}]`);
    }
  }
});

test('a refusal names only what is missing', async () => {
  const message = await messageFrom(probe(['calendar-create']).call('edit_calendar_event', {}));
  assert.match(message, /calendar-delete/);
  assert.doesNotMatch(message, /calendar-create/);
});

test('dispatchers side by side keep their own grants', async () => {
  const granted = probe(['onenote-edit']);
  const plain = probe([]);
  const [first, second, third] = await Promise.all([
    messageFrom(granted.call('undo_write', {})),
    messageFrom(plain.call('undo_write', {})),
    messageFrom(granted.call('edit_onenote_page', {})),
  ]);
  assert.equal(first, REACHED);
  assert.match(second, /was not granted/);
  assert.equal(third, REACHED);
  assert.deepEqual(plain.asked, []);
});

test('an operation not in the table is refused before a token is resolved', async () => {
  for (const op of ['delete_onenote_page', 'toString', '__proto__']) {
    const { call, asked } = probe(CAPABILITIES, { budgetMs: 1_000 });
    assert.match(await messageFrom(call(op, {})), /Unknown operation/);
    assert.deepEqual(asked, []);
  }
});
