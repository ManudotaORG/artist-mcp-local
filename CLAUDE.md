# artist-mcp-local

The public npm package `@manudota/artist-mcp` (`apps/mcp`): a stdio MCP server reading a musician's OneNote (Gmail and Google Calendar as supporting evidence only), installed and signed in on the user's own machine. No web app, no hosted path. **Frozen**: bug fixes only. Decision `NNNN` = `docs/decisions/NNNN-*.md`; decisions about the web app and hosted service are history from before the split.

- **Read `docs/scope.md` first** and keep it current: open items there, one line each; once done *and verified*, move to `docs/verification.md` with evidence.
- **Adding a write, send, sync or source? Stop.** Existing writes (five opt-in capabilities, `undo_write`) set no precedent; their decisions are listed in `apps/mcp/CLAUDE.md`.
- **One branch, `main`**, by pull request (`pnpm test` = CI). Shipping: `docs/releases.md`.
- **Credentials stay on the user's machine.** Google is reached through each user's own client (`docs/google-client.md`); the package ships no Google id or secret and calls no web app.
- **Write grants are a parameter, never state.** `createServer(call, grants)` and `dispatchWith(resolve, grants, …)` get the grants per call; read-only callers pass `[]`.

## Layout

```
apps/mcp   MCP server + install CLI, @manudota/artist-mcp
docs/      scope, verification, decisions, releases
scripts/   repository checks and release-note formatting
```
