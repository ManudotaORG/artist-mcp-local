/**
 * Changing one cell of a task row from the hosted task view (0026): the Frist
 * first, and later other columns such as Priorität. Like a tick (0023), the
 * snapshot only names the task; the change is planned from a fresh read of the
 * page and written with `update_row`, which the dispatcher already has, and
 * `undo_write` takes it back. Here, beside `task-tick.ts`, so what a task is
 * stays defined once.
 */
import { asText, childElements } from './onenote-patch.js';
import { tableSpans, type Call, type LoggedTick } from './task-tick.js';
import { pageTasks, taggedLines, type PageTasks } from './tasks.js';

const TASK_COLUMN = /^(aufgaben?|tasks?|to-?dos?)$/i;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const sameName = (a: string, b: string): boolean => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
const isTagged = (html: string): boolean => /data-tag="[^"]*\bto-do\b/i.test(html);

export type CellPlan = {
  /** The table's generated id, for `update_row`'s `element_id`. */
  element_id: string;
  /** The task text `update_row` matches the row by. */
  row: string;
  /** The column's header, as the page spells it, for `update_row`'s `set`. */
  column: string;
  /** What the cell said before, as tasks mode reads it. Shown with the result, since the change overwrites it. */
  before: string;
};

export type CellRefusalReason =
  | 'not_found'
  | 'several'
  | 'line'
  | 'no_column'
  | 'not_task_table'
  | 'stale'
  | 'unchanged';

export type CellRefusal = { refused: CellRefusalReason; message: string };

/** What the view says for each refusal. German, because the view is the musician's. */
const REFUSAL: Record<CellRefusalReason, (column: string) => string> = {
  not_found: () => 'Diese Aufgabe steht so nicht mehr auf der Seite.',
  several: () => 'Diese Aufgabe steht mehrmals auf der Seite.',
  line: (c) => `Diese Aufgabe steht nicht in einer Tabelle, sie hat keine Spalte ${c}.`,
  no_column: (c) => `Die Tabelle dieser Aufgabe hat keine Spalte ${c}.`,
  not_task_table: () => 'Diese Aufgabe steht in einer Tabelle ohne Aufgaben-Spalte.',
  stale: (c) => `${c} wurde inzwischen auf der Seite geändert.`,
  unchanged: (c) => `${c} steht schon so auf der Seite.`,
};

const refuse = (refused: CellRefusalReason, column: string, detail = ''): CellRefusal => ({
  refused,
  message: detail === '' ? REFUSAL[refused](column) : `${REFUSAL[refused](column)} (${detail})`,
});

/** The cell of a read task under this column, by the name tasks mode gives it. */
const cellOf = (cells: Record<string, string>, column: string): { name: string; text: string } | null => {
  const name = Object.keys(cells).find((key) => sameName(key, column));
  return name === undefined ? null : { name, text: cells[name] };
};

/** The id of the task table holding this task in its task column, or null. */
const tableIdOf = (html: string, text: string): string | null => {
  const body = html.replace(/<head[\s\S]*?<\/head>/i, '');
  for (const table of tableSpans(body)) {
    if (!isTagged(table.html)) continue;
    const rows = childElements(table.html, 'tr');
    if (rows.length < 2) continue;
    const header = childElements(rows[0], 'td|th').map((c) => oneLine(asText(c)));
    const taskAt = header.findIndex((cell) => TASK_COLUMN.test(cell));
    if (taskAt < 0) continue;
    const hit = rows.slice(1).some((row) => {
      const lines = taggedLines(childElements(row, 'td|th')[taskAt] ?? '');
      return lines.length === 1 && lines[0].text === text;
    });
    if (hit) return table.html.match(/^<table\b[^>]*\bid="([^"]+)"/i)?.[1] ?? null;
  }
  return null;
};

/**
 * How to set `column` of the task named `text` to `value` on this page, or why
 * not. `expected` is what the view showed in that cell; a page that says
 * something else now is refused, so a change made in OneNote since the
 * snapshot is never overwritten unseen. Pure.
 */
export const planCellChange = (
  html: string,
  text: string,
  column: string,
  value: string,
  expected: string | null,
): CellPlan | CellRefusal => {
  const wanted = oneLine(text);
  const found = pageTasks(html).tasks.filter((t) => t.text === wanted);
  if (found.length === 0) return refuse('not_found', column);
  if (found.length > 1) return refuse('several', column);
  const [task] = found;
  if (task.cells === null) return refuse('line', column);
  const cell = cellOf(task.cells, column);
  if (cell === null) return refuse('no_column', column);
  // Tasks mode reads an empty cell as "", and the view shows UNKNOWN as unset.
  if (expected !== null && oneLine(cell.text) !== oneLine(expected)) {
    return refuse('stale', column, `jetzt: ${cell.text === '' ? 'leer' : cell.text}`);
  }
  if (oneLine(cell.text) === oneLine(value)) return refuse('unchanged', column);
  const tableId = tableIdOf(html, wanted);
  if (tableId === null) return refuse('not_task_table', column);
  return { element_id: tableId, row: wanted, column: cell.name, before: cell.text };
};

export type CellOutcome =
  | {
      changed: true;
      /** Null when the response was lost but the page shows the new value; the id is then in the log's pending line. */
      write_id: string | null;
      tasks: PageTasks | null;
      before: string;
      /** True when the read after the write shows the new value. */
      verified: boolean;
      response_lost: boolean;
    }
  | {
      changed: false;
      reason: CellRefusalReason | 'failed';
      message: string;
      tasks: PageTasks | null;
    };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const readPage = async (call: Call, pageId: string): Promise<string> => {
  const read = await call<{ html?: string }>('read_note', { note_id: pageId, include_html: true });
  if (typeof read.html !== 'string') throw new Error('The page came back without its content.');
  return read.html;
};

const reread = async (call: Call, pageId: string): Promise<PageTasks | null> => {
  try {
    return pageTasks(await readPage(call, pageId));
  } catch {
    return null;
  }
};

/** Whether a read of the page shows this task's cell holding `value`. */
const readsValue = (tasks: PageTasks | null, text: string, column: string, value: string): boolean => {
  const wanted = oneLine(text);
  const task = tasks?.tasks.find((t) => t.text === wanted);
  const cell = task?.cells ? cellOf(task.cells, column) : null;
  return cell !== null && cell !== undefined && oneLine(cell.text) === oneLine(value);
};

/** Change one cell: read the page, plan, write with update_row, read again. Never retried. */
export const changeCell = async (
  call: Call,
  pageId: string,
  text: string,
  column: string,
  value: string,
  expected: string | null,
): Promise<CellOutcome> => {
  let html: string;
  try {
    html = await readPage(call, pageId);
  } catch (err) {
    return { changed: false, reason: 'failed', message: messageOf(err), tasks: null };
  }
  const plan = planCellChange(html, text, column, value, expected);
  if ('refused' in plan) {
    return { changed: false, reason: plan.refused, message: plan.message, tasks: pageTasks(html) };
  }

  let writeId: string | undefined;
  try {
    const result = await call<{ write_ids?: string[] }>('edit_onenote_page', {
      page_id: pageId,
      action: 'update_row',
      element_id: plan.element_id,
      row: plan.row,
      set: { [plan.column]: value },
    });
    writeId = result.write_ids?.[0];
  } catch (err) {
    // A failed write may still have landed, so the re-read decides.
    const after = await reread(call, pageId);
    if (readsValue(after, text, column, value)) {
      return { changed: true, write_id: null, tasks: after, before: plan.before, verified: true, response_lost: true };
    }
    return { changed: false, reason: 'failed', message: messageOf(err), tasks: after };
  }
  if (writeId === undefined) {
    return { changed: false, reason: 'failed', message: 'Die Änderung nannte keine Kennung.', tasks: await reread(call, pageId) };
  }
  const tasks = await reread(call, pageId);
  return {
    changed: true,
    write_id: writeId,
    tasks,
    before: plan.before,
    verified: readsValue(tasks, text, column, value),
    response_lost: false,
  };
};

type RowWrite = {
  header?: string[];
  before?: { cells?: string[]; done?: boolean };
  after?: { cells?: string[]; done?: boolean };
};

const rowWrite = (entry: LoggedTick): RowWrite | null => {
  if (entry.operation !== 'update_table_row' || typeof entry.wrote !== 'string') return null;
  try {
    return JSON.parse(entry.wrote) as RowWrite;
  } catch {
    return null;
  }
};

/**
 * Whether a logged write changed exactly one cell of a task row, in one of
 * these columns, and nothing else: no tick, no other cell. So the view's undo
 * button can take back only a change the view could have made.
 */
export const isCellChange = (entry: LoggedTick, columns: readonly string[]): boolean => {
  const wrote = rowWrite(entry);
  if (wrote === null) return false;
  const header = wrote.header ?? [];
  const before = wrote.before?.cells ?? [];
  const after = wrote.after?.cells ?? [];
  if (wrote.before?.done !== wrote.after?.done || before.length !== after.length) return false;
  const changed = before.map((cell, at) => (cell === after[at] ? -1 : at)).filter((at) => at >= 0);
  return changed.length === 1 && columns.some((c) => sameName(header[changed[0]] ?? '', c));
};

/** Whether a logged cell change is of the task with this text, to find the write id of a lost response. */
export const isCellChangeOf = (entry: LoggedTick, text: string, columns: readonly string[]): boolean => {
  if (!isCellChange(entry, columns)) return false;
  const wanted = oneLine(text);
  const cells = rowWrite(entry)?.before?.cells ?? [];
  return cells.some((cell) => oneLine(cell) === wanted || oneLine(cell).startsWith(`${wanted} `));
};
