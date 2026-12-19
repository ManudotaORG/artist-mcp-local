# Scope

In and out of scope, and what is open. Shipped work with evidence: `verification.md`. Decision `NNNN` = `decisions/NNNN-*.md`.

## Shipped

Editable playbook pack; OneNote reads (`list_notes`, `map_notes`, tasks mode, per-user pacing); OneNote writes (create page, append, `append_row`, `update_row`, replace/insert with `expect`, `undo_write`); calendar create, edit, delete, colours; Gmail and calendar reads over Google's MCP servers, with each user's own Google client; Excel and PDF attachments.

**Frozen** after the split from the private repository (2026-12-19): bug fixes only.

## Not in scope

No hosted service or web app, agent processes or scheduled jobs run by this product, Gmail writes, message sending, teams, billing, or copying/syncing source data. Someone else's scheduled task (e.g. ChatGPT's) may complete a reversible write unattended (0009).

## Open

Move an item to `verification.md` with its evidence once verified.

- [ ] **Retiring the previews**, calendar half; waits on 0022 (0019)
- [ ] **Unattended row changes** (0018): step 4 (scheduled run sets a Frist a mail states) not run; decision 5, pre-image retention
- [ ] **Creating a section** (0011): no live run, nor of a first page added by the returned id (#344)
- [ ] **Attachments with a generic type** read by content: stubs only
- [ ] **Claude Desktop with the calendar grant** against the disputed-date pair
- [ ] **Local refresh race** (shared temp-file name): does Microsoft revoke a used refresh token?
- [ ] **Page creation by section name** in a section with no pages
- [ ] **`read_thread`** keeps signatures without `-- ` and lists inline logos on every reply
