import assert from 'node:assert/strict';
import test from 'node:test';

import { updateRow } from '../dist/onenote-rows.js';
import { changeCell, isCellChange, isCellChangeOf, planCellChange } from '../dist/task-field.js';
import { isTick } from '../dist/task-tick.js';

/**
 * A field changed from the task view (0026): find the task on the page as read
 * now, check its cell still says what the view showed, and change that one cell
 * with update_row. Markup as in task-tick.test.mjs: OneNote's read-back form.
 */

const G = 'f164914f-307c-40bc-ab6c-c53ac48610c0';
const TABLE_ID = `table:{${G}}{243}`;
const LINE_ID = `p:{${G}}{27}`;

const td = (inner) => `<td style="border:1px solid">${inner}</td>`;
const header = (names) =>
  `<tr id="tr:{${G}}{244}">` +
  names.map((h) => `<td style="background-color:#efefef;border:1px solid"><span style="font-weight:bold">${h}</span></td>`).join('') +
  '</tr>';
const NAMES = ['Aufgabe', 'Verantwortlich', 'Frist', 'Status', 'Priorität'];
const task = (text, { frist = 'UNKNOWN', prio = '', done = false } = {}) =>
  `<tr>${td(`<span data-tag="${done ? 'to-do:completed' : 'to-do'}">${text}</span>`)}${td('Rene')}${td(frist)}${td('OFFEN')}${td(prio)}</tr>`;
const table = (rows, names = NAMES) =>
  `<table id="${TABLE_ID}" style="border:1px solid;border-collapse:collapse">${header(names)}${rows.join('')}</table>`;
const line = (text) => `<p id="${LINE_ID}" data-tag="to-do" style="margin-top:5.5pt">${text}</p>`;
const page = (...parts) =>
  `<html><head><title>CL Aufgaben — Test</title></head><body><div id="div:{${G}}{1}">${parts.join('')}</div></body></html>`;

const rows = [task('Hotel buchen', { frist: '20.12.2026' }), task('Vertrag zur&#252;cksenden')];

test('a Frist is planned as update_row on that column, with what the cell said before', () => {
  assert.deepEqual(planCellChange(page(table(rows)), 'Hotel buchen', 'Frist', '22.12.2026', '20.12.2026'), {
    element_id: TABLE_ID,
    row: 'Hotel buchen',
    column: 'Frist',
    before: '20.12.2026',
  });
});

test('the column is matched whatever its case, and named as the page spells it', () => {
  const plan = planCellChange(page(table(rows)), 'Hotel buchen', 'frist', '22.12.2026', null);
  assert.equal(plan.column, 'Frist');
});

test('a cell that no longer says what the view showed is refused, naming what it says now', () => {
  const plan = planCellChange(page(table(rows)), 'Hotel buchen', 'Frist', '22.12.2026', '18.12.2026');
  assert.equal(plan.refused, 'stale');
  assert.match(plan.message, /jetzt: 20\.12\.2026/);
});

test('the same value, a missing column, a line, no task and two tasks are each refused', () => {
  const html = page(table(rows));
  assert.equal(planCellChange(html, 'Hotel buchen', 'Frist', '20.12.2026', null).refused, 'unchanged');
  assert.equal(planCellChange(html, 'Hotel buchen', 'Kategorie', 'X', null).refused, 'no_column');
  assert.equal(planCellChange(page(line('Anrufen')), 'Anrufen', 'Frist', '01.01.2027', null).refused, 'line');
  assert.equal(planCellChange(html, 'Gibt es nicht', 'Frist', '01.01.2027', null).refused, 'not_found');
  assert.equal(
    planCellChange(page(table([...rows, task('Hotel buchen')])), 'Hotel buchen', 'Frist', '01.01.2027', null).refused,
    'several',
  );
});

test('the plan goes through the real update_row: only that cell changes, and the log entry is a field change, not a tick', async () => {
  const before = page(table(rows));
  const after = before.replace('>20.12.2026<', '>22.12.2026<');
  let reads = 0;
  const logged = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) =>
    (init.method ?? 'GET') === 'GET'
      ? new Response((reads += 1) === 1 ? before : after, { status: 200, headers: { etag: 'W/"1"' } })
      : new Response(null, { status: 204 });
  try {
    const plan = planCellChange(before, 'Hotel buchen', 'Frist', '22.12.2026', '20.12.2026');
    const result = await updateRow(
      't',
      { page_id: 'p1', action: 'update_row', element_id: plan.element_id, row: plan.row, set: { [plan.column]: '22.12.2026' } },
      async (entry) => void logged.push(entry),
    );
    assert.equal(result.changed, true);
  } finally {
    globalThis.fetch = original;
  }
  const done = logged.find((e) => e.status === 'done');
  assert.equal(isCellChange(done, ['Frist', 'Priorität']), true);
  assert.equal(isCellChange(done, ['Priorität']), false, 'a Frist change is not a Priorität change');
  assert.equal(isTick(done), false);
  assert.equal(isCellChangeOf(done, 'Hotel buchen', ['Frist']), true);
  assert.equal(isCellChangeOf(done, 'Vertrag zurücksenden', ['Frist']), false);
});

test('a tick, or a write changing two cells, is not a field change', () => {
  const wrote = (before, after, bd = false, ad = false) => ({
    operation: 'update_table_row',
    target: 'p1',
    wrote: JSON.stringify({ header: NAMES, before: { cells: before, done: bd }, after: { cells: after, done: ad } }),
  });
  const cells = ['Hotel buchen', 'Rene', '20.12.2026', 'OFFEN', ''];
  assert.equal(isCellChange(wrote(cells, ['Hotel buchen', 'Rene', '20.12.2026', 'ERLEDIGT', ''], false, true), ['Frist', 'Status']), false);
  assert.equal(isCellChange(wrote(cells, ['Hotel buchen', 'Anna', '22.12.2026', 'OFFEN', '']), ['Frist']), false);
  assert.equal(isCellChange(wrote(cells, ['Hotel buchen', 'Rene', '20.12.2026', 'OFFEN', 'Hoch']), ['Priorität']), true);
  assert.equal(isCellChange({ operation: 'replace_onenote_element', target: 'p1', wrote: '<p/>' }, ['Frist']), false);
});

/** A dispatcher stand-in: records what was asked, answers from a script. */
const fakeCall = (pages, { edit = async () => ({ write_ids: ['w-1'] }) } = {}) => {
  const calls = [];
  let read = 0;
  const call = async (op, params) => {
    calls.push({ op, params });
    if (op === 'read_note') return { html: pages[Math.min(read++, pages.length - 1)] };
    if (op === 'edit_onenote_page') return edit(params);
    throw new Error(`unexpected ${op}`);
  };
  return { call, calls };
};

test('changeCell reads, writes the one cell with update_row, and reads back', async () => {
  const before = page(table(rows));
  const after = before.replace('>20.12.2026<', '>22.12.2026<');
  const { call, calls } = fakeCall([before, after]);
  const outcome = await changeCell(call, 'p1', 'Hotel buchen', 'Frist', '22.12.2026', '20.12.2026');
  assert.equal(outcome.changed, true);
  assert.equal(outcome.write_id, 'w-1');
  assert.equal(outcome.before, '20.12.2026');
  assert.equal(outcome.verified, true);
  assert.deepEqual(calls[1].params, {
    page_id: 'p1',
    action: 'update_row',
    element_id: TABLE_ID,
    row: 'Hotel buchen',
    set: { Frist: '22.12.2026' },
  });
});

test('a refused change writes nothing', async () => {
  const { call, calls } = fakeCall([page(table(rows))]);
  const outcome = await changeCell(call, 'p1', 'Hotel buchen', 'Frist', '22.12.2026', '18.12.2026');
  assert.equal(outcome.changed, false);
  assert.equal(outcome.reason, 'stale');
  assert.deepEqual(calls.map((c) => c.op), ['read_note']);
});

test('a write whose response is lost counts as done when the page shows the new value, and as failed when not', async () => {
  const before = page(table(rows));
  const after = before.replace('>20.12.2026<', '>22.12.2026<');
  const lost = async () => {
    throw new Error('Graph timed out');
  };
  const landed = await changeCell(fakeCall([before, after], { edit: lost }).call, 'p1', 'Hotel buchen', 'Frist', '22.12.2026', null);
  assert.equal(landed.changed, true);
  assert.equal(landed.write_id, null);
  assert.equal(landed.response_lost, true);
  const failed = await changeCell(fakeCall([before, before], { edit: lost }).call, 'p1', 'Hotel buchen', 'Frist', '22.12.2026', null);
  assert.equal(failed.changed, false);
  assert.equal(failed.reason, 'failed');
});
