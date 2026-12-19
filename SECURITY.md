# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities privately via GitHub's [private vulnerability reporting](https://github.com/ManudotaORG/artist-mcp-local/security/advisories/new) (Security → Report a vulnerability).

Please **do not** open a public issue or otherwise disclose the vulnerability publicly until it has been addressed. This project handles Microsoft and Google OAuth refresh tokens on users' own machines, so a public disclosure before a fix puts real user data at risk.

You can expect an acknowledgement within a few days.

## Scope

The published npm package (`apps/mcp`): the loopback OAuth flow, the token
store, the `init` installer, and the write capabilities granted through it.
There is no hosted service or web app in this repository.

## Known, and not a vulnerability

**A Google client secret in `~/.artist-mcp/tokens.json` is not a secret.** Each
user brings their own Desktop client, whose secret Google treats as public.
PKCE is enforced by both providers, so an intercepted authorization code cannot
be redeemed without a verifier that never leaves the machine that began the
flow.

**Tokens are stored in a `0600` file, not the OS keychain.** A keychain needs a
native dependency the package cannot take, since it must install without a
compiler. Anything running as the user can therefore read
`~/.artist-mcp/tokens.json`. This is documented rather than hidden.

**No server of ours holds a credential.** The package signs in on the user's
own machine and keeps the refresh token there, so no deployed credential of ours
can read it.

If you believe a refresh token has been exposed, report it through the same
channel. A user can revoke this app's access at any time from their Microsoft or
Google account page, which invalidates it everywhere.
