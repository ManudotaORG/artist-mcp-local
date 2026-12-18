# artist-mcp

npm MCP server reading a musician's OneNote (Gmail and Google Calendar as supporting evidence only), plus a web app: sign-in, hosted MCP, `/aufgaben` task view. Decision `NNNN` = `docs/decisions/NNNN-*.md`.

- **Read `docs/scope.md` first** and keep it current: open items there, one line each; once done *and verified*, move to `docs/verification.md` with evidence.
- **Adding a write, send, sync or source? Stop.** Existing writes (five opt-in capabilities, `undo_write`, the task view's tick, reopen and field edit) set no precedent; their decisions are listed in `apps/mcp/CLAUDE.md`.
- **Verify on `release`** (`pnpm test` = CI). Promote only to ship; see `docs/releases.md`.

## Layout

```
apps/web   Next.js App Router, Tailwind, shadcn/ui
apps/mcp   MCP server + install CLI, @manudota/artist-mcp
supabase/  hosted-custody migrations
docs/      scope, verification, decisions, operations
```
`apps/web`, `apps/mcp` and `supabase/` each have a CLAUDE.md.

## Both apps

- **Two custody models; never conflate them.** The package keeps tokens on the user's machine. Hosted keeps refresh tokens encrypted in `connections`, decryptable by a maintainer with service role + key; users are told ("Hosted credential storage", `docs/operations.md`). `apps/web/src/app/api/mcp/route.ts` builds the package's `createServer`.
- **Write grants are a parameter, never state.** `createServer(call, grants)` and `dispatchWith(resolve, grants, …)` get the same grants per call, since hosted serves many users per process; read-only callers pass `[]`. What ships to one custody model ships to both.
