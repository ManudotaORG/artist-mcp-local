import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

/**
 * A tag can be moved to other code, and these workflows can push to the
 * repository `main` deploys from. The version stays in a comment, which
 * Dependabot reads and updates with the commit.
 */
test('every action is pinned to a commit, with its version beside it', () => {
  const root = new URL('../.github/workflows/', import.meta.url);
  const used = readdirSync(root).flatMap((file) =>
    [...readFileSync(new URL(file, root), 'utf8').matchAll(/uses:\s*(.+)$/gm)].map((m) => `${file}: ${m[1]}`),
  );
  assert.ok(used.length > 0, 'found no actions: the probe is wrong');
  assert.deepEqual(used.filter((line) => !/: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line)), []);
});
