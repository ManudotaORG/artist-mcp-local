# Development guide

Fresh clone to verified change. Scope: `scope.md`; infrastructure: `operations.md`; shipping: `releases.md`; pack: `agent-pack.md`; web conventions: `apps/web/AGENTS.md`.

The package owns a local user's accounts (loopback PKCE, tokens on their machine); the web app owns email sign-in, `/api/client-config` and hosted MCP. Never describe one custody model in the other's terms.

## Prerequisites

- Node ≥ 24 (`engines.node`; CI job *Package tests on the oldest supported Node* tests exactly that). `.nvmrc` pins 26, used by CI, release and Vercel. `scripts/node-versions.test.mjs` fails if the three drift.
- pnpm 11 via Corepack.
- `apps/web` only: Supabase CLI and Docker (`supabase start`).
- A Microsoft Entra app registration for work and personal accounts.

```bash
corepack enable
corepack prepare pnpm@11.21.0 --activate
pnpm install
```

## Environment

`cp apps/web/.env.example apps/web/.env.local` and set every variable. Supabase values come from `supabase status`, never production (see *Local web development* in `operations.md`). Never commit `.env.local`.

| Variable | Runtime | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | browser/server | Supabase API URL (local stack) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | browser/server | Publishable key |
| `NEXT_PUBLIC_SITE_URL` | browser/server | Base for magic-link redirects |
| `GOOGLE_DESKTOP_CLIENT_SECRET` | server | Served by `/api/client-config` (public by design; unset gives 503) |
| `GOOGLE_REFRESH_TOKEN_DAYS` | server | Served alongside it; see below |
| `DEPLOY_ENV` | server | Leave unset locally |

Only these three may be `NEXT_PUBLIC_`. Hosted MCP needs more server-only variables (`.env.example`, *Deployment secrets* in `operations.md`); without them `/api/mcp` refuses to serve. `OAUTH_REDIRECT_HOSTS` lists hosts an OAuth client may redirect to (default ChatGPT's and Claude's; loopback always allowed).

`GOOGLE_REFRESH_TOKEN_DAYS` is `7` while the Google consent screen is in **Testing**, which expires refresh tokens after seven days. Installs store the resulting date, so `artist-mcp status` warns before it lapses and a failed refresh can tell expiry from withdrawal (both are `invalid_grant`). Clear it once the app is verified: served, not compiled in, so no release is needed. Existing connections keep their date, correctly (#94).

Package dev overrides: `ARTIST_MCP_TOKENS` (token store, default `~/.artist-mcp/tokens.json`), `ARTIST_MCP_SITE` (client-config site, e.g. `http://localhost:3000`), `ARTIST_MCP_AGENTS_DIR` (playbook directory), `ARTIST_MCP_CONFIG` (Claude Desktop config; the suite uses it to spare the real one).

## Run

`pnpm dev` at the root, then <http://localhost:3000>. Local pages show no deployment metadata and install from the checkout:

```bash
pnpm --filter @manudota/artist-mcp build
node apps/mcp/dist/index.js init --local
node apps/mcp/dist/index.js agents install
```

`apps/mcp/dist/` is untracked, so build first. The tarball still ships it (`files` overrides `.gitignore`; `prepublishOnly` rebuilds). `init --local` writes an absolute entry point, so restarts keep running this checkout. Docs install untagged (`latest`); `@staging` installs the same way with the tag.

## Validate

```bash
pnpm lint
pnpm build
node --test scripts/*.test.mjs
pnpm --filter @manudota/artist-mcp test
git diff --check
```

Build before the scripts' tests: `scripts/task-view.test.mjs` imports the built `@manudota/artist-mcp/task-pages`. If Turbopack cannot bind a port in a sandbox, use `pnpm --dir apps/web exec next build --webpack`. `pnpm test` runs it all, as CI does. Both suites stub the providers: for provider, auth or database changes, repeat the live flow and record the result in `verification.md`.

## Database

Privilege rules: `supabase/CLAUDE.md`. `scripts/db-privileges.test.mjs` applies every migration to a real Postgres (on `scripts/fixtures/supabase-stub.sql`) and asserts what the browser roles can do; CI job `Database privileges` runs it. Locally (skips without the variable):

```bash
ARTIST_MCP_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres node --test scripts/db-privileges.test.mjs
```

Add to its allowed lists only on purpose: each entry is a new way into someone's data. Read `operations.md` before deploying migrations or publishing.
