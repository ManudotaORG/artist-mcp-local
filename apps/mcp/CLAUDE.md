# apps/mcp

Ships to npm standalone: **never import other workspace packages.** Decision `NNNN` = `docs/decisions/NNNN-*.md`.

## Writes (read the decision first)

- **`calendar-create` / `calendar-delete`** (0001, 0013, 0022): one event at a time, only over Google's MCP servers; others' invitations and whole recurring series refused on every path. `edit_calendar_event` keeps preview + token (0009); every delete shows Google's question and waits for the musician's yes.
- **OneNote writes commit in one call** (0017–0019), each recording its pre-image first (none, no write), reversible with `undo_write`. Never an unattended replace or insert.
- **`onenote-create` / `onenote-create-section`** (0003): `Notes.Create` cannot edit or delete; the provider keeps the boundary.
- **`onenote-edit`** (0004, 0006): `Notes.ReadWrite.CreatedByApp`; Microsoft refuses pages this app did not create.
- **No page is ever deleted** (Graph deletes skip the recycle bin). `undo_write` removes only what this tool added and nobody touched since.
- **`dispatch.ts`'s operation table is security code**: Google has no insert-only Calendar scope, so it and the grant check separate create from delete. Guards: `test/operation-boundary` (fails on any edit, deliberately), `test/grants` (`WRITE_CAPABILITIES`), `test/dispatch-grants` (registration = dispatch), `test/tool-annotations` (every tool in `tool-annotations.ts`).

## Microsoft and Google

- **OneNote, not OneDrive**: `/me/onenote/*`, pages by id, no paths. Create a page by POSTing XHTML; JSON gets an unhelpful 400.
- **`/me/onenote/pages` fails on many-section accounts** (400, `20266`, nothing partial). List `/me/onenote/sections`, then `~/sections/{id}/pages`. Don't "simplify" back.
- **Graph explains 4xx in the body.** Keep it.
- **OneNote drops a to-do tag sent on `<span>`**, so a table written back as read loses its ticks; `append_row`/`update_row` rebuild rows server-side.
- **`offline_access` is required**; Microsoft may rotate refresh tokens, so always store the new one.
- **Gmail and Calendar go only through Google's MCP servers** (0022). The one REST call left is the mail attachment download in `gmail-attachment.ts`; `test/google-mcp` fails if any other Google REST address appears. Limits or outages are handled within MCP, never by going back to REST.
- **Google is each user's own Desktop client** (`docs/google-client.md`): `connect google --client <json>` stores its id and secret with the tokens, and a refresh uses the stored pair. Never ship a Google id or secret in the package, nor fetch one from a web app (`test/oauth` guards both). Microsoft needs no secret.

## Pack and install

- **Workflow Markdown is executable policy.** On change, regenerate `agent-pack/registry.json` and check checksums. The pack states *what a tool requires*, not what a session must remember.
- **A rule in a role is not in force**: roles load as one-line summaries; only project types and `ALWAYS` policies (`alwaysInFull`, `server.ts`) load in full. Read "Editing the pack" in `docs/agent-pack.md` first.
- **A rule the tool enforces beats one the description states**, but output costs tokens on every call. Measure: `pnpm --filter @manudota/artist-mcp context-budget`.
- **`init` writes absolute paths** into Claude Desktop's entry; re-run after moving the checkout or playbook directory. `status` names a missing path.
- **Re-running the editable install adds files, never changes them.**
- **A local playbook directory never silently falls back** to the bundle (an unreachable remote registry does).
