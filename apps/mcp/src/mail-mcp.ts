/**
 * The three mail reads over Google's MCP servers (0022), answering in the shape
 * `mail.ts` does. What Google's tools do differently is handled here: they
 * search conversations rather than messages, and never show a draft.
 */

import { FANOUT_LIMIT, mapWithConcurrency } from './api.js';
import { GraphError } from './client.js';
import { callGoogleRead } from './google-mcp.js';
import {
  GMAIL_ID,
  MAX_LISTED,
  searchQuery,
  strippedBody,
  threadPart,
  type ThreadMessage,
} from './mail.js';
import { htmlToText } from './notes.js';

export type McpMessage = {
  id: string;
  threadId?: string;
  subject?: string;
  sender?: string;
  toRecipients?: string[];
  ccRecipients?: string[];
  date?: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  plaintextBody?: string;
  htmlBody?: string;
  addressDisplayNames?: { displayName?: string; emailAddress?: string }[];
  /** `id` is Gmail's own handle, used to fetch the file and never published. */
  attachments?: { id?: string; filename?: string; mimeType?: string; partId?: string }[];
};
type McpThread = { id: string; messageCount?: number; messages?: McpMessage[] };

/** Addresses as a mail header writes them; Google sends the names separately. */
const people = (msg: McpMessage, addresses: (string | undefined)[] | undefined): string | null => {
  const written = (addresses ?? [])
    .filter((address): address is string => Boolean(address))
    .map((address) => {
      const name = msg.addressDisplayNames?.find(
        (n) => n.emailAddress?.toLowerCase() === address.toLowerCase(),
      )?.displayName;
      if (!name || name.toLowerCase() === address.toLowerCase()) return address;
      return `${/[",;<>@]/.test(name) ? JSON.stringify(name) : name} <${address}>`;
    });
  return written.length > 0 ? written.join(', ') : null;
};

/** In UTC, and saying so: Google no longer gives the sender's own time zone. */
const dateOf = (msg: McpMessage): string | null => {
  const at = Date.parse(msg.date ?? '');
  return Number.isNaN(at) ? (msg.date ?? null) : new Date(at).toUTCString();
};

const sentAt = (msg: McpMessage): number => Number(msg.internalDate ?? Date.parse(msg.date ?? ''));

/**
 * `1.2` for Google's `0.1`: the same position in the message, counted from one,
 * so an attachment id means the same on either route.
 */
export const attachmentsOf = (msg: McpMessage): ThreadMessage['attachments'] =>
  (msg.attachments ?? []).map((a) => ({
    id: a.partId ? a.partId.split('.').map((n) => Number(n) + 1).join('.') : '0',
    filename: a.filename || '(unnamed)',
    mime_type: a.mimeType ?? 'application/octet-stream',
    // Not told without fetching the file.
    size: null,
  }));

const fullText = (msg: McpMessage): string =>
  msg.plaintextBody ? msg.plaintextBody.trim() : htmlToText(msg.htmlBody ?? '');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The dates a search is bounded by, as instants that are surely outside it, or
 * nothing where that is not certain. Google returns a whole conversation when
 * one message matches, so without this a search for one day lists months of
 * replies, and splitting a search by day never makes it smaller. It must never
 * drop a match: hence the slack for time zones, and no bound at all for a
 * search that is not a plain list of terms.
 */
export const searchWindow = (query: string, now = Date.now()): { from: number; to: number } => {
  const window = { from: -Infinity, to: Infinity };
  // What is quoted or grouped is taken out first: a date in a group is one
  // alternative among several, not a bound.
  let plain = query.replace(/"[^"]*"/g, ' ');
  for (let before = ''; before !== plain; ) {
    before = plain;
    plain = plain.replace(/-?\w*:?(\{[^{}()]*\}|\([^{}()]*\))/g, ' ');
  }
  if (/["{}()|]|(^|\s)OR(\s|$)/.test(plain)) return window;

  for (const term of plain.split(/\s+/)) {
    const day = /^(after|newer|before|older):(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/i.exec(term);
    if (day) {
      const at = Date.UTC(Number(day[2]), Number(day[3]) - 1, Number(day[4]));
      // Midnight somewhere on Earth is within 14 hours of midnight UTC.
      if (/^(after|newer)$/i.test(day[1])) window.from = Math.max(window.from, at - 14 * HOUR);
      else window.to = Math.min(window.to, at + 14 * HOUR);
    }
    const ago = /^newer_than:(\d{1,4})([dmy])$/i.exec(term);
    if (ago) {
      const days = { d: 1, m: 31, y: 366 }[ago[2].toLowerCase() as 'd' | 'm' | 'y'];
      window.from = Math.max(window.from, now - (Number(ago[1]) * days + 2) * DAY);
    }
  }
  return window;
};

type Listed = { msg: McpMessage; threadId: string; shared: boolean };

/** Pages of conversations read before a search is called too broad to finish. */
const MAX_PAGES = 4;

export const listEmailsMcp = async (token: string, rawQuery: unknown) => {
  const query = searchQuery(rawQuery);
  // Google's tools leave drafts out, so this would read as "there are none".
  if (/(^|[\s({])(in|is|label):drafts?(?![\w-])/i.test(query)) {
    throw new GraphError(
      'Google does not show drafts to artist-mcp, so they could not be searched. ' +
        'Nothing was read; do not report it as no drafts.',
      false,
    );
  }
  const binned = /\b(in|is|label):"?(trash|spam|anywhere)(?![\w-])/i.test(query);
  const { from, to } = searchWindow(query);

  const found: Listed[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page === 0 || (pageToken && found.length < MAX_LISTED); page += 1) {
    if (page >= MAX_PAGES) {
      throw new GraphError(
        'That search matches more conversations than could be read in one go. Nothing is ' +
          'listed, because the list would have gaps; narrow it, for example by date.',
        false,
      );
    }
    const result = await callGoogleRead<{ threads?: McpThread[]; nextPageToken?: string }>(
      'gmail',
      'search_threads',
      {
        pageSize: MAX_LISTED,
        ...(query ? { query } : {}),
        ...(pageToken ? { pageToken } : {}),
        ...(binned ? { includeTrash: true } : {}),
      },
      token,
    );
    const threads = (result.threads ?? []).filter((t) => GMAIL_ID.test(t.id) && !seen.has(t.id));
    for (const thread of threads) seen.add(thread.id);
    // A search shows at most the last five messages of a conversation, matching
    // or not, so a longer one is read for the rest.
    const whole = await mapWithConcurrency(threads, FANOUT_LIMIT, async (thread) =>
      thread.messageCount !== undefined && thread.messageCount <= (thread.messages?.length ?? 0)
        ? (thread.messages ?? [])
        : ((
            await callGoogleRead<McpThread>(
              'gmail',
              'get_thread',
              { threadId: thread.id, messageFormat: 'MINIMAL' },
              token,
            )
          ).messages ?? []),
    );
    whole.forEach((messages, i) => {
      for (const msg of messages) {
        const at = sentAt(msg);
        if (at < from || at > to) continue;
        if (!binned && msg.labelIds?.some((l) => l === 'TRASH' || l === 'SPAM')) continue;
        found.push({ msg, threadId: threads[i].id, shared: messages.length > 1 });
      }
    });
    pageToken = result.nextPageToken || undefined;
  }

  const listed = found.sort((a, b) => sentAt(b.msg) - sentAt(a.msg)).slice(0, MAX_LISTED);
  return {
    emails: listed.map(({ msg, threadId }) => ({
      id: msg.id,
      thread_id: msg.threadId ?? threadId,
      subject: msg.subject || '(no subject)',
      from: people(msg, [msg.sender]),
      to: people(msg, msg.toRecipients),
      date: dateOf(msg),
      snippet: msg.snippet ?? null,
    })),
    // Google does not say which message of a conversation matched.
    whole_conversations: Boolean(query) && listed.some((l) => l.shared),
  };
};

export const readEmailMcp = async (token: string, emailId: unknown) => {
  if (typeof emailId !== 'string' || !GMAIL_ID.test(emailId)) {
    throw new GraphError('email_id is missing or malformed.', false);
  }
  const msg = await callGoogleRead<McpMessage>(
    'gmail',
    'get_message',
    { messageId: emailId, messageFormat: 'FULL_CONTENT' },
    token,
  );
  return {
    id: msg.id,
    thread_id: msg.threadId ?? null,
    subject: msg.subject || '(no subject)',
    from: people(msg, [msg.sender]),
    to: people(msg, msg.toRecipients),
    cc: people(msg, msg.ccRecipients),
    date: dateOf(msg),
    text: fullText(msg) || (msg.snippet ?? ''),
    attachments: attachmentsOf(msg),
  };
};

export const readThreadMcp = async (token: string, threadId: unknown, fromMessage: unknown) => {
  if (typeof threadId !== 'string' || !GMAIL_ID.test(threadId)) {
    throw new GraphError('thread_id is missing or malformed.', false);
  }
  const thread = await callGoogleRead<McpThread>(
    'gmail',
    'get_thread',
    // HTML too: without a plain part, the quote boundary is only in the HTML.
    { threadId, messageFormat: 'FULL_CONTENT' },
    token,
  );
  const all = (thread.messages ?? []).slice().sort((a, b) => sentAt(a) - sentAt(b));
  const read = all.map((msg, i): ThreadMessage => {
    const body =
      i > 0
        ? strippedBody(msg.plaintextBody ?? '', msg.htmlBody ?? '')
        : { text: fullText(msg), removedLines: 0 };
    return {
      id: msg.id,
      from: people(msg, [msg.sender]),
      to: people(msg, msg.toRecipients),
      cc: people(msg, msg.ccRecipients),
      date: dateOf(msg),
      draft: (msg.labelIds ?? []).includes('DRAFT'),
      trashed: (msg.labelIds ?? []).includes('TRASH'),
      text: body.text || (i === 0 ? (msg.snippet ?? '') : ''),
      quoted_lines_removed: body.removedLines,
      attachments: attachmentsOf(msg),
    };
  });
  return {
    id: thread.id ?? threadId,
    subject: all[0]?.subject || '(no subject)',
    ...threadPart(read, fromMessage),
  };
};
