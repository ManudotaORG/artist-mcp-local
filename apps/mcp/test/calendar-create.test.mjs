import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { draftFrom, idempotencyId, refuseUnsettled } from '../dist/calendar.js';
import { recordWrite, auditPath } from '../dist/audit.js';

/**
 * Redirected away from the real audit log before any test runs; node --test
 * gives each file its own process.
 */
process.env.ARTIST_MCP_AUDIT = join(
  await mkdtemp(join(tmpdir(), 'artist-audit-suite-')),
  'writes.log',
);

const draft = {
  calendar_id: 'primary',
  summary: 'Quartet at St Mary',
  start: '2026-10-16T20:00:00',
  end: '2026-10-16T22:00:00',
  time_zone: 'Europe/Madrid',
  location: null,
  description: null,
};

const params = {
  calendar_id: 'primary',
  summary: 'Quartet at St Mary',
  start: '2026-10-16T20:00:00',
  end: '2026-10-16T22:00:00',
  time_zone: 'Europe/Madrid',
};

// ------------------------------------------------------------- the refusals

test('an unsettled value is refused, in every spelling the pack uses', () => {
  for (const bad of ['UNKNOWN', 'unknown', 'TBC', 'tbd', 'Venue ??', 'St Mary (TBC)']) {
    assert.throws(
      () => refuseUnsettled({ ...draft, location: bad }),
      /not settled/,
      `${bad} was not refused`,
    );
  }
  // And it says which field, so the musician knows what to settle.
  assert.throws(() => refuseUnsettled({ ...draft, summary: 'Wedding TBC' }), /The title is not settled/);
});

test('a settled value that merely contains those letters is not refused', () => {
  assert.doesNotThrow(() => refuseUnsettled({ ...draft, summary: 'Unknown Pleasures tribute night' }));
  assert.doesNotThrow(() => refuseUnsettled({ ...draft, location: 'Tbilisi Hall' }));
});

// The shape of an event, kept by draftFrom for every create, edit and move.

test('a timed event with no time zone is refused rather than guessed', () => {
  const { time_zone, ...noZone } = params;
  assert.throws(() => draftFrom(noZone), /time_zone is required/);
});

test('a mismatched start and end kind is refused', () => {
  assert.throws(() => draftFrom({ ...params, start: '2026-10-16' }), /same kind/);
});

/**
 * Google reads an all-day `end.date` as exclusive, so equal dates are an empty
 * range.
 */
test('an all-day event ending on its own start date is refused, with the fix', () => {
  assert.throws(
    () => draftFrom({ summary: 'Classical Horizons', start: '2028-09-11', end: '2028-09-11' }),
    /exclusive.*2028-09-12/s,
  );
});

test('a zero-length timed event is refused', () => {
  assert.throws(() => draftFrom({ ...params, end: params.start }), /same moment/);
});

test('an event that ends before it starts is refused', () => {
  assert.throws(() => draftFrom({ ...params, end: '2026-10-16T19:00:00' }), /ends before it starts/);
});

/**
 * Google reads an all-day `end.date` as exclusive, so equal dates are an empty
 * range.
 */
// ---------------------------------------------------------- one call (0009)

/**
 * One call since 0009; a token from an older client is ignored, not refused.
 */
// ---------------------------------------------------------- double booking

/**
 * Derived from the payload alone, so double-booking protection does not depend
 * on a token.
 */
test('the event id is stable for a payload', async () => {
  const id = await idempotencyId(draft);
  assert.equal(id, await idempotencyId({ ...draft }));
  // Google's rules: base32hex, 5 to 1024 characters.
  assert.match(id, /^[0-9a-v]{5,1024}$/);
  assert.notEqual(id, await idempotencyId({ ...draft, start: '2026-10-17T20:00:00' }));
});

/**
 * A trashed event still holds its id, so the answer must say it is in the bin.
 */
// ------------------------------------------- what the preview used to show

/** Taken before the write, so the new event is not in it. */
// ---------------------------------------------------------------- the audit

test('a write leaves a line naming what, where and from which page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artist-audit-'));
  const previous = process.env.ARTIST_MCP_AUDIT;
  process.env.ARTIST_MCP_AUDIT = join(dir, 'writes.log');
  try {
    await recordWrite({
      operation: 'create_calendar_event',
      summary: 'Quartet at St Mary',
      target: 'primary/abc',
      source_page: 'page-id-1',
    });
    const line = JSON.parse(await readFile(auditPath(), 'utf8'));
    assert.equal(line.target, 'primary/abc');
    assert.equal(line.source_page, 'page-id-1');
    assert.ok(line.at, 'no timestamp');
  } finally {
    if (previous === undefined) delete process.env.ARTIST_MCP_AUDIT;
    else process.env.ARTIST_MCP_AUDIT = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unwritable audit does not turn a successful write into a failure', async () => {
  // A file standing where a directory would have to be. ENOTDIR on every
  // platform, unlike a path such as /proc/... which exists on Linux and not on
  // macOS and so tests something different depending on where it runs.
  const dir = await mkdtemp(join(tmpdir(), 'artist-audit-'));
  const blocker = join(dir, 'in-the-way');
  await writeFile(blocker, 'not a directory');

  const previous = process.env.ARTIST_MCP_AUDIT;
  process.env.ARTIST_MCP_AUDIT = join(blocker, 'writes.log');
  try {
    await recordWrite({ operation: 'x', summary: 'y', target: 'z' });
  } finally {
    if (previous === undefined) delete process.env.ARTIST_MCP_AUDIT;
    else process.env.ARTIST_MCP_AUDIT = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * The audit is written where the event is made, so a caller reaching
 * createEvent directly still leaves a trace.
 */
// ------------------------------------------------------------------ deleting

const ARTIST_EVENT = {
  id: 'artistabc123',
  summary: 'Quartet at St Mary',
  start: { dateTime: '2026-10-16T20:00:00+02:00', timeZone: 'Europe/Madrid' },
  end: { dateTime: '2026-10-16T22:00:00+02:00', timeZone: 'Europe/Madrid' },
};

const serving = (event) => async (url, init) => {
  if (init?.method === 'DELETE') return new Response(null, { status: 204 });
  return new Response(JSON.stringify(event), { status: 200 });
};

/** Google answers in UTC while the event carries its own zone. */