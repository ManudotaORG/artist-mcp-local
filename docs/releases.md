# Releases and environments

From `release` to users, and what to do when a step fails. Pack: `agent-pack.md`; services: `operations.md`.

## Channels

| Branch | npm dist-tag | Website |
| --- | --- | --- |
| `staging` | `staging`, unique prerelease (`0.1.1-staging.123`) | none |
| `main` | `latest`, via Release Please | `artist-mcp` |

`release` publishes and deploys nothing. Vercel preview tracking is off, so only `main` deploys, through Vercel's Git integration (never GitHub Actions). See *Staging is parked* in `operations.md`. The footer shows the checked-in stable version; a `DEPLOY_ENV=staging` build would show npm's `staging` tag, but none is deployed.

## Verify on `release`; never promote to test

A promotion round trip costs two PRs, four workflow runs and an unreusable npm prerelease. Cheapest sufficient check first:

1. `pnpm test`: lint, both suites, every build, as CI. Not Commitlint (PRs only).
2. The built CLI: `node apps/mcp/dist/index.js agents status ~/artist-mcp`.
3. Claude Desktop on the local build, when a model must exercise it: `pnpm --filter @manudota/artist-mcp build`, then `node apps/mcp/dist/index.js init --local` (`--editable` keeps an editable pack). Same code as an npm install.

In 3, a **code** change needs Claude Desktop fully restarted (modules load at spawn). A **playbook** edit needs nothing (re-read per call), but a conversation that already called `list_agent_workflows` won't see a new playbook; start a new one.

Promote only for what can't be checked locally: **the published artifact** (`dist/` and `agent-pack/` in the tarball, `npx` runs it), after packaging changes (`files`, build order, dependencies, publish workflow) and before a stable release. Verify with `npm pack @manudota/artist-mcp@staging` and the published binary, not a workflow log. `apps/web` has no pre-production host: verify locally (*Local web development*, `operations.md`) before promoting to `main`. Otherwise batch verified changes into one promotion.

### Local build

Normally Claude Desktop points at this checkout on `release`:

```bash
pnpm --filter @manudota/artist-mcp build
node apps/mcp/dist/index.js init --local --editable
```

Switch to what users have, and back:

```bash
npx @manudota/artist-mcp init --editable               # npm latest
node apps/mcp/dist/index.js init --local --editable    # this checkout
```

Check which is registered (a local entry names an absolute path here):

```bash
node -e "const {configPath,readConfig}=await import('./apps/mcp/dist/config.js');
console.log((await readConfig(configPath())).mcpServers['artist-notes'].args.join(' '))"
```

**Merge `main` back right after a release.** Release Please bumps the version on `main` only, so until then local `release` builds report the old version, exactly while testing.

## Promoting

- Commit on `release` with Conventional Commits; push early (CI runs there).
- Promote a verified snapshot via a `release` → `main` PR. To check the tarball first, promote the same snapshot to `staging` and verify `@staging` from npm. Never `staging` → `main`.
- Never push to a protected branch: `staging` and `main` require `Lint and build` with `enforce_admins`, and Commitlint runs only on PRs (the husky hook covers direct pushes to `release`).

**Expect `BEHIND` on every promotion.** Both protected branches are `strict`, and `release` trails them: each promotion's merge commit, plus Release Please's bumps of `package.json` and `src/server.ts` on `main`. Merge `origin/main` into `release` (`chore: sync ...`), push, retry.

Dependabot opens grouped weekly npm and Actions PRs against `release`; they ship with the next promotion. Major versions are off; do breaking upgrades as planned work.

## Publishing

Release Please tracks `apps/mcp`. Conventional commits on `main` update its release PR; merging it creates the GitHub release, and `.github/workflows/release.yml` publishes via npm trusted publishing (OIDC). Manual runs never republish a stable version.

npm allows one trusted publisher per package, so one branch-aware workflow publishes both channels. npm settings: owner `ManudotaORG`, repository `artist-mcp`, workflow `release.yml`, environment **blank** (both jobs need OIDC), action `npm publish`.

`main` publishes `latest` in GitHub environment `production`; `staging` publishes the prerelease in `staging`. Staging versions derive from npm `latest` (releasing `0.5.0` gives `0.5.1-staging.<run>`); a stable publish also runs the staging job. Retries append the attempt number, so versions stay immutable.

`NPM_STAGING_PUBLISH_ENABLED=true` (GitHub `staging` environment) gates the staging publish; unset, the job verifies and skips publishing, the fallback if the trusted-publisher mapping breaks. That job runs package tests only. No `NPM_TOKEN`; **never publish from a laptop.**

### Before merging the release PR

From a clean worktree: `pnpm build`, `pnpm lint`, `pnpm --filter @manudota/artist-mcp pack`. The tarball must hold only `dist` and `agent-pack`, keep the shebang, require Node ≥ 24, and be public.

### After publishing

In a clean temp directory: `npx @manudota/artist-mcp init`, then `npx @manudota/artist-mcp agents install`. With a real client, check `list_notes`, `map_notes`, `read_note`; `map_page_attachment`, `read_page_attachment` on a page with a file; `list_emails`, `read_email`, `map_gmail_attachment`, `read_gmail_attachment`, `list_calendars`, `list_events`, `read_event`; `list_agent_workflows`, `load_agent_workflow`. With write grants, each write and its `undo_write`.

Playbooks come from the installed package by default; `ARTIST_MCP_REGISTRY_URL` is a development override only.

### When publishing fails

**Release Please's PR needs its CI approved by hand every time**: GitHub won't run a bot PR's workflows unapproved, so it sits at `action_required` with no checks and looks slow, not blocked (`main` requires `Lint and build`). Approve in the Actions tab, or:

```bash
gh run list --branch release-please--branches--main--components--artist-mcp --limit 1
gh api -X POST repos/ManudotaORG/artist-mcp/actions/runs/<id>/approve
```

It is a repository Actions setting and could be removed.

**Retry a failed publish** with `gh run rerun <id> --failed` (e.g. Sigstore `TLOG_CREATE_ENTRY_ERROR`); the attempt number mints a new version. Confirm with `npm view @manudota/artist-mcp dist-tags`, not the log: the build can pass while the publish fails.

**An npm `404` on OIDC publish** usually means the trusted-publisher settings don't exactly match, not a missing tarball.

## Production patch notes

After a stable npm publish, Telegram gets patch notes: Release Please notes grouped, deduplicated, HTML-escaped, split under the length limit. Staging sends none.

Setup: create a bot with BotFather, add it to the chat, store `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in GitHub `production`, then set `TELEGRAM_PATCH_NOTES_ENABLED=true` (leave unset while configuring). Resend a release with the **Send production patch notes** workflow and its tag (no npm republish). Code: `scripts/format-release-notes.mjs`, `scripts/publish-release-notes.sh`; the root suite tests the formatter.
