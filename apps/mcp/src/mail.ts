/**
 * Gmail: supporting evidence. A message corroborates or fills a gap in a
 * OneNote page; it is never the thing being worked on.
 */

import { GraphError } from './client.js';
import { htmlToText } from './notes.js';

/** Gmail ids are opaque hex-ish strings; anything else never reaches a URL. */
export const GMAIL_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type AttachmentEntry = {
  /** Position in the MIME tree: stable, and what callers quote back. */
  id: string;
  /** Gmail's own handle. Valid only for the fetch that produced it. */
  gmail_id: string;
  filename: string;
  mime_type: string;
  size: number | null;
};

/**
 * The longest search sent to Gmail. A longer query is refused with how to split
 * it, never cut: a cut can drop the terms that bound an OR group.
 */
export const MAX_QUERY_CHARS = 2_000;

export const searchQuery = (rawQuery: unknown): string => {
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (query.length > MAX_QUERY_CHARS) {
    throw new GraphError(
      `That search is ${query.length} characters; at most ${MAX_QUERY_CHARS} are sent, and ` +
        'nothing was searched. A search is never cut, because a cut drops the terms at ' +
        'the end — often the date or a closing brace — and silently matches less. Split ' +
        'it into several searches, for example one per project, and use them together.',
      false,
    );
  }
  return query;
};

/**
 * How many messages one search lists. The digest reads this number as "cut,
 * split the search", and anything below it as complete.
 */
export const MAX_LISTED = 25;

/**
 * Where a reply stops being new and starts quoting. English and German. An
 * attribution line must end in a colon, and up to three wrapped lines are tried
 * joined. German Gmail puts the name first ("Name Surname <…> schrieb am Di.,
 * 27. Okt. 2026, 22:19:"). Outlook writes a `From:`/`Sent:`
 * (`Von:`/`Gesendet:`) header block instead, often under a rule of underscores.
 */
// A digit is required, since every attribution carries a date: "Am Montag
// schrieb mir Anna Folgendes:" is prose. The name-first German form also needs
// an address.
const ATTRIBUTION =
  /^(?=.*\d)(On\s.+\swrote|Am\s.+\sschrieb\s.+|(?=.*@).+\sschrieb am\s.+|Le\s.+\sa écrit)\s*:\s*$/i;
const ORIGINAL_MARKER = /^-{2,}\s*(Original Message|Ursprüngliche Nachricht)\s*-{2,}\s*$/i;
const OUTLOOK_FROM = /^\*?(From|Von)\s*:\*?\s+\S/i;
const OUTLOOK_NEXT = /^\*?(Sent|Gesendet|Date|Datum)\s*:\*?\s+\S/i;
/**
 * A forward is kept, header and body, since what it carries is usually new;
 * what the forwarded message in turn quotes is not.
 */
const FORWARD_MARKER = /(Forwarded message|Weitergeleitete Nachricht|Begin forwarded message|Anfang der weitergeleiteten)/i;
/** The header a forward opens with; it looks exactly like Outlook's reply block. */
const FORWARD_HEADER = /^\*?(From|Von|Date|Datum|Sent|Gesendet|Subject|Betreff|To|An|Cc|Reply-To)\s*:/i;
/** RFC 3676's signature delimiter: dash, dash, space, alone on its line. */
const SIGNATURE = /^-- ?$/;

export type StrippedBody = { text: string; removedLines: number };

/**
 * Cut a message down to what its sender wrote. Conservative: a line goes only
 * when it is unmistakably quoted, since cutting new text hides the revision the
 * tool exists to show.
 */
export const stripQuoted = (text: string): StrippedBody => {
  const lines = text.split(/\r?\n/);
  let cut = lines.length;

  const isAttribution = (i: number): boolean => {
    // Only a line that could open one: otherwise the join would let the
    // sentence above a name-first German attribution be cut along with it.
    if (!/^(On|Am|Le)\s|[<@]/i.test(lines[i].trim())) return false;
    let joined = '';
    for (let j = i; j < Math.min(i + 3, lines.length); j += 1) {
      if (lines[j].trim() === '') return false;
      joined = joined ? `${joined} ${lines[j].trim()}` : lines[j].trim();
      if (ATTRIBUTION.test(joined)) return true;
      // A colon ends an attribution; a line ending in one that did not match
      // is not the start of a wrapped one.
      if (joined.endsWith(':')) return false;
    }
    return false;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (FORWARD_MARKER.test(line)) {
      // Keep the forward's header and move past it, so its From/Date block is
      // not taken for an Outlook reply boundary.
      while (i + 1 < lines.length && FORWARD_HEADER.test(lines[i + 1].trim())) i += 1;
      continue;
    }
    if (ORIGINAL_MARKER.test(line) || isAttribution(i)) {
      cut = i;
      break;
    }
    if (OUTLOOK_FROM.test(line) && i + 1 < lines.length && OUTLOOK_NEXT.test(lines[i + 1].trim())) {
      // Take the rule of underscores Outlook draws above the block with it.
      cut = i > 0 && /^_{8,}\s*$/.test(lines[i - 1].trim()) ? i - 1 : i;
      break;
    }
    if (SIGNATURE.test(lines[i])) {
      cut = i;
      break;
    }
  }

  const kept = lines.slice(0, cut).filter((l) => !/^\s*>/.test(l));
  return {
    text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    removedLines: lines.length - kept.length,
  };
};

/**
 * The quote containers mail clients wrap history in. HTML-to-text loses the
 * `>`, so the boundary is marked before conversion and cut after.
 */
const HTML_QUOTE_START =
  /<(div[^>]*class="[^"]*\bgmail_quote\b|div[^>]*id="(divRplyFwdMsg|appendonsend)"|blockquote)[^>]*>/i;
const CUT = '\u0000ARTIST_QUOTE_CUT\u0000';

const quoteFreeHtml = (html: string): string => {
  const at = html.search(HTML_QUOTE_START);
  if (at < 0) return htmlToText(html);
  const marked = htmlToText(`${html.slice(0, at)}${CUT}${html.slice(at)}`);
  const [before, after = ''] = marked.split(CUT);
  // A forward sits in the same container a reply quote does; keep it.
  return FORWARD_MARKER.test(after.slice(0, 300)) ? marked.replace(CUT, '') : before;
};

/** A body with its quoted history cut: the plain text, or the HTML where that is all there is. */
export const strippedBody = (plain: string, html: string): StrippedBody => {
  if (plain) return stripQuoted(plain);
  if (!html) return { text: '', removedLines: 0 };
  const full = htmlToText(html);
  const stripped = stripQuoted(quoteFreeHtml(html));
  return {
    text: stripped.text,
    removedLines: Math.max(0, full.split('\n').length - stripped.text.split('\n').length),
  };
};

export type ThreadMessage = {
  id: string;
  from: string | null;
  to: string | null;
  cc: string | null;
  date: string | null;
  draft: boolean;
  trashed: boolean;
  text: string;
  /** Lines of quoted history and signature cut from this message's text. */
  quoted_lines_removed: number;
  attachments: Omit<AttachmentEntry, 'gmail_id'>[];
};

/**
 * What one read of a thread may return: a long negotiation whole, a list thread
 * in parts.
 */
export const THREAD_BUDGET_CHARS = 24_000;

/** The part of a conversation one read returns, starting at `fromMessage`. */
export const threadPart = (all: ThreadMessage[], fromMessage: unknown) => {
  const start =
    typeof fromMessage === 'number' && Number.isInteger(fromMessage) && fromMessage > 1
      ? fromMessage
      : 1;
  const messages: (ThreadMessage & { position: number })[] = [];
  let spent = 0;
  let next: number | null = null;
  for (let i = start - 1; i < all.length; i += 1) {
    const entry = { position: i + 1, ...all[i] };
    const cost = entry.text.length + 300;
    // Always return at least one message, however long, so paging advances.
    if (messages.length > 0 && spent + cost > THREAD_BUDGET_CHARS) {
      next = i + 1;
      break;
    }
    messages.push(entry);
    spent += cost;
  }

  return { total: all.length, messages, next_message: next };
};
