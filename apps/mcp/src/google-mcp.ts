/**
 * Google's own MCP servers, which an AI-driven tool must use for Gmail and
 * Calendar from 1 February 2027 (0022). The transport only: which tool answers
 * which operation is decided in `mail.ts` and `calendar.ts`.
 *
 * Plain requests rather than the MCP SDK: these servers are stateless, and the
 * SDK here does not show the result that asks for an approval.
 */

import { ApprovalNeededError, GraphError, ScopeError, packageVersion } from './client.js';
import { withRetry, type ScopeNeed } from './api.js';

/**
 * `/mcp/v1`, never `/mcp/v1self`: that one leaves out of a search whatever needs
 * an approval and does not say so, and here such a read is refused by name.
 */
const SERVERS = {
  gmail: { url: 'https://gmailmcp.googleapis.com/mcp/v1', api: 'Gmail' },
  calendar: { url: 'https://calendarmcp.googleapis.com/mcp/v1', api: 'Google Calendar' },
} as const;

/**
 * Every tool this package may call, by hand. The servers also offer tools that
 * send and trash mail, which the read-only Gmail scope refuses, and tools that
 * change the calendar, which a token with a calendar write grant does not: there
 * only this list does. `test/google-mcp` fails on any edit, deliberately.
 */
export const GOOGLE_READ_TOOLS = {
  gmail: ['search_threads', 'get_thread', 'get_message'],
  calendar: ['list_calendars', 'list_events', 'get_event'],
} as const;

export type GoogleServer = keyof typeof GOOGLE_READ_TOOLS;
export type GoogleReadTool<S extends GoogleServer> = (typeof GOOGLE_READ_TOOLS)[S][number];

const PROTOCOL = '2026-07-28';

/** "This needs an approval, and the caller did not say it can show one." */
const NEEDS_APPROVAL = -32021;
const NEEDS_APPROVAL_IN_BODY = new RegExp(`"code"\\s*:\\s*${NEEDS_APPROVAL}\\b`);

type ToolResult = {
  resultType?: string;
  isError?: boolean;
  requestState?: unknown;
  inputRequests?: { approval_choice?: { params?: ApprovalForm } };
  structuredContent?: unknown;
  content?: { type?: string; text?: string }[];
};
type ApprovalForm = {
  message?: string;
  requestedSchema?: {
    properties?: { approval_choice?: { title?: string; enum?: string[]; enumNames?: string[] } };
  };
};
type RpcReply = { result?: ToolResult; error?: { code?: number; message?: string } };

/** JSON, or the same JSON carried on server-sent `data:` lines. */
const parseReply = (text: string): RpcReply | undefined => {
  const data = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5))
    .join('');
  for (const candidate of [text, data]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'object' && parsed !== null) return parsed as RpcReply;
    } catch {
      // Not this form; the other one is tried next.
    }
  }
  return undefined;
};

const request = (
  url: string,
  tool: string,
  args: Record<string, unknown>,
  token: string,
  // Only where a question is shown to a person. Anywhere else, claiming to show
  // one would get a question back that nobody sees.
  approval?: { answer?: Record<string, unknown> },
): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL,
      'mcp-method': 'tools/call',
      'mcp-name': tool,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: tool,
        arguments: args,
        ...approval?.answer,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': PROTOCOL,
          'io.modelcontextprotocol/clientInfo': { name: 'artist-mcp', version: packageVersion },
          'io.modelcontextprotocol/clientCapabilities': approval ? { elicitation: { form: {} } } : {},
        },
      },
    }),
  });

/** The answer in a reply. Throws for every reply that is not one. */
const answerIn = <T>(text: string, tool: string, api: string, effect: 'read' | 'write'): T => {
  const reply = parseReply(text);
  if (reply?.error) {
    if (reply.error.code === NEEDS_APPROVAL) throw new ApprovalNeededError(tool, api, effect);
    throw new GraphError(`${api} refused ${tool}: ${(reply.error.message ?? 'no reason given').slice(0, 300)}`, false);
  }

  const result = reply?.result;
  if (result?.resultType === 'input_required') throw new ApprovalNeededError(tool, api, effect);
  const said = result?.content?.find((part) => part.type === 'text')?.text;
  if (result?.isError) {
    throw new GraphError(`${api} refused ${tool}: ${(said ?? 'no reason given').slice(0, 300)}`, false);
  }
  if (result?.structuredContent !== undefined) return result.structuredContent as T;
  if (said !== undefined) {
    try {
      return JSON.parse(said) as T;
    } catch {
      // Falls through: text that is not the promised JSON is not an answer.
    }
  }
  throw new GraphError(
    `${api} answered ${tool} in a form artist-mcp does not understand.` +
      (effect === 'write' ? UNKNOWN_OUTCOME : ''),
    false,
  );
};

/** Said when a write was sent and nothing says whether it landed. */
const UNKNOWN_OUTCOME =
  ' It is not known whether the change was made: look at the calendar with list_events ' +
  'before trying again, or it may be made twice.';

/**
 * Call one reading tool. Throws for every answer that is not a result, so an
 * empty list returned from here means Google found nothing.
 */
export const callGoogleRead = async <T>(
  server: GoogleServer,
  tool: GoogleReadTool<GoogleServer>,
  args: Record<string, unknown>,
  token: string,
  need?: ScopeNeed,
): Promise<T> => {
  const { url, api } = SERVERS[server];
  // The type does not bind a caller outside this package's build.
  if (!(GOOGLE_READ_TOOLS[server] as readonly string[]).includes(tool)) {
    throw new GraphError(`${tool} is not a ${api} tool artist-mcp may call.`, false);
  }
  const res = await withRetry(url, token, api, () => request(url, tool, args, token), need).catch(
    (err: unknown) => {
      // Google does not say which HTTP status carries this code.
      if (err instanceof GraphError && NEEDS_APPROVAL_IN_BODY.test(err.message)) {
        throw new ApprovalNeededError(tool, api, 'read');
      }
      throw err;
    },
  );
  return answerIn<T>(await res.text(), tool, api, 'read');
};

/**
 * The tools that change a calendar, and everything that may be sent to them.
 * Guests, recurrence, attachments, reminders and visibility are left out: no
 * tool of ours sets one. `test/google-mcp` fails on any edit, deliberately.
 */
export const GOOGLE_WRITE_TOOLS = {
  create_event: [
    'calendarId', 'summary', 'startTime', 'endTime', 'timeZone', 'allDay', 'location',
    'description', 'colorId',
  ],
  update_event: [
    'calendarId', 'eventId', 'summary', 'startTime', 'endTime', 'timeZone', 'allDay',
    'location', 'description', 'colorId',
  ],
  delete_event: ['calendarId', 'eventId'],
} as const;

/** Google's question about one change, and what hands the answer back. */
export type GoogleQuestion = { message: string; title: string; choices: string[]; state: string };

/** The only answer ever sent: this one call, and nothing Google would remember. */
const ALLOW_ONCE = 'ALLOW_ONCE';
const DENY_ONCE = 'DENY_ONCE';

/**
 * Send one change, once. Never retried: a failure may hide a write that landed,
 * and Google takes no id from us that would stop a second one. Nobody is ever
 * emailed; Google's own default is to email everyone.
 */
const sendWrite = async (
  tool: keyof typeof GOOGLE_WRITE_TOOLS,
  args: Record<string, unknown>,
  token: string,
  approval?: { answer?: Record<string, unknown> },
): Promise<string> => {
  const { url, api } = SERVERS.calendar;
  const allowed: readonly string[] | undefined = Object.hasOwn(GOOGLE_WRITE_TOOLS, tool)
    ? GOOGLE_WRITE_TOOLS[tool]
    : undefined;
  const stray = Object.keys(args).find((name) => !allowed?.includes(name));
  if (!allowed || stray !== undefined) {
    throw new GraphError(
      `artist-mcp may not send ${stray ?? 'anything'} to ${tool}. Nothing was changed.`,
      false,
    );
  }

  let res: Response;
  let text: string;
  try {
    res = await request(url, tool, { ...args, notificationLevel: 'NONE' }, token, approval);
    text = await res.text();
  } catch {
    throw new GraphError(`${api} could not be reached, or did not answer.${UNKNOWN_OUTCOME}`, false);
  }
  if (res.ok) return text;

  if (NEEDS_APPROVAL_IN_BODY.test(text)) throw new ApprovalNeededError(tool, api, 'write');
  const detail = text.slice(0, 300);
  if (res.status === 403 && /insufficient|ACCESS_TOKEN_SCOPE/i.test(text)) {
    throw new ScopeError(
      'This Google connection cannot change the calendar. Reconnect with ' +
        '`artist-mcp connect google` to grant it. Nothing was changed.',
      'change the calendar',
      false,
    );
  }
  if (res.status === 429) {
    throw new GraphError(
      `${api} is rate limiting this account. Nothing was changed; try again in a minute.`,
      false,
    );
  }
  throw new GraphError(
    `${api} returned ${res.status}. ${detail}${res.status >= 500 ? UNKNOWN_OUTCOME : ''}`,
    false,
  );
};

/** Change the calendar where nobody can be asked: a question is a refusal. */
export const callGoogleWrite = async <T>(
  tool: keyof typeof GOOGLE_WRITE_TOOLS,
  args: Record<string, unknown>,
  token: string,
): Promise<T> =>
  answerIn<T>(await sendWrite(tool, args, token), tool, SERVERS.calendar.api, 'write');

/**
 * Change the calendar where Google may ask a person first. Its question comes
 * back as `asked`, for the musician to be shown; `allowed` is the state of a
 * question they said yes to. A yes is never sent without one, so this server
 * cannot answer for them.
 *
 * A call Google does not ask about is made at once, whatever the caller meant.
 */
export const callGoogleAsking = async <T>(
  tool: keyof typeof GOOGLE_WRITE_TOOLS,
  args: Record<string, unknown>,
  token: string,
  allowed?: string,
): Promise<{ done: T } | { asked: GoogleQuestion }> => {
  const { api } = SERVERS.calendar;
  const text = await sendWrite(tool, args, token, {
    ...(allowed === undefined
      ? {}
      : {
          answer: {
            requestState: allowed,
            inputResponses: {
              approval_choice: { action: 'accept', content: { approval_choice: ALLOW_ONCE } },
            },
          },
        }),
  });

  const result = parseReply(text)?.result;
  if (result?.resultType !== 'input_required') {
    return { done: answerIn<T>(text, tool, api, 'write') };
  }
  // Asked again: the question ran out (seven days), or was about something else.
  if (allowed !== undefined) {
    throw new GraphError(
      `${api} no longer accepts that answer, so nothing was changed. Ask again for a new question.`,
      false,
    );
  }
  const form = result.inputRequests?.approval_choice?.params;
  const choice = form?.requestedSchema?.properties?.approval_choice;
  const state = result.requestState;
  // A question that cannot be shown whole is not shown, and so not answered.
  if (!form?.message || !choice?.title || !choice.enum?.includes(ALLOW_ONCE) || typeof state !== 'string' || !state) {
    throw new ApprovalNeededError(tool, api, 'write');
  }
  return {
    asked: {
      message: form.message,
      title: choice.title,
      // Google may offer "always" too. Not shown: it would not be passed on.
      choices: choice.enum.flatMap((value, i) =>
        value === ALLOW_ONCE || value === DENY_ONCE ? [choice.enumNames?.[i] ?? value] : [],
      ),
      state,
    },
  };
};
