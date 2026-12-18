# The agent pack

What ships in `apps/mcp/agent-pack`, how changes reach users, and lessons from editing it. Release mechanics: `releases.md`. Decision `NNNN` = `decisions/NNNN-*.md`.

## What is in the pack

```bash
npx @manudota/artist-mcp agents install
```

Adds a root `AGENTS.md` plus, under `.artist/`, seven roles (Orchestrator, Archivist, Registrar, Project Manager, Envoy, Auditor, Janitor), four project types (Concert, Large Concert, Studio Session, Rehearsal) and six policies (Intake, Answering, Evidence, Divergence, Patch, Local State). Idempotent; a differing root `AGENTS.md` is kept (the command says how to reference `.artist/`), and differing workflow files stop the install before any write. All policies but Local State, plus the custom pack's `policy:tasks`, load in full at session start: that list is `ALWAYS` in `apps/mcp/src/server.ts`, so a new policy loads in full only once added there.

One OneNote page is one working unit. The pack reads it and produces a recommendation, plan, draft, audit or cleanup summary in chat, using only the write capabilities granted (ungranted ones register no tool). It never sends outreach, never persists project state, and nothing deletes a page.

Agents may keep small, disposable context in gitignored `.artist/local/`, in the smallest useful format, but no secrets, source copies, or claims, queues, locks, reviews or other coordination. The backend never stores it.

## What hosted runs

`apps/web/src/app/api/mcp/route.ts` sets `ARTIST_MCP_AGENTS_DIR` to `vendor/artist-pack`, layering the custom pack over the bundle the same way a musician's directory does: shadow by id, everything else (including playbooks a later release adds) from the bundle. Today: 23 entries, all 17 bundled ids shadowed plus four project types (BCW, Gastdirigat, Festivalleitung, GPT), `policy:tasks` and `role:digest`.

The pack's repo, `ManudotaORG/artist-mcp-custom-pack`, is **private**, so it is vendored rather than a submodule (Vercel would need credentials, and a failed clone fails the build). This repo is public, so the copy is readable by anyone: accepted 2026-11-30; fetching at build time is the way out. `scripts/sync-artist-pack.mjs` copies the Markdown and records the source commit in `vendor/artist-pack/SOURCE.json`:

```bash
node scripts/sync-artist-pack.mjs ~/artist-mcp
```

It refuses a dirty clone (so the commit describes the copy) and copies `.md` only (the pack directory collects `.bak-*` files). **A pack edit reaches hosted only once synced, committed and deployed**; a redeploy alone brings env vars, not files.

Two differences from the local case:
- Pack resolution is process-wide: `vendor/artist-pack` is what **every** hosted caller gets, unlike tokens and grants, which are per request.
- It never falls back. A broken directory throws instead of serving the bundle, so a packaging slip is an outage. Hence `scripts/vendored-pack.test.mjs` asserts the runtime's layout rules and that the route and `next.config.ts` name the same directory (an untraced path works locally and throws in production).

## Changing it

Workflow Markdown is executable policy. After a change:

```bash
pnpm --filter @manudota/artist-mcp test
```

The build regenerates `agent-pack/registry.json` (SHA-256 per entry); a test checks the committed copy. Ids, kinds and descriptions are derived in `src/agent-registry.ts`; `tsc` runs before `scripts/build-agent-registry.mjs` because the script imports the compiled module. Keep one derivation: a second would give one file two ids.

With `init --editable` there are two copies of every playbook. An edit in the editable directory runs there and ships to nobody (the registry is built from the bundle; a local pack is checksummed as read). Compare:

```bash
pnpm --filter @manudota/artist-mcp check-pack ~/artist-mcp
```

It reports what differs, exists only locally, or is missing; it doesn't fail, since divergence is normal and only you know which side is right. `artist-mcp agents status` lists entries in force and their sources.

At runtime `list_agent_workflows` and `load_agent_workflow` read the registry and Markdown bundled with the installed version, isolating stable, staging, older and local installs from later changes. `ARTIST_MCP_REGISTRY_URL` (testing only) points at a remote registry, with Markdown resolved relative to it and fallback to the bundle on failure. A broken *local* directory never falls back.

## What the pack costs a session

Everything loaded in full is in context before the musician speaks. Measure:

```bash
pnpm --filter @manudota/artist-mcp context-budget
```

It prints the tool list and briefing; both persist all session (the briefing once `list_agent_workflows` returns). The tool list is a cached prefix; tool output is what accumulates. On 2026-11-30, at every grant: tool list ≈ 9,100 tokens, briefing ≈ 9,700 (from 12,100), hosted briefing ≈ 23,000. Count the wire payload: input schemas are about as large as the descriptions. Rejected decision 0007 holds the write-side measurements; read it before proposing changes there.

Three rules limit growth:

- **Sections for absent tools don't load.** A heading marked `<!-- needs:onenote-edit -->` loads, with everything under it to the next same-or-higher heading, only with that grant. `policy:patch` uses it for three sections, saving ≈ 1,200 tokens for installs without `onenote-edit`. It is the *only* conditional, used when the tool is absent, not when a section is long. Unknown capability names throw. `test/grant-scoped-sections.test.mjs` guards both directions.
- **Mechanics at the point of use.** Table house markup (`HOUSE_TABLE`, `onenote-patch.ts`) comes with the refusal of a wrongly written table; tool output outranks a playbook. `policy:patch` keeps only the decision: a cell left out of the markup is a value destroyed.
- **Every always-loaded rule names the failure it prevents.** The briefing once grew from 13k to 37k characters in a day, a third of it one rule written several times; merge rules that prevent the same failure.

## Editing the pack: lessons

From testing against a deliberately messy notebook in Claude Desktop.

- **A rule in a role is not in force.** Project types and `ALWAYS` policies load in full; roles arrive as one-line summaries. Three bugs came from this (e.g. the evidence boundary lived in the never-loaded `AGENTS.md`, and a session read mail unasked). A rule that must always hold belongs in a policy. Check by grepping the briefing: `node dist/index.js --agents <pack>`, or drive `list_agent_workflows` over stdio.
- **A tool description outranks a playbook.** `list_events` said the calendar corroborates "what a page claims about a date", and a model took that as licence while the forbidding policy was loaded. Put call constraints in the tool's description.
- **A headline is a rule.** Four self-contradictions in one day were all a purpose promising what the method forbids, and the model followed the headline each time. The first paragraph is also the registry description, so it is read most.
- **Banning a phrase moves it.** Six rounds of bans gave six synonyms (`stale`, `the losing page`, `which version wins`, `the survivors`). Giving a sentence to say instead worked. One worked example beats three prohibitions.
- **Extract a concern and delete the original in the same edit.** Half-done extractions left `INTAKE.md` restating and contradicting its replacements. Grep the other policies before adding a rule.
- **Don't tune against adversarial data.** Wide prompts over planted duplicates maximise pressure to conclude; the documented narrow, one-step workflow behaved better.

## Playbooks a user edits

```bash
npx @manudota/artist-mcp init --editable [directory]   # default ~/artist-mcp
```

Entries shadow the bundle **by id**: editing one project type doesn't fork the other sixteen, and later bundled playbooks still arrive. A file with a new id is **added**, so users can write their own types and roles.

Ids come from location, so the layout is exact: `<.artist|artist>/<roles|project-types|policies>/<name>.md`. Fresh standalone directories get the visible `artist/` (a hidden one looks empty in a file browser); a directory that already has `.artist/` keeps it; `agents install` (for repositories) uses `.artist/`. Both present at once is refused, since an edit could sit in the losing copy. Anything else (loose files, invented or nested subdirectories) is refused by name: a misfiled file once became a summarised policy and looked like ignored rules, and nested names can collide into one id.

A new **project type** loads in full and competes for classification at once. A new **role** is only a name and description until loaded, so to wire it in reliably, copy `ORCHESTRATOR.md` too and name it there.

Two installs, nothing between: the default runs the shipped checksummed pack; `--editable` copies all of it into a directory the user owns. Per-file opt-in was tried and removed (users had to track which files were theirs). Instead the install is re-runnable: after an upgrade it adds new playbooks, leaves edited files alone and names them in the summary.

**It never refreshes an unedited file either, by decision.** Tracking seed hashes would allow it, but an unedited file in an owned pack has been accepted, and changing rules in force on a user's file silently is what this layer must never do. **A re-run adds, never changes.** To get a shipped version back, delete the copy and re-run.

Both installs refuse the home directory (`agents install` defaults to the working directory, ruinous in `~`). The default editable directory, `~/artist-mcp`, sits beside the hidden token folder `~/.artist-mcp`.

`init` stores the absolute path in the Claude Desktop entry's args (not discoverable at runtime: no trustworthy cwd; args, so reading the entry shows the user's rules are in force). It counts the playbooks before writing the config, so a bad path fails in the terminal. `ARTIST_MCP_AGENTS_DIR` does the same for development.

Local checksums prove only that a file didn't change between listing and loading; the user is the authority. Safeguards:

- A broken or missing local directory **fails loudly**, never falling back to the bundle.
- `list_agent_workflows` marks the user's entries **and names each file**, so transcripts never pass edited rules off as shipped and fixes name the file. `load_agent_workflow` names local files only (a bundled path is in the npx cache, where edits vanish on upgrade). This is information, not capability: nothing writes playbooks, deliberately, since mail and note content is attacker-reachable. Edit with a coding agent and a reviewed diff (`agents install`).
- Files are capped at 64 KiB; empty files are refused. Project types and intake load unasked, so oversize would silently eat the notes' context.

The boundary doesn't depend on this: an edited playbook can worsen analysis but can't reach an ungranted tool, which is never registered.
