/**
 * Where an operation is carried out. The operation decides the provider: a
 * Gmail call never spends a Microsoft token, and a missing connection is
 * reported as itself.
 */

import { GraphError } from './client.js';
import { isGranted, type WriteCapability } from './grants.js';
import { readWriteLog, recordWrite, type RecordWrite } from './audit.js';
import { loadPageImage, mapAttachment, readAttachment } from './attachments.js';
import { oneNoteLoader } from './page-attachments.js';
import { listCalendarsMcp, listEventsMcp, readEventMcp } from './calendar-mcp.js';
import { createEventMcp, deleteEventMcp, editEventMcp, rescheduleEventMcp } from './calendar-write-mcp.js';
import { gmailLoaderMcp } from './gmail-attachment.js';
import { listEmailsMcp, readEmailMcp, readThreadMcp } from './mail-mcp.js';
import { listNotebooks, listNotes, mapNotes, readNote, type OneNoteSection } from './notes.js';
import { mapTasks } from './tasks.js';
import { applyEdit } from './onenote-patch.js';
import { undoWrite, type ReadWriteLog } from './onenote-undo.js';
import { createPage, createSection } from './onenote-write.js';
import { type ProviderName, loadTokens } from './tokens.js';
import { bindPaceKey } from './pace.js';
import { randomUUID } from 'node:crypto';

/** A write names every capability it needs, at least one; a read names none. */
type OperationRow =
  | { provider: ProviderName; effect: 'read' }
  | {
      provider: ProviderName;
      effect: 'write';
      requires: readonly [WriteCapability, ...WriteCapability[]];
    };

/**
 * Every operation, with its provider, effect and, for a write, the capabilities
 * it requires; `Operation` is derived from it. Google has no insert-only
 * Calendar scope, so this table and the grant check are what separate writes
 * (see 0001). `test/operation-boundary` fails on any edit, deliberately.
 */
export const OPERATIONS = {
  list_notebooks: { provider: 'microsoft', effect: 'read' },
  list_notes: { provider: 'microsoft', effect: 'read' },
  map_notes: { provider: 'microsoft', effect: 'read' },
  read_note: { provider: 'microsoft', effect: 'read' },
  list_emails: { provider: 'google', effect: 'read' },
  read_email: { provider: 'google', effect: 'read' },
  read_thread: { provider: 'google', effect: 'read' },
  read_gmail_attachment: { provider: 'google', effect: 'read' },
  map_gmail_attachment: { provider: 'google', effect: 'read' },
  // Not a tool: create_onenote_page fetches each image through it, so the Gmail
  // fetch spends a Google token.
  load_gmail_image: { provider: 'google', effect: 'read' },
  // Separate rows, not a source parameter: the token is resolved from this
  // table, so one operation cannot span two providers.
  read_page_attachment: { provider: 'microsoft', effect: 'read' },
  map_page_attachment: { provider: 'microsoft', effect: 'read' },
  list_events: { provider: 'google', effect: 'read' },
  read_event: { provider: 'google', effect: 'read' },
  list_calendars: { provider: 'google', effect: 'read' },
  create_calendar_event: { provider: 'google', effect: 'write', requires: ['calendar-create'] },
  delete_calendar_event: { provider: 'google', effect: 'write', requires: ['calendar-delete'] },
  // Two writes, a create then a delete, so both calendar grants.
  reschedule_calendar_event: {
    provider: 'google',
    effect: 'write',
    requires: ['calendar-create', 'calendar-delete'],
  },
  // Any event, in place, behind a confirmation bound to its etag, with
  // both calendar grants. See 0013.
  edit_calendar_event: {
    provider: 'google',
    effect: 'write',
    requires: ['calendar-create', 'calendar-delete'],
  },
  // `Notes.Create` cannot express an edit or a delete, so this row's narrowness
  // is the provider's.
  create_onenote_page: { provider: 'microsoft', effect: 'write', requires: ['onenote-create'] },
  // Also `Notes.Create`: it can create a section, never rename or delete one.
  create_onenote_section: {
    provider: 'microsoft',
    effect: 'write',
    requires: ['onenote-create-section'],
  },
  // Can destroy: a replace proceeds only after what it overwrites is recorded.
  edit_onenote_page: { provider: 'microsoft', effect: 'write', requires: ['onenote-edit'] },
  // Reverses one write this tool made, only while it still reads as written.
  // Never deletes a page.
  undo_write: { provider: 'microsoft', effect: 'write', requires: ['onenote-edit'] },
} as const satisfies Record<string, OperationRow>;

export type Operation = keyof typeof OPERATIONS;

/** Kept as its own export: callers ask "which token" far more than "which effect". */
const PROVIDER_FOR: Record<Operation, ProviderName> = Object.fromEntries(
  Object.entries(OPERATIONS).map(([op, meta]) => [op, meta.provider]),
) as Record<Operation, ProviderName>;

/**
 * The operations a grant is required for; the guard test keeps it equal to the
 * rows marked `write`.
 */
export const WRITE_OPERATIONS: Operation[] = (
  Object.entries(OPERATIONS) as [Operation, { effect: string }][]
)
  .filter(([, meta]) => meta.effect === 'write')
  .map(([op]) => op);

/** What this machine can do, without a network call. */
export const connectedProviders = async (): Promise<ProviderName[]> => {
  const { providers } = await loadTokens();
  return (Object.keys(providers) as ProviderName[]).filter(
    (name) => providers[name] !== undefined,
  );
};

/**
 * Where a provider's access token comes from: `accessTokenFor` (oauth.ts) locally, the
 * authenticated user's when hosted.
 */
export type ResolveToken = (provider: ProviderName) => Promise<string>;

/**
 * Whose OneNote budget this dispatcher spends (see pace.ts): hosted passes the
 * user's id; omitted, the dispatcher gets a key of its own.
 */
export type DispatchOptions = {
  paceKey?: string;
  /** This user's own write log, for undo_write. */
  readLog?: ReadWriteLog;
  /**
   * How long this dispatcher's reads may run in all. Hosted dies at sixty
   * seconds, so a read past the budget is abandoned and reported by name. Reads
   * only: a write cut off mid-flight may still land.
   */
  budgetMs?: number;
  /**
   * Whether a mail attachment may be downloaded, the one call that stays on the
   * Gmail API (0022). True unless said otherwise.
   */
  gmailDownloads?: boolean;
};

/** What a caller hears when a hosted request's reads have used its budget. */
export const outOfTimeMessage = (op: string, seconds: number): string =>
  `${op} ran out of time: this request had already spent ${seconds} seconds, ` +
  'and the server stops at sixty. Nothing was changed. A narrower call — one ' +
  'section, or `since` — needs less time.';

/**
 * Raced against a deadline and abandoned, not cancelled; the `catch` keeps a
 * late rejection from surfacing.
 */
const withinBudget = <T>(work: Promise<T>, stopAt: number, op: string, startedAt: number): Promise<T> => {
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new GraphError(outOfTimeMessage(op, Math.round((Date.now() - startedAt) / 1000)), false)),
      Math.max(0, stopAt - Date.now()),
    );
  });
  return Promise.race([work, cut]).finally(() => clearTimeout(timer));
};

/**
 * Refuses a write this caller was not granted. Registration already keeps an
 * ungranted tool from existing; this holds for a caller that is not a tool.
 */
const assertGranted = (op: Operation, grants: readonly WriteCapability[]): void => {
  // The type does not bind a caller outside this package's build.
  if (!Object.hasOwn(OPERATIONS, op)) throw new GraphError(`Unknown operation ${String(op)}.`, false);
  const row: OperationRow = OPERATIONS[op];
  if (row.effect === 'read') return;
  const missing = row.requires.filter((capability) => !isGranted(grants, capability));
  if (missing.length > 0) {
    throw new GraphError(
      `${op} needs a write that was not granted: ${missing.join(', ')}. Nothing was changed.`,
      false,
    );
  }
};

/**
 * One user's dispatcher. `grants` is required, so a caller that only reads says
 * so with `[]`, and is checked before a token is resolved.
 */
export const dispatchWith =
  (
    resolve: ResolveToken,
    grants: readonly WriteCapability[],
    record: RecordWrite = recordWrite,
    { paceKey, budgetMs, readLog = readWriteLog, gmailDownloads = true }: DispatchOptions = {},
  ) => {
    const key = paceKey ?? `dispatcher:${randomUUID()}`;
    const startedAt = Date.now();
    const one = dispatchOne(resolve, record, key, readLog, gmailDownloads);
    return async <T>(op: Operation, params: Record<string, unknown> = {}): Promise<T> => {
      assertGranted(op, grants);
      if (budgetMs === undefined || OPERATIONS[op].effect !== 'read') return one<T>(op, params);
      return withinBudget(one<T>(op, params), startedAt + budgetMs, op, startedAt);
    };
  };

const dispatchOne =
  (
    resolve: ResolveToken,
    record: RecordWrite,
    key: string,
    readLog: ReadWriteLog,
    gmailDownloads: boolean,
  ) =>
    async <T>(op: Operation, params: Record<string, unknown> = {}): Promise<T> => {
      const token = await resolve(PROVIDER_FOR[op]);
      if (PROVIDER_FOR[op] === 'microsoft') bindPaceKey(token, key);
      const fromGmail = (emailId: unknown, attachmentId: unknown) =>
        gmailLoaderMcp(token, emailId, attachmentId, gmailDownloads);

      switch (op) {
        case 'list_notebooks':
          return (await listNotebooks(token, {
            notebook: typeof params.notebook === 'string' ? params.notebook : undefined,
          })) as T;
        case 'list_notes':
          return (await listNotes(token, {
            section: typeof params.section === 'string' ? params.section : undefined,
            notebook: typeof params.notebook === 'string' ? params.notebook : undefined,
            since: typeof params.since === 'string' ? params.since : undefined,
            // Handed on from list_notebooks by the tool handler, never by a
            // model.
            sections: Array.isArray(params.sections)
              ? (params.sections as OneNoteSection[])
              : undefined,
          })) as T;
        case 'map_notes':
          // The caller chooses the pages; in tasks mode, the CL Aufgaben pages
          // only, each read in full.
          if (params.tasks === true) {
            return (await mapTasks(token, params.pages as Parameters<typeof mapTasks>[1], {
              ...(typeof params.deadline_ms === 'number' ? { deadlineMs: params.deadline_ms } : {}),
            })) as T;
          }
          return (await mapNotes(token, params.pages as Parameters<typeof mapNotes>[1], {
            // Set by the tool handler, never by a model.
            ...(typeof params.deadline_ms === 'number' ? { deadlineMs: params.deadline_ms } : {}),
          })) as T;
        case 'read_note':
          return (await readNote(token, params.note_id, params.from_part, {
            withEditIds: params.with_edit_ids === true,
            // Set by the hosted task view only.
            withHtml: params.include_html === true,
          })) as T;
        case 'list_emails':
          return (await listEmailsMcp(token, params.query)) as T;
        case 'read_email':
          return (await readEmailMcp(token, params.email_id)) as T;
        case 'read_thread':
          return (await readThreadMcp(
            token,
            params.thread_id,
            params.from_message,
          )) as T;
        case 'map_gmail_attachment':
          return (await mapAttachment(
            fromGmail(params.email_id, params.attachment_id),
            'read_gmail_attachment',
          )) as T;
        case 'read_gmail_attachment':
          return (await readAttachment(
            fromGmail(params.email_id, params.attachment_id),
            params.from_page,
            params.page_count,
          )) as T;
        case 'load_gmail_image':
          return (await loadPageImage(
            fromGmail(params.email_id, params.attachment_id),
            params,
          )) as T;
        case 'map_page_attachment':
          return (await mapAttachment(
            oneNoteLoader(token, params.note_id, params.attachment_id),
            'read_page_attachment',
          )) as T;
        case 'read_page_attachment':
          return (await readAttachment(
            oneNoteLoader(token, params.note_id, params.attachment_id),
            params.from_page,
            params.page_count,
          )) as T;
        case 'list_events':
          return (await listEventsMcp(
            token,
            params.calendar_id,
            params.query,
            params.time_min,
            params.time_max,
          )) as T;
        case 'read_event':
          return (await readEventMcp(
            token,
            params.event_id,
            params.calendar_id,
          )) as T;
        case 'create_calendar_event':
          return (await createEventMcp(token, params, record)) as T;
        case 'delete_calendar_event':
          return (await deleteEventMcp(token, params, record)) as T;
        case 'edit_calendar_event':
          return (await editEventMcp(token, params, record)) as T;
        case 'reschedule_calendar_event':
          return (await rescheduleEventMcp(token, params, record, readLog)) as T;
        case 'create_onenote_page':
          return (await createPage(token, params, record)) as T;
        case 'create_onenote_section':
          return (await createSection(token, params, record)) as T;
        case 'edit_onenote_page':
          return (await applyEdit(token, params, record)) as T;
        case 'undo_write':
          return (await undoWrite(token, params, record, readLog)) as T;
        case 'list_calendars':
          // The full set, always. `names_only` is set by a tool handler that
          // prints nothing else, and saves a request per calendar.
          return (await listCalendarsMcp(token, params.names_only === true)) as T;
        default:
          // Unreachable: assertGranted refuses a name that is not in the table.
          throw new GraphError(`Unknown operation ${String(op)}.`, false);
      }
    };
