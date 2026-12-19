# Your own Google client

Gmail and Calendar are optional. If you want them, you need your own Google
OAuth client. This package ships none, so your mail and calendar are reached
under a Google project that belongs to you, and to no one else.

Microsoft (OneNote) needs nothing like this: `artist-mcp connect` works as it is.

## Quick setup (about five minutes)

Google's **personal mode** creates a client that works only for your own Google
account. It needs no app verification and no consent-screen setup.

1. Open Google's guide,
   [Configure the Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers),
   and follow **Quick setup for personal use**. Choose the **Desktop app**
   client, not the Web application the button selects by default.
2. Create a new project when asked, or pick one of your own.
3. Give the client a name, and check that **Use this client for an AI-powered
   agent** is selected. Google requires this for its MCP servers, which this
   package uses for Gmail and Calendar.
4. Agree to the Google API Services User Data Policy and continue. Google
   enables the Workspace APIs and MCP services in the project for you.
5. Download the client's JSON file.

Then connect:

```bash
npx @manudota/artist-mcp connect google --client ~/Downloads/client_secret_XXXX.json
```

The client id and secret are stored with your tokens in
`~/.artist-mcp/tokens.json`, so later reconnects need no `--client`. You can
delete the downloaded file afterwards.

## Manual setup

If you prefer to set the project up yourself, it needs:

- The **Gmail API** and **Google Calendar API**:
  `gcloud services enable gmail.googleapis.com calendar-json.googleapis.com`
- The **Gmail MCP API** and **Calendar MCP API**:
  `gcloud services enable gmailmcp.googleapis.com calendarmcp.googleapis.com`
- An OAuth consent screen (Google Auth Platform). For a personal Google
  account the audience is **External**: add yourself as a test user.
- These scopes under Data Access:
  - `https://www.googleapis.com/auth/gmail.readonly`
  - `https://www.googleapis.com/auth/calendar.events.readonly`
  - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
  - `https://www.googleapis.com/auth/calendar.events`, only if you grant
    `calendar-create` or `calendar-delete`
- An OAuth client of type **Desktop app**, with **Use this client for an
  AI-powered agent** selected.

Google's guide covers each step:
[Configure the Gmail MCP server](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server).

The Gmail API is needed as well as the MCP API because attachments are still
downloaded through it. Google's MCP server has no way to fetch an attachment yet.

## Seven-day sign-ins

A client whose consent screen is in **Testing** gets refresh tokens that Google
stops honouring after seven days. When that happens, the next Gmail or Calendar
call says to reconnect, and `artist-mcp connect google` does it.

To be warned before the deadline, set this when you connect:

```bash
ARTIST_MCP_GOOGLE_REFRESH_TOKEN_DAYS=7 npx @manudota/artist-mcp connect google --client <file>
```

`artist-mcp status` then shows the days left, and `artist-mcp reconnect` renews
whatever has lapsed. To avoid the limit, publish the app (Audience, **Publish
app**). For an app only you use, Google lets you continue past its
"unverified app" warning.

## Without a file

`ARTIST_MCP_GOOGLE_CLIENT_ID` and `ARTIST_MCP_GOOGLE_CLIENT_SECRET` in the
environment work in place of `--client`.

## Upgrading from 4.x

Version 4 and earlier used a shared Google client. That connection stops working
after the upgrade, and the error says so. Make your own client as above and
connect again with `--client`. Then remove the old grant at
<https://myaccount.google.com/connections>.
