/**
 * A mail attachment for a user on Google's MCP servers (0022). Google's tools
 * name an attachment and cannot open one, so the download is the one call that
 * stays on the Gmail API, by the owner's decision, with an off switch of its
 * own. Nothing else here may reach that API: `test/gmail-attachment` checks it.
 */

import { GMAIL, getWithRetry } from './api.js';
import {
  ATTACHMENT_ID,
  MAX_ATTACHMENT_BYTES,
  decodeBytes,
  type AttachmentLoader,
} from './attachments.js';
import { GraphError } from './client.js';
import { callGoogleRead } from './google-mcp.js';
import { GMAIL_ID } from './mail.js';
import { attachmentsOf, type McpMessage } from './mail-mcp.js';

/** `{"size": n, "data": "<base64url>"}`, a little over a third larger than the file. */
const MAX_BODY_BYTES = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 1_024;

/**
 * The file, or the size of one too large to read. No tool says the size, so it
 * is taken from the start of the answer and the rest is then not read.
 */
const download = async (
  messageId: string,
  gmailId: string,
  token: string,
): Promise<{ bytes: Uint8Array } | { tooLarge: number | null }> => {
  const res = await getWithRetry(
    `${GMAIL}/users/me/messages/${encodeURIComponent(messageId)}` +
      `/attachments/${encodeURIComponent(gmailId)}`,
    token,
    'Gmail',
  );
  if (!res.body) throw new GraphError('Gmail returned no data for that attachment.', false);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let body = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    body += decoder.decode(value, { stream: true });
    const stated = /^\s*\{\s*"size"\s*:\s*(\d+)\s*,/.exec(body.slice(0, 200))?.[1];
    const size = stated === undefined ? null : Number(stated);
    if ((size !== null && size > MAX_ATTACHMENT_BYTES) || body.length > MAX_BODY_BYTES) {
      await reader.cancel();
      return { tooLarge: size };
    }
  }

  let data: unknown;
  try {
    data = (JSON.parse(body) as { data?: unknown }).data;
  } catch {
    // Reported below, with an answer that parsed and held no data.
  }
  if (typeof data !== 'string') {
    throw new GraphError('Gmail returned no data for that attachment.', false);
  }
  return { bytes: decodeBytes(data) };
};

export const gmailLoaderMcp = (
  token: string,
  emailId: unknown,
  attachmentId: unknown,
  downloads: boolean,
): AttachmentLoader => {
  if (typeof emailId !== 'string' || !GMAIL_ID.test(emailId)) {
    throw new GraphError('email_id is missing or malformed.', false);
  }
  if (typeof attachmentId !== 'string' || !ATTACHMENT_ID.test(attachmentId)) {
    throw new GraphError('attachment_id is missing or malformed.', false);
  }

  return async () => {
    const msg = await callGoogleRead<McpMessage>(
      'gmail',
      'get_message',
      { messageId: emailId },
      token,
    );
    const listed = attachmentsOf(msg);
    const at = listed.findIndex((a) => a.id === attachmentId);
    if (at < 0) {
      const available = listed.map((a) => `${a.id} (${a.filename})`).join(', ') || 'none';
      throw new GraphError(
        `That message has no attachment ${attachmentId}. Available: ${available}.`,
        false,
      );
    }
    const meta = listed[at];

    if (!downloads) {
      throw new GraphError(
        `${meta.filename} (${meta.mime_type}) is attached, but artist-mcp cannot open files ` +
          'from Gmail at the moment, so nothing in it was read. To have it read, the file can ' +
          'be dragged onto the project\'s OneNote page; read_page_attachment reads it there.',
        false,
      );
    }

    const gmailId = msg.attachments?.[at]?.id;
    if (!gmailId) throw new GraphError('Gmail gave no way to fetch that attachment.', false);
    const file = await download(emailId, gmailId, token);
    if ('tooLarge' in file) {
      return { oversized: true as const, meta: { ...meta, size: file.tooLarge } };
    }
    return {
      oversized: false as const,
      meta: { ...meta, size: file.bytes.byteLength },
      bytes: file.bytes,
    };
  };
};
