/**
 * Ticking one task done from the hosted task view (0023), or reopening a done
 * one (0028): the same writes with `done` turned the other way. The snapshot holds no
 * element ids, so a tick reads the page as it is now, finds the task by the
 * text tasks mode gives it, and writes through existing operations
 * (`update_row` for a row, a replace with `expect` for a line). Here, beside
 * `pageTasks`, so what a task is stays defined once.
 */
import { asText, childElements, validateFragment } from './onenote-patch.js';
import { pageTasks, taggedLines, type PageTasks } from './tasks.js';

/** A header naming the task column, as `update_row` and tasks mode match it. */
const TASK_COLUMN = /^(aufgaben?|tasks?|to-?dos?)$/i;
const STATUS_COLUMN = /^status$/i;
const TAG = /data-tag="([^"]*)"/i;

/** The word `policy:tasks` names for done, used where a table has no ticked row to learn from. */
export const DEFAULT_DONE_WORD = 'ERLEDIGT';
/** The word for open, used where a table has no open row to learn from (0028). */
export const DEFAULT_OPEN_WORD = 'OFFEN';

export type TickPlan =
  | {
      kind: 'row';
      /** The table's generated id, for `update_row`'s `element_id`. */
      element_id: string;
      /** The task text `update_row` matches the row by. */
      row: string;
      /** The Status cell to set with the tick, by header name; empty where the table has none. */
      set: Record<string, string>;
      /** What the Status cell said before, or null. Shown with the result, since the tick overwrites it. */
      status_before: string | null;
    }
  | {
      kind: 'line';
      element_id: string;
      /** The paragraph as it will be written: as read, with its tag turned and its ids gone. */
      html: string;
      /** The paragraph's text as read, for the replace's stale-state check. */
      expect: string;
    };

export type TickRefusalReason =
  | 'not_found'
  | 'several'
  | 'done'
  | 'open'
  | 'status_words'
  | 'formatting'
  | 'not_task_table';

export type TickRefusal = { refused: TickRefusalReason; message: string };

/** What the view says for each refusal. German, because the view is the musician's. */
const REFUSAL: Record<TickRefusalReason, string> = {
  not_found: 'Diese Aufgabe steht so nicht mehr auf der Seite.',
  several: 'Diese Aufgabe steht mehrmals auf der Seite.',
  done: 'Schon erledigt.',
  open: 'Schon wieder offen.',
  status_words: 'Die Spalte Status nennt den Stand unterschiedlich',
  formatting: 'Diese Zeile hat eine Formatierung, die hier nicht erhalten bliebe.',
  not_task_table: 'Diese Aufgabe steht in einer Tabelle ohne Aufgaben-Spalte.',
};

const refuse = (refused: TickRefusalReason, detail = ''): TickRefusal => ({
  refused,
  message: detail === '' ? REFUSAL[refused] : `${REFUSAL[refused]} (${detail}).`,
});

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const cellText = (cell: string): string => oneLine(asText(cell));
const isTagged = (html: string): boolean => /data-tag="[^"]*\bto-do\b/i.test(html);
const isDone = (html: string): boolean => /data-tag="[^"]*\bto-do:completed\b/i.test(html);

/** Where each outermost table sits in the body, so lines can be looked for outside them. */
export const tableSpans = (body: string): { start: number; end: number; html: string }[] => {
  const spans: { start: number; end: number; html: string }[] = [];
  const pattern = /<(\/?)table\b[^>]*>/gi;
  let depth = 0;
  let start = -1;
  for (const match of body.matchAll(pattern)) {
    if (match[1] === '') {
      if (depth === 0) start = match.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) {
        const end = match.index + match[0].length;
        spans.push({ start, end, html: body.slice(start, end) });
      }
    }
  }
  return spans;
};

type Candidate =
  | { kind: 'row'; done: boolean; plan: () => TickPlan | TickRefusal }
  | { kind: 'line'; done: boolean; plan: () => TickPlan | TickRefusal };

/** Every place on the page whose task text is `text`: table rows, then lines outside tables. */
const candidates = (html: string, text: string, done: boolean): Candidate[] => {
  const body = html.replace(/<head[\s\S]*?<\/head>/i, '');
  const tables = tableSpans(body);
  const found: Candidate[] = [];

  for (const table of tables) {
    if (!isTagged(table.html)) continue;
    const tableId = table.html.match(/^<table\b[^>]*\bid="([^"]+)"/i)?.[1] ?? null;
    const rows = childElements(table.html, 'tr');
    const header = rows.length === 0 ? [] : childElements(rows[0], 'td|th').map(cellText);
    const taskAt = header.findIndex((cell) => TASK_COLUMN.test(cell));
    const statusAt = header.findIndex((cell) => STATUS_COLUMN.test(cell));

    rows.forEach((row, index) => {
      const cells = childElements(row, 'td|th');
      cells.forEach((cell, at) => {
        const lines = taggedLines(cell);
        const hit = lines.find((line) => line.text === text);
        if (hit === undefined) return;
        found.push({
          kind: 'row',
          done: hit.done,
          plan: () => {
            if (tableId === null || index === 0 || taskAt < 0 || at !== taskAt || header.length < 2) {
              return refuse('not_task_table');
            }
            // update_row ticks the one tag in the task cell; a cell holding two
            // tasks would have the wrong one ticked, or both.
            if (lines.length !== 1) return refuse('several', 'mehrere Aufgaben in einer Zelle');
            return planRow(rows, header, taskAt, statusAt, tableId, text, cells, done);
          },
        });
      });
    });
  }

  // Lines: tagged paragraphs outside every table. A tagged list item is found
  // too, so it counts as a match, but it cannot be replaced on its own — a
  // fragment holding a bare <li> is refused by the edit path — so it is one
  // to tick in OneNote.
  let outside = '';
  let at = 0;
  for (const table of tables) {
    outside += body.slice(at, table.start);
    at = table.end;
  }
  outside += body.slice(at);
  for (const element of outside.matchAll(/<(p|li)\b[^>]*>[\s\S]*?<\/\1>/gi)) {
    const markup = element[0];
    if (!isTagged(markup.match(/^<[^>]+>/)?.[0] ?? '')) continue;
    const lines = taggedLines(markup);
    const hit = lines.find((line) => line.text === text);
    if (hit === undefined) continue;
    found.push({
      kind: 'line',
      done: hit.done,
      plan: () =>
        element[1].toLowerCase() === 'p' ? planLine(markup, done) : refuse('formatting', 'Listenpunkt'),
    });
  }
  return found;
};

/** The word a Status cell opens with — "ERLEDIGT" in "ERLEDIGT — am 28.08. gesendet" — or null. */
export const statusWord = (cell: string): string | null =>
  cell.match(/^[\p{L}\p{N}][\p{L}\p{N}-]*/u)?.[0] ?? null;

const planRow = (
  rows: string[],
  header: string[],
  taskAt: number,
  statusAt: number,
  tableId: string,
  text: string,
  cells: string[],
  done: boolean,
): TickPlan | TickRefusal => {
  if (statusAt < 0) return { kind: 'row', element_id: tableId, row: text, set: {}, status_before: null };

  // The page's own word for done (or, reopening, for open): the opening word
  // of the Status cell on rows already in that state. One word is used; none
  // means ERLEDIGT (OFFEN); several are refused, since the view does not
  // choose between the musician's words. The opening word, not the whole
  // cell, which may carry a clause.
  const words = new Set<string>();
  for (const row of rows.slice(1)) {
    const rowCells = childElements(row, 'td|th');
    const task = rowCells[taskAt] ?? '';
    if (!isTagged(task) || isDone(task) !== done) continue;
    const word = statusWord(cellText(rowCells[statusAt] ?? ''));
    if (word !== null) words.add(word);
  }
  if (words.size > 1) return refuse('status_words', [...words].map((w) => `„${w}“`).join(', '));
  const word = words.size === 1 ? [...words][0] : done ? DEFAULT_DONE_WORD : DEFAULT_OPEN_WORD;
  const before = cellText(cells[statusAt] ?? '');
  return {
    kind: 'row',
    element_id: tableId,
    row: text,
    set: { [header[statusAt]]: word },
    status_before: before === '' ? null : before,
  };
};

/**
 * The paragraph ticked (or unticked): its to-do value changed, ids removed,
 * nothing else touched. Refused rather than flattened when the edit path would
 * not send it.
 */
const planLine = (markup: string, done: boolean): TickPlan | TickRefusal => {
  const open = markup.match(/^<p\b[^>]*>/i)?.[0] ?? '';
  const elementId = open.match(/\bid="([^"]+)"/i)?.[1];
  if (elementId === undefined) return refuse('formatting', 'ohne Kennung');
  const tag = open.match(TAG)?.[1] ?? '';
  if (tag !== (done ? 'to-do' : 'to-do:completed')) return refuse('formatting', `Markierung „${tag}“`);

  const ticked = markup
    .replace(/^<p\b[^>]*>/i, (o) => o.replace(TAG, `data-tag="${done ? 'to-do:completed' : 'to-do'}"`))
    .replace(/\s(?:id|data-id)="[^"]*"/gi, '');
  try {
    validateFragment(ticked);
  } catch {
    return refuse('formatting');
  }
  return { kind: 'line', element_id: elementId, html: ticked, expect: oneLine(asText(markup)) };
};

/**
 * How to tick the task named `text` on this page — or with `done` false, to
 * reopen it (0028) — or why it cannot be done from here. Pure.
 */
export const planTick = (html: string, text: string, done = true): TickPlan | TickRefusal => {
  const wanted = oneLine(text);
  const found = candidates(html, wanted, done);
  if (found.length === 0) return refuse('not_found');
  if (found.length > 1) return refuse('several');
  if (found[0].done === done) return refuse(done ? 'done' : 'open');
  return found[0].plan();
};

/** A dispatcher bound to one user, as `dispatchWith` returns it. */
export type Call = <T>(op: 'read_note' | 'edit_onenote_page' | 'undo_write', params: Record<string, unknown>) => Promise<T>;

export type TickOutcome =
  | {
      ticked: true;
      /**
       * The write's id. Null when the response was lost but the page shows the
       * task done; the id is then in the write log's pending line.
       */
      write_id: string | null;
      /** The page's tasks read after the write, for the snapshot. Null if that read failed. */
      tasks: PageTasks | null;
      /** What the Status cell said before the tick, when it was overwritten. */
      status_before: string | null;
      /** True when the read after the write shows the task done. */
      verified: boolean;
      /** True when the write reported a failure and the page shows the task done anyway. */
      response_lost: boolean;
    }
  | {
      ticked: false;
      reason: TickRefusalReason | 'failed';
      message: string;
      /** The page's tasks as just read, for the snapshot, when the refusal came from a fresh read. */
      tasks: PageTasks | null;
    };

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

/** One task's result in a group of ticks on one page. */
export type TickResult =
  | {
      text: string;
      ticked: true;
      /** Null when the response was lost but the page shows the task done; the id is then in the log's pending line. */
      write_id: string | null;
      status_before: string | null;
      verified: boolean;
      response_lost: boolean;
    }
  | { text: string; ticked: false; reason: TickRefusalReason | 'failed'; message: string };

/**
 * Tick several tasks on one page: one read, a write per task, one read at the
 * end (0027). Each task is planned against the read, so one that changed or is
 * already done is refused alone and the rest still go through. A write that
 * fails is never sent again as it was: the page is read, a task that now reads
 * done counts as ticked, and only after an earlier write in this group, whose
 * write may have renewed the ids the plan used, is it planned and written once
 * more from that read.
 */
export const tickTasks = async (
  call: Call,
  pageId: string,
  texts: string[],
  /** False reopens the tasks instead (0028). */
  done = true,
): Promise<{ results: TickResult[]; tasks: PageTasks | null }> => {
  let html: string;
  try {
    html = await readPage(call, pageId);
  } catch (err) {
    const message = messageOf(err);
    return { results: texts.map((text) => ({ text, ticked: false, reason: 'failed', message })), tasks: null };
  }
  // Whether `html` is still the page as it is, so the closing read can be spared.
  let fresh = true;
  let wrote = false;
  const results: TickResult[] = [];

  const write = async (plan: TickPlan): Promise<string | undefined> => {
    const result = await call<{ write_ids?: string[] }>(
      'edit_onenote_page',
      plan.kind === 'row'
        ? {
            page_id: pageId,
            action: 'update_row',
            element_id: plan.element_id,
            row: plan.row,
            done,
            ...(Object.keys(plan.set).length > 0 ? { set: plan.set } : {}),
          }
        : { page_id: pageId, action: 'replace', element_id: plan.element_id, html: plan.html, expect: plan.expect },
    );
    return result.write_ids?.[0];
  };

  for (const text of texts) {
    let plan = planTick(html, text, done);
    if ('refused' in plan) {
      results.push({ text, ticked: false, reason: plan.refused, message: plan.message });
      continue;
    }
    const statusBefore = plan.kind === 'row' ? plan.status_before : null;
    let writeId: string | undefined;
    let failure: string | null = null;
    try {
      writeId = await write(plan);
    } catch (err) {
      failure = messageOf(err);
      // A failed write may still have landed, so a read decides.
      try {
        html = await readPage(call, pageId);
        fresh = true;
      } catch {
        results.push({ text, ticked: false, reason: 'failed', message: failure });
        continue;
      }
      if (readsAs(pageTasks(html), text, done)) {
        results.push({ text, ticked: true, write_id: null, status_before: statusBefore, verified: true, response_lost: true });
        continue;
      }
      if (wrote) {
        plan = planTick(html, text, done);
        if ('refused' in plan) {
          results.push({ text, ticked: false, reason: plan.refused, message: plan.message });
          continue;
        }
        try {
          writeId = await write(plan);
          failure = null;
        } catch (again) {
          failure = messageOf(again);
        }
      }
    }
    if (failure !== null) {
      results.push({ text, ticked: false, reason: 'failed', message: failure });
      continue;
    }
    fresh = false;
    wrote = true;
    if (writeId === undefined) {
      results.push({ text, ticked: false, reason: 'failed', message: 'Die Änderung nannte keine Kennung.' });
      continue;
    }
    results.push({ text, ticked: true, write_id: writeId, status_before: statusBefore, verified: false, response_lost: false });
  }

  const tasks = fresh ? pageTasks(html) : await reread(call, pageId);
  return {
    results: results.map((r) => (r.ticked && !r.response_lost ? { ...r, verified: readsAs(tasks, r.text, done) } : r)),
    tasks,
  };
};

/** Tick one task (or with `done` false, reopen it): a group of one. */
export const tickTask = async (call: Call, pageId: string, text: string, done = true): Promise<TickOutcome> => {
  const { results, tasks } = await tickTasks(call, pageId, [text], done);
  const [result] = results;
  if (result.ticked) {
    return {
      ticked: true,
      write_id: result.write_id,
      tasks,
      status_before: result.status_before,
      verified: result.verified,
      response_lost: result.response_lost,
    };
  }
  return { ticked: false, reason: result.reason, message: result.message, tasks };
};

/** Whether a read of the page shows the task with this text done (or, with `done` false, open). */
const readsAs = (tasks: PageTasks | null, text: string, done: boolean): boolean => {
  const wanted = oneLine(text);
  return tasks !== null && tasks.tasks.some((task) => task.text === wanted && task.done === done);
};

/** A log entry, as `ReadWriteLog` returns it. Only the fields the check reads. */
export type LoggedTick = {
  operation: string;
  /** When it was recorded, as the log gives it. */
  at?: string;
  status?: string;
  target: string;
  pre_image?: string | null;
  wrote?: string | null;
  write_id?: string;
};

/**
 * Whether a logged write is a tick this view could have made — with `done`
 * false, a reopening (0028) — so the undo button cannot undo anything else in
 * the log.
 */
export const isTick = (entry: LoggedTick, done = true): boolean => {
  if (entry.operation === 'update_table_row' && typeof entry.wrote === 'string') {
    try {
      const wrote = JSON.parse(entry.wrote) as {
        header?: string[];
        before?: { cells?: string[]; done?: boolean };
        after?: { cells?: string[]; done?: boolean };
      };
      const header = wrote.header ?? [];
      const before = wrote.before?.cells ?? [];
      const after = wrote.after?.cells ?? [];
      if (wrote.before?.done !== !done || wrote.after?.done !== done || before.length !== after.length) return false;
      return before.every((cell, at) => cell === after[at] || STATUS_COLUMN.test(header[at] ?? ''));
    } catch {
      return false;
    }
  }
  if (entry.operation === 'replace_onenote_element' && typeof entry.pre_image === 'string' && typeof entry.wrote === 'string') {
    const was = entry.pre_image.match(/^<p\b[^>]*>/i)?.[0] ?? '';
    const now = entry.wrote.match(/^<p\b[^>]*>/i)?.[0] ?? '';
    return (
      was.match(TAG)?.[1] === (done ? 'to-do' : 'to-do:completed') &&
      now.match(TAG)?.[1] === (done ? 'to-do:completed' : 'to-do') &&
      oneLine(asText(entry.pre_image)) === oneLine(asText(entry.wrote))
    );
  }
  return false;
};

export type UndoOutcome =
  | { undone: true; tasks: PageTasks | null }
  | { undone: false; message: string; tasks: PageTasks | null };

/** Undo a tick by its write id, then read the page again for the snapshot. */
export const undoTick = async (call: Call, pageId: string, writeId: string): Promise<UndoOutcome> => {
  try {
    await call('undo_write', { write_id: writeId });
  } catch (err) {
    return { undone: false, message: messageOf(err), tasks: await reread(call, pageId) };
  }
  return { undone: true, tasks: await reread(call, pageId) };
};

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Whether a logged write is a tick of the task with this text: finds the write
 * id of a tick whose response was lost.
 */
export const isTickOf = (entry: LoggedTick, text: string, done = true): boolean => {
  if (!isTick(entry, done) || typeof entry.wrote !== 'string') return false;
  const wanted = oneLine(text);
  if (entry.operation === 'update_table_row') {
    try {
      const cells = (JSON.parse(entry.wrote) as { before?: { cells?: string[] } }).before?.cells ?? [];
      // The logged cells are whole cells; a task with a note on a second line
      // in its cell reads as the task text followed by that note.
      return cells.some((cell) => oneLine(cell) === wanted || oneLine(cell).startsWith(`${wanted} `));
    } catch {
      return false;
    }
  }
  return oneLine(asText(entry.wrote)) === wanted;
};

const TEMPORARY =
  /\b(429|502|503|504)\b|too many|simultaneous|throttl|try again later|temporar|timed? ?out|timeout|unavailable/i;

/** How the view names an action in a refusal: after a page change, after any failure, and when trying again is the fix. */
export type ViewWords = { again: string; failed: string; retry: string };

/** The words for reopening a done task (0028). */
export const REOPEN_WORDS: ViewWords = {
  again: 'Nach dem Neuladen noch einmal öffnen.',
  failed: 'Wieder öffnen hat nicht geklappt',
  retry: 'Wieder öffnen fehlgeschlagen – bitte erneut versuchen.',
};

const TICK_WORDS: ViewWords = {
  again: 'Nach dem Neuladen noch einmal abhaken.',
  failed: 'Abhaken hat nicht geklappt',
  retry: 'Abhaken fehlgeschlagen – bitte erneut versuchen.',
};

/** The words for "Rückgängig", a tick's or a field change's. */
export const BACK_WORDS: ViewWords = {
  again: 'Nach dem Neuladen noch einmal rückgängig machen.',
  failed: 'Rückgängig hat nicht geklappt',
  retry: 'Rückgängig fehlgeschlagen – bitte erneut versuchen.',
};

/**
 * Graph's own refusal, said in the task view's words where it is one of the
 * known ones. German, because the view is the musician's. `words` names the
 * action: a tick by default, a field change (0026) with its own.
 */
export const saidInView = (
  message: string,
  words: ViewWords = TICK_WORDS,
): string => {
  // A refusal a second tap fixes: throttled, too many requests at once on one
  // page, busy, timed out. One short line rather than Graph's own words.
  if (TEMPORARY.test(message)) return words.retry;
  if (/\b(401|403)\b|forbidden|unauthori[sz]ed|access ?denied/i.test(message)) {
    return (
      'OneNote hat die Änderung abgelehnt. Geht es bei keiner Seite, Microsoft auf der ' +
      'Kontoseite neu verbinden; sonst lässt sich diese Seite nur in OneNote ändern.'
    );
  }
  if (/\b412\b|no longer reads|has moved|changed since/i.test(message)) {
    return `Die Seite hat sich gerade geändert. ${words.again}`;
  }
  return `${words.failed}: ${message}`;
};
