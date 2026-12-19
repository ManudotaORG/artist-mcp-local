# Releases

How a change reaches npm, and what to do when a step fails. The package is
frozen: this is mostly here for the next maintainer.

## Flow

- One branch, `main`. Work happens on a short-lived branch and goes into `main`
  by pull request. CI (`Lint and build`, plus the package tests on the oldest
  supported Node) runs on every pull request, and Commitlint checks every commit
  in it.
- Verify before merging: `pnpm test` runs what CI runs. For behaviour, run
  Claude Desktop on the local build (`pnpm --filter @manudota/artist-mcp build`,
  then `node apps/mcp/dist/index.js init --local`). A code change needs Claude
  Desktop fully restarted; a playbook edit is re-read on the next call.
- Release Please tracks `apps/mcp`. Conventional commits on `main` update its
  release pull request; merging that creates the GitHub release, and
  `.github/workflows/release.yml` publishes `latest` through npm trusted
  publishing (OIDC). There is no `NPM_TOKEN`; **never publish from a laptop.**

## One-time repository settings

- Settings → Actions → General → **Allow GitHub Actions to create and approve
  pull requests**, or Release Please cannot open its pull request.
- npm trusted publisher for `@manudota/artist-mcp`: repository
  `ManudotaORG/artist-mcp-local`, workflow `release.yml`, environment blank.
- The repository must be public, or `npm publish --provenance` fails.

## Before merging the release pull request

From a clean worktree: `pnpm build`, `pnpm lint`,
`pnpm --filter @manudota/artist-mcp pack`. The tarball must hold only `dist` and
`agent-pack`, keep the shebang and require Node ≥ 24.

**Its CI may need approving by hand**: GitHub does not run a bot's workflows
unapproved, so the pull request sits with no checks. Approve the run in the
Actions tab.

## After publishing

`npm view @manudota/artist-mcp dist-tags` shows the new version (trust that,
not the workflow log). Then, in a clean temp directory: `npx
@manudota/artist-mcp init`, `connect`, and `connect google --client <file>` with
your own Google client ([google-client.md](google-client.md)). With a real
client, check `list_notes`, `map_notes`, `read_note`, `list_emails`,
`read_email`, `list_events` and `list_agent_workflows`.

## When publishing fails

- **Retry a failed publish** with `gh run rerun <id> --failed`.
- **An npm `404` on publish** usually means the trusted-publisher settings do
  not match exactly, not a missing tarball.

## Staging channel

`release.yml` can publish a prerelease under the `staging` dist-tag from a
`staging` branch, gated by `NPM_STAGING_PUBLISH_ENABLED=true` in the GitHub
`staging` environment. It is off; nothing needs it while the package is frozen.

## Patch notes on Telegram

After a stable publish, the release job posts the patch notes to Telegram.
Create a bot with BotFather and add it to the chat (as an admin, for a channel).
Store `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as secrets in the GitHub
`production` environment or the repository, then set the variable
`TELEGRAM_PATCH_NOTES_ENABLED=true`. Unset, the step is skipped silently. To
resend a release's notes without publishing, run the **Send production patch
notes** workflow with its tag. Code:
`scripts/format-release-notes.mjs` and `scripts/publish-release-notes.sh`.
