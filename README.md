# artist-mcp

> **Status: frozen.** Version 5 is the last planned release. Issues are read,
> but no new features are planned.

`artist-mcp` connects a Microsoft account to Claude Desktop or Codex so either
client can list and read the user's OneNote pages through MCP.

One OneNote page is one working unit. A separate, optional Google connection
adds Gmail and Calendar as **supporting evidence** for that page — they
corroborate or fill gaps in it and are never themselves a working unit.
Attachments on an evidence email (PDF, image, Word) can be mapped and read the
same way. Either connection stands alone: connect OneNote, Google, or both, and
disconnecting one leaves the other working.

Reading is the default, and no message is ever sent. Five write capabilities
exist, each granted by name at install time with
`artist-mcp init --allow-writes <capability>`. A write this tool can undo goes
through in one call and its result says how to undo it; one that overwrites or
removes your own content is shown to you first and waits for your yes
([0009](docs/decisions/0009-confirm-by-reversibility.md)):

- `calendar-create` — add a single Google Calendar event.
- `calendar-delete` — remove an event. One it created goes at once; one you
  made is shown to you first and removed only after you confirm. Holding both
  calendar capabilities also allows editing any event in place, after you
  confirm the change, and rescheduling an event it created. Invitations from
  others and whole recurring series are refused, and nobody is emailed.
- `onenote-create` — add a new page to a section.
- `onenote-create-section` — add a new, empty section to a notebook.
- `onenote-edit` — change a page **it created itself**: add to the end, add or
  change a row in a task table, and undo those, in one call; replace or insert
  anything else after you confirm. Microsoft enforces the boundary: the scope
  cannot reach a page you wrote.

Without the flag the tools are not there at all — a capability you did not grant
registers nothing for a client to call. No page is ever deleted, and nothing is
synced.

This repository is the npm package `@manudota/artist-mcp` (`apps/mcp`). It runs
on your own machine as a stdio MCP server. There is no hosted service and no
web app.

## Where your credentials live

On your own machine, and nowhere else. You sign in to Microsoft and Google in
your browser, and the refresh token stays on the computer you signed in on. No
server stores it, so no maintainer can reach your notes or mail.

Google is reached through **your own Google client**, which you create once in
about five minutes ([docs/google-client.md](docs/google-client.md)). The package
ships no Google credentials. Microsoft needs nothing of the kind.

The honest remaining limit: the token is a file readable by your own user
account (`~/.artist-mcp/tokens.json`, mode `0600`), not an entry in the OS
keychain — that would need a native dependency the package cannot take, since it
must install without a compiler. Anything already running as you can therefore
use it. Reading your notes takes code on your specific machine, rather than a
query anyone could run from anywhere, against every user, in silence.

## Links

- npm package: <https://www.npmjs.com/package/@manudota/artist-mcp>
- Releases and patch notes: <https://github.com/ManudotaORG/artist-mcp-local/releases>

## Documentation

- [Install for Claude Desktop or Codex](docs/installation.md)
- [Make your own Google client](docs/google-client.md)
- [Run and develop the project locally](docs/development.md)
- [Scope, what shipped, and the known gaps](docs/scope.md)
- [Ship a change: branches, channels, publishing](docs/releases.md)
- [The agent pack and how to edit it](docs/agent-pack.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Quick start for users

```bash
npx @manudota/artist-mcp init          # register the server
npx @manudota/artist-mcp connect       # sign in to Microsoft in your browser
npx @manudota/artist-mcp connect google --client <file>   # optional, see below
```

Gmail and Calendar need your own Google client first:
[docs/google-client.md](docs/google-client.md).

For Codex, replace the first line with
`codex mcp add artist-notes -- npx -y @manudota/artist-mcp`. Restart the client,
then ask it: **“List my OneNote notes.”**

`connect` asks for `Notes.Read`, `offline_access` and `User.Read`; `connect
google` asks for `gmail.readonly`, `calendar.events.readonly` and
`calendar.calendarlist.readonly`. The narrow events scope is deliberate —
calendar metadata, sharing and settings are not read. A granted write
capability widens the matching scope and needs a reconnect.

**[The installation guide](docs/installation.md) is the reference**, and this is
the only place the detail lives: the staging and local-source channels, what
every tool returns, each write capability in full, the workflow pack, editable
playbooks, verification, troubleshooting, reconnecting and uninstall. The
summary above is deliberately not a second copy of it.

## Local development

Requirements: Node 24 or newer (`.nvmrc` pins the version it is built with) and
pnpm 11. See [development.md](docs/development.md).

```bash
pnpm install
pnpm build
pnpm test
```

## License

MIT — see [LICENCE.md](LICENCE.md).
