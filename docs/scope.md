# Scope

In and out of scope, and what is open. Shipped work with evidence: `verification.md`; build history: `history.md`. Decision `NNNN` = `decisions/NNNN-*.md`.

## Shipped

Editable playbook pack; OneNote reads (`list_notes`, `map_notes`, tasks mode, per-user pacing); OneNote writes (create page, append, `append_row`, `update_row`, replace/insert with `expect`, `undo_write`); calendar create, edit, delete, colours; Gmail and calendar reads; Excel and PDF attachments; hosted MCP with OAuth; `/aufgaben` with ticks, grouped ticks, Frist/Priorität edits, done tasks on request, Tätigkeitsart/Priorität columns.

## Not in scope

No agent processes or scheduled jobs run by this product, Gmail writes, message sending, teams, billing, or copying/syncing source data (except the task view's labelled snapshot, 0020). Someone else's scheduled task (e.g. ChatGPT's) may complete a reversible write unattended (0009).

## Open

Move an item to `verification.md` with its evidence once verified.

- [ ] **Google MCP migration**, required from 2027-02-01 (0022): REST removed (PR 8), both OAuth clients marked; left: an npm release, after the repository split (#386)
- [ ] **Retiring the previews**, calendar half; waits on 0022 (0019)
- [ ] **Unattended row changes** (0018): step 4 (scheduled run sets a Frist a mail states) not run; decision 5, pre-image retention
- [ ] **Daily digest** (`role:digest`, custom pack): rule dates (#343), Frist from mail, closing line, whether a scheduled run sees the previous report
- [ ] **Zeitplan** (0021): live but not useful, redesign undecided; no digest run has set rule dates
- [ ] **Long `/aufgaben` listing**: `maxDuration = 300` unseen on hosted; lasting fix is listing in stored section groups
- [ ] **Reopening a done task from `/aufgaben`** (0028): no live run
- [ ] **Creating a section** (0011): no live run, nor of a first page added by the returned id (#344)
- [ ] **Delegation in tasks mode** (0014): unseen on hosted
- [ ] **Attachments with a generic type** read by content: stubs only
- [ ] **Claude Desktop with the calendar grant** against the disputed-date pair
- [ ] **Usage comparison** after the proxy change (#290, `usage-and-performance.md`)
- [ ] **Authorize-URL attack**: an attacker's own connector sends the musician a genuine authorize URL; proposed fix: require a connection started from the dashboard minutes earlier
- [ ] **Local refresh race** (shared temp-file name): does Microsoft revoke a used refresh token?
- [ ] **Page creation by section name** in a section with no pages
- [ ] **`read_thread`** keeps signatures without `-- ` and lists inline logos on every reply
