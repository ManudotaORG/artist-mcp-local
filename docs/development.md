# Development guide

Fresh clone to verified change. Scope: `scope.md`; shipping: `releases.md`;
pack: `agent-pack.md`.

The package signs in on the user's own machine (loopback PKCE) and keeps the
tokens there. There is no server side.

## Prerequisites

- Node ≥ 24 (`engines.node`; a CI job tests exactly that). `.nvmrc` pins the
  version CI and releases build with; `scripts/node-versions.test.mjs` fails if
  they drift.
- pnpm 11 via Corepack.
- For Gmail and Calendar, your own Google Desktop client
  ([google-client.md](google-client.md)).

```bash
corepack enable
pnpm install
```

## Run

```bash
pnpm --filter @manudota/artist-mcp build
node apps/mcp/dist/index.js init --local
node apps/mcp/dist/index.js connect
node apps/mcp/dist/index.js connect google --client <downloaded JSON>
```

`apps/mcp/dist/` is untracked, so build first. `init --local` writes an absolute
entry point, so Claude Desktop keeps running this checkout across restarts.

Overrides: `ARTIST_MCP_TOKENS` (token store, default
`~/.artist-mcp/tokens.json`), `ARTIST_MCP_MS_CLIENT_ID` (a separate Microsoft
app registration), `ARTIST_MCP_GOOGLE_CLIENT_ID` and
`ARTIST_MCP_GOOGLE_CLIENT_SECRET` (in place of `--client`),
`ARTIST_MCP_GOOGLE_REFRESH_TOKEN_DAYS` (record when a Testing client's sign-in
lapses), `ARTIST_MCP_AGENTS_DIR` (playbook directory), `ARTIST_MCP_CONFIG`
(Claude Desktop config; the suite uses it to spare the real one).

## Validate

```bash
pnpm test
git diff --check
```

`pnpm test` runs lint, every build, the root scripts' tests and the package
suite, as CI does. The suites stub the providers: for a provider or sign-in
change, repeat the live flow and record the result in `verification.md`.
