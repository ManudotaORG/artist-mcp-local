# 0022 — Google requires AI tools to reach Gmail and Calendar through its MCP servers

Status: **option 1 decided by the owner on 2026-12-14; the build plan is
proposed.** Only step 1 (deletion on disconnect) is built. Read
[What changed by 14 December](#what-changed-by-14-december-2026) and
[Decided](#decided-2026-12-14) first: they correct several things above them,
which are left as they were written.
Prompted by Google Cloud's notice of 24.11.2026, "[Pricing Update] Changes to
Google Workspace API usage limits starting Feb 2027 and new AI policies", which
names `artist-mcp` as an affected project.

Sources, read 2026-11-24:
[the announcement](https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html),
[the Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools),
[usage tiers](https://developers.google.com/workspace/guides/quota-usage-tiers),
[configuring the MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers),
and the Gmail and Calendar MCP tool reference pages.

## What Google changed

| | When | What |
| --- | --- | --- |
| **MCP requirement** | enforced **1 Feb 2027** | A tool that "is or is driven by" an AI agent or model must use Google's MCP servers, not the REST APIs. OAuth clients calling those servers must be flagged "Use this client for an AI-powered agent". |
| **Usage tiers** | since 24 Nov 2026 | Standard (free, published quotas) and Scaled (paid above free allowances from 1 Apr 2027). Gmail, Calendar, Drive first. An agent still calling REST is held to Standard whatever tier is chosen. |
| **AI Tools Addendum** | in force now | No keeping user data after the tool is disconnected or revoked (2(d)); data used only for "active, user-authorized tasks" (2(a)); no training on it (2(f)); no scraping (2(e)); derived "technical information" such as embeddings at most 30 days (2(b)). |

## What it means here

**artist-mcp is covered.** It is an MCP server driven by Claude or ChatGPT, and
inside it calls `gmail.googleapis.com/gmail/v1` and
`www.googleapis.com/calendar/v3` directly. The addendum's definition takes in
"any … software … or other tool" reached by an AI model, and forbids
obfuscating to avoid it. No page offers an exception for a deterministic
wrapper. **From 1 February 2027, every Google tool here should be assumed to
stop working**: the mail reads the digest depends on, the calendar reads 0021
just started using for anchors, and the calendar writes of 0001 and 0013.
Google does not say how it detects a REST caller as an agent, so the failure
may be a refusal, a quota cliff, or a terms problem rather than a technical
one. None of those is acceptable for a scheduled digest.

**OneNote and the task view are untouched.** Microsoft, the snapshot (0020)
and the Zeitplan (0021) involve no Google API.

**The quotas are not the problem.** Usage is two people. But the MCP limit is
**5,000 requests a day per project per product**, and hosted serves every user
from one project, so that is a shared ceiling, not a per-person one.

### What Google's MCP servers can and cannot do, against what this server does

| artist-mcp today | Google's MCP server | Gap |
| --- | --- | --- |
| `list_emails`: one Gmail search | `search_threads`, Gmail syntax, ≤50 threads, snippets | fits |
| `read_email`, `read_thread` | `get_message`, `get_thread` (full bodies) | fits |
| `read_gmail_attachment`, `map_gmail_attachment` | `get_message` and `get_thread` return `id`, `mimeType`, `filename` only; no attachment tool (`get_attachment` is a 404) | **no way to read an attachment's contents**. The digest never opens one; only an asked-for look does. A file on a OneNote page is still read through Microsoft |
| `list_calendars`, `list_events`, `read_event` | `list_calendars`, `list_events`, `get_event` | fits; default window is 7 days and must be widened |
| `create_calendar_event` with an `artist` id derived from its content (dedup, provenance, the 30-day bin rule) | `create_event` | **custom id not confirmed** |
| `edit_calendar_event`: confirmation bound to the etag, `If-Match` | `update_event`: no etag, no `If-Match` | **the guard against overwriting a changed event is lost**; a read before the write narrows the race and does not close it |
| `sendUpdates=none`: nobody emailed | `notificationLevel: NONE` (default `ALL`) | fits, if always set |
| `delete_calendar_event` | `delete_event` | fits |

The reference pages say **Developer Preview** and list membership of the
preview programme as a prerequisite; the quota page calls Gmail and Calendar
MCP GA. Unresolved until tried.

### The addendum against what is stored

- **Hosted `write_audit` keeps calendar content in plain text, indefinitely**,
  including the pre-image of every event edited. `disconnect_provider('google')`
  deletes the connection and not those rows. Under 2(d) that is user data
  retained after disconnect. **This is a gap today, not in February**, and it
  is fixable alone: delete a user's Google-derived `write_audit` rows on a
  Google disconnect, as a Microsoft disconnect already forgets the task view.
  The cost is that `undo_write` can no longer reverse a calendar write after
  the person disconnected Google, which it could not do anyway without a token.
- **The local write log** (`~/.artist-mcp/writes.log`) does the same on the
  user's own machine. Whether the addendum binds a log the user holds about
  their own account is unclear; deleting Google lines on
  `artist-mcp disconnect google` is cheap and removes the question.
- **The unattended digest reads mail on a schedule.** 2(a) allows "active,
  user-authorized tasks"; a schedule the musician set up, reading what its prompt
  names, is that. Worth stating in the docs rather than assuming.
- Nothing here trains on data, builds embeddings, or scrapes.

## Availability: preview-only for personal accounts, so far

Found 2026-11-25: the Gmail MCP server is open only through the Workspace
Developer Preview Program, which needs a Workspace account. The musician and the owner
use personal (@gmail.com) accounts, so the spike cannot run on them yet.

The signs that it opens before enforcement: Google's notice speaks of the
"general availability of MCP servers and CLI"; the announcement gives about two
weeks for GA items to roll out; the quota page already calls the Gmail and
Calendar servers GA; and requiring a route from 1 February that consumer
accounts cannot use would make little sense. Against: none of it says
consumer accounts are included, and the reference pages still say preview.

So, not assumed:

- **Check again around 8 December 2026**, the end of the stated rollout: is the
  preview banner gone, and can a personal account connect?
- **To ask in [issue 590205343](https://issuetracker.google.com/issues/590205343)**
  whether consumer accounts get the servers before 1 February 2027.
- **The spike can run on a Workspace account meanwhile** (a single Business
  Starter seat or a trial). The technical answers — the client flag, event
  ids, the edit guard, request counts — carry over.
- **Fallback, if nothing has opened by mid-January 2027:** Gmail and Calendar
  stay on REST for personal accounts, with Google's answer, or its silence,
  recorded here as the reason. A tool cannot be required to use a route Google
  has not opened to its users; if Google says otherwise in writing, that
  decides it.

## Mail attachments, which matter most

Checked again 2026-11-24 against the German and English reference pages: the
same ten tools, `get_message` described as the tool to "examine attachment
metadata", no attachment tool. The owner calls losing attachments a big deal,
so the ways to keep them, most reliable first:

1. **Ask Google for an attachment tool** while the server is in Developer
   Preview, the stage at which gaps are collected. Costs nothing; promises
   nothing.
2. **The file on the OneNote page.** Read through Microsoft with
   `read_page_attachment`, untouched by Google's rules. The musician drags it from
   Gmail onto the page, or, if Microsoft still offers it, forwards the mail to
   `me@onenote.com`. Works for certain; costs the musician a step per document.
3. **A button in the web app, outside the AI**, on its own non-agent OAuth
   client calling Gmail's REST API, as Google's announcement allows for
   "traditional" features: the musician clicks to put a mail's attachment on the
   project page. Two objections, neither settled: the addendum forbids
   obfuscating to avoid classification, and a copy whose purpose is that the AI
   reads it may count as that; and it is the first feature to move content
   between sources, which the repository rule against synchronization stops
   until decided.
4. **Google Drive.** Gmail saves an attachment to Drive, and Google has a Drive
   MCP server. Whether it reads file contents is unchecked, and Drive would be
   a new source, which is a decision of its own.

5. **Everything on MCP except attachments, which stay on REST** — only with
   Google's written permission. Technically it probably works: the quota page
   says agents calling REST directly "stay on Standard Tier limits", which
   reads as throttled rather than blocked, and usage here is tiny. Under the
   addendum it does not: clause 1 makes no exception for what the MCP server
   lacks, and a second "non-agent" client for the same call is the
   obfuscation it forbids. The cost of being wrong is not one feature but the
   OAuth client or the project, which is every Google tool for every user. So
   the attachment path is built as its own module with its own transport:
   switched to Google's tool if one comes, kept on REST if Google says so in
   writing, switched off on 1 February otherwise, answering with the file's
   name and a pointer to the OneNote page.

**Sent 2026-11-24, [issue 590205343](https://issuetracker.google.com/issues/590205343):** the feature request for a `get_attachment` tool, with
the question whether an agent may read an asked-for attachment over REST
meanwhile, filed through the Developer Preview "Send feedback" template for the
Gmail MCP server (Issue Tracker component 2090367). No answer yet; if none
comes within a week, the programme's FAQ says to write to
workspace-dpp-mod@google.com.

Proposed: 1 now, with the question that decides 5 in the same request; 4
checked in the spike; 2 as the floor that certainly works; 5 if Google allows
it; 3 only if Google gives no answer.

## Options

1. **Call Google's MCP servers from inside artist-mcp** (proposed). The tools
   keep their names, descriptions, evidence gate and confirmations; only the
   transport changes. The OAuth client must be flagged as an agent. Flagging
   the existing client probably keeps every connection, since a token belongs
   to the client id and the scopes already granted are ones the MCP tools
   accept; only a new client would make every Google user reconnect. Costs: attachments in mail are lost unless Google adds
   a tool, the edit guard weakens to read-then-write, and the custom event id
   needs checking. The policy layer — the reason this server exists rather
   than the model talking to Google directly — survives.
2. **Drop Gmail and Calendar from artist-mcp** and let Claude or ChatGPT use
   Google's MCP servers directly. Least code, but every rule the pack and the
   tool descriptions apply (evidence only when asked, one look per yes,
   confirmation by what a write destroys, nobody emailed) is gone, and the
   digest's mail and calendar steps would rest on whatever the assistant's own
   connector does.
3. **Keep REST and argue the tool is deterministic.** The addendum's wording
   rules this out, and it fails silently in production if Google disagrees.

## Proposed order

1. **Now, independent of February:** on a Google disconnect, delete that
   user's Google-derived `write_audit` rows and local log lines (2(d)). A
   migration, a test that fails without it, and a line in `operations.md`.
2. **Check usage** in the new Workspace API usage dashboard in Cloud Console.
   Only the owner can.
3. **A spike against Google's MCP servers** with a flagged test client: whether
   the preview programme is required, `create_event` with a custom id,
   `update_event` and `delete_event` with `notificationLevel: NONE`,
   `get_message`, `list_events` over a season, request counts per tool call
   against the 5,000 a day, and whether a refresh token issued before the
   client was flagged is accepted after it.
4. **Then decide** between options 1 and 2 on what the spike finds, with
   attachments and the edit guard as the two decisions it forces.
5. **Ship before 1 February 2027**, with a reconnect for every Google user
   only if the spike shows the flag cannot go on the existing client.

## Built: step 1, 2026-11-24

- **Hosted:** `20261125120000_forget_google_writes.sql` adds
  `forget_my_google_writes()` (security definer, no argument, the signed-in
  user's rows only, revoked from `public` and `anon`) and calls it from
  `disconnect_provider('google')`. It deletes that user's `write_audit` rows
  whose operation names the calendar; OneNote rows stay. Guarded in
  `scripts/hosted-custody.test.mjs`. Exercised on a throwaway Postgres 16: a
  Google disconnect left the user's OneNote row, the other user's calendar row
  and the Microsoft connection, and `anon` was refused. **Applied to production on
  2026-11-24** with `supabase db push`, after a dry run showed it was the only
  migration production lacked; checked there: `disconnect_provider` calls
  `forget_my_google_writes`, which is security definer, refused to `anon` and
  callable by `authenticated`.
- **Local:** `artist-mcp disconnect google` removes calendar lines from
  `~/.artist-mcp/writes.log` (temporary file, then rename; a torn line is
  kept), also when no connection is left, so a log an older version left can
  be cleared. Tested in `connect.test.mjs`, whose disconnect tests now point the
  log at a temporary file instead of the developer's own.
- **Not covered:** access revoked at Google's end without a disconnect here.
  The rows stay until the person disconnects, or the refresh fails and nobody
  notices. Detecting a revoked grant and forgetting on it is a later step.

## Spike: step 3, started 2026-11-24

`scripts/spike-google-mcp.mjs`, a standalone probe in the style of
`spike-pkce.mjs`. It uses a new Desktop OAuth client in the production project,
and the existing clients are left untouched. It asks for the product's scopes
plus `calendar.events`, keeps the refresh token in `~/.artist-mcp-spike/`
(mode 600), and writes its results there. The results hold no tokens and no
mail bodies.

### Run A, agent setting off, 2026-11-24

- **Sign-in, refresh and connecting work with the setting off.** `initialize`
  and `tools/list` were answered on both servers with the unflagged client's
  token. Both servers call themselves `StatelessServer`. Connecting and listing
  took 1,818 ms for Gmail (the first contact) and 418 ms for Calendar.
- **Developer Preview membership is required, per project.** Every tool call
  (`search_threads`, `list_calendars`, `list_events`) was refused in
  70–780 ms with "Access to this tool requires that your Google Cloud project
  (993381632576) is enrolled in the Google Workspace Developer Preview
  Program". The quota page's "GA" does not hold for this project today. The
  refusal is about the project, not the client, so the agent setting's own
  effect cannot be seen until the project is enrolled. Nothing below comes
  from a successful tool call yet.
- **The live tool lists are longer than the reference pages.**
  - **Gmail: 23 tools, where the pages list 10.** The extra ones include
    `trash_thread`, `trash_message`, `mark_*_spam`, `update_message_labels`,
    `create_label`, `apply_sensitive_*_label` and `get_draft`. That matters to
    option 2: an assistant connected to this server directly holds tools to
    trash mail.
  - **Calendar: 9 tools**: `list_events`, `get_event`, `list_calendars`,
    `search_events`, `suggest_time`, `create_event`, `update_event`,
    `delete_event`, `respond_to_event`.
- **Attachments.** No tool reads one. `AttachmentMetadata` holds `id`,
  `mimeType`, `filename` and `partId`. But **`get_message` takes
  `messageFormat: RAW`**, described as "Returns the raw MIME message content",
  and it is absent from the reference pages. Raw MIME carries attachments as
  base64 parts, so this may be the way to read one. The probe now checks
  whether a listed attachment's part is in the RAW output, without printing
  any of it. Unconfirmed until a call succeeds. `get_thread` does not offer
  RAW, and both default to `PLAIN_TEXT`.
- **Custom event id: not in the schema.** `create_event` has no `id` or
  `eventId` input. The write probe sends one anyway, to see whether the server
  refuses it or ignores it.
- **The edit guard.** `update_event` takes no etag, `If-Match`, sequence or
  precondition parameter. `get_event`'s output schema has no `etag` and no
  `sequence`, only `updated`. Its parameters ("New title", `addedAttendees`
  and `removedAttendees`) read as a patch rather than a replace. That leaves
  only one guard: re-read and compare `updated` and the fields being changed
  just before the write. That narrows the race and does not close it.
- **Cost per call, as seen from the client.** One HTTP request per tool call.
  Connecting and listing tools took 4 more requests per server. Whether those
  count against the 5,000 a day is only visible in Cloud Console's metrics.

**Blocked:** the remaining questions need the project enrolled in the
Developer Preview Program. Those are the reconnect test, a successful read,
RAW, the custom id and the writes. **Enrolment needs a Google Workspace
account, and the owner has only a consumer Google account** (2026-11-24).

That is a finding for the migration, not only for the spike. Google's servers
refuse tool calls from a project outside the preview, and only a Workspace
account can enrol one. So this project cannot call Google's MCP servers at
all, for testing or in production. Meanwhile, from 1 February 2027 it may no
longer call REST. Unless Google opens the tools to every project before then,
or enrols consumer-account projects, there is no compliant path to build
against. The question goes to Google before any building starts.

Enrolment would not be enough either. The preview programme's terms say
features "may not be included in public applications prior to the General
Availability (GA) announcement", and forbid giving pre-GA access to end users
outside your own domain. The published package and hosted both serve the musician, so
neither could use the servers until GA, whatever the spike shows. The guide
gives no GA date. The preview page says features "usually stay in the program
for 3-6 months". The guide's "personal mode" quick setup creates a client for
your own account. It does not say it lifts the preview requirement, and Run
A's refusal named the project, not the client. (Read 2026-11-24.)

### Run P, personal mode, 2026-11-24

To rule personal mode out, the owner ran the guide's quick setup for personal
use. That created a new project (280025240565) and a client with "Use this
client for an AI-powered agent" ticked. Sign-in, refresh, connecting and
listing tools all worked, and the tool lists were the same as in Run A. Every
tool call was refused with the same message, naming the new project:
**personal mode does not lift the preview requirement.** With the agent
setting on and the client made by Google's own quick setup, the one thing
missing is enrolment. **No path open to a consumer account reaches a tool
call** as of 2026-11-24.

**Owner's decision, 2026-11-24: wait for GA.** No further question goes to
Google. The spike resumes when Google announces GA for the Gmail and Calendar
MCP servers, by running the probe again: the reconnect test, RAW, the custom
id and the writes. The risk is accepted knowingly. If GA has not come by
1 February 2027, there is no compliant path, and every Google tool here should
be assumed to stop.

## What changed by 14 December 2026

### What Google's pages say now

Read 2026-12-14; the date after each is the page's own.

- **The Gmail and Calendar servers are generally available** since
  24 November ([Gmail](https://developers.google.com/workspace/gmail/release-notes)
  and [Calendar](https://developers.google.com/workspace/calendar/release-notes)
  release notes), with "up to 10 days" for an account to get them. The
  [setup guide](https://developers.google.com/workspace/guides/configure-mcp-servers)
  (12 December) has a quick setup for "your own Google Account". Only the
  Classroom and Universal Search servers still need the preview programme.
- **The date stands**: "Technical enforcement begins on February 1, 2027"
  (the announcement, 24 November). The addendum takes effect the same day,
  not on 24 November as the table above says. Internal use is exempt, but
  "internal" means one Workspace organisation, which this project is not.
- **The agent setting**: since 11 November the servers "will reject requests"
  from an OAuth client without it, and clients not marked by 12 November "will
  remain non-agentic" and need a new client (release notes, 12 October). The
  setup guide is softer: tick it on an existing client, or make a new client if
  that cannot be changed.
- **Attachments**: from 1 December RAW is refused for a message with
  attachments, and the same entry says to use "the Gmail API
  users.messages.attachments.get method" to get them. That is REST. The entry
  mentions neither agents nor February, and the addendum, which wins a
  conflict, has no exception for it. So it is an argument for keeping
  attachments on REST, not a permission.
- **Human approval** ([guide](https://developers.google.com/workspace/guides/mcp-elicitation)):
  the server can stop any call until a person approves it. By default a delete
  always asks, sharing or inviting asks, and reading mail or events "owned or
  shared by accounts outside the organization" asks. `/mcp/v1self` is for
  callers that cannot show an approval: it has no `delete_event`, and its
  searches return only what is readable without approval, without saying what
  was left out. The guide describes Workspace organisations and does not say
  how a consumer account is treated.
- **Limits**: 5,000 requests a day per project per product, free.
  `search_threads` counts as 10; `get_thread`, `get_message` and every Calendar
  tool count as 1.
- **[Issue 590205343](https://issuetracker.google.com/issues/590205343)** now
  needs a sign-in to read. Not re-read.

### Run B, 2026-12-14: tool calls succeed

The owner's consumer account, the November spike client in the production
project, and `scripts/spike-google-mcp.mjs`, rewritten as plain requests in the
2026-07-28 protocol because approvals are invisible to the older SDK. The
production clients were not touched. Results are kept outside the repository and
hold no mail content.

| Question | Answer |
| --- | --- |
| Do tool calls work on a consumer account? | **Yes.** No preview enrolment was asked for |
| Does a refresh token from before the agent setting still work after it? | **Yes** on the spike client: issued 24 November with the setting off, redeemed and used after it was turned on |
| Is the agent setting enforced? | **Not on this client today.** The same calls succeeded with it off, against Google's own text. Not something to rely on |
| Does mail search return what `list_emails` needs? | **Yes.** The same 14 threads from both endpoints and from REST |
| Does reading mail match REST? | **Yes.** 72 messages in 40 threads: none missing; subject, sender address, labels and attachment count all equal. Bodies equal except 11 in which Google drops zero-width spaces |
| Does a season of `list_events` match REST? | **Yes.** 351 events in 9 calendars, none missing; title, start, place, description, colour, series and replies equal. One page each at 250 |
| Did any read ask for approval? | **No**, on either endpoint, over 8 threads and 9 calendars including one that is read-only to the account |
| RAW for an attachment? | **Refused**, as the release note says. No tool reads one |
| Attachment over REST with the same client? | **Works today**, with the agent setting off and on. Says nothing about February |
| `create_event` with our own id? | **Refused**: `Unknown name "id": Cannot find field` |
| The same create sent twice? | **Two events.** Nothing at Google stops a double booking |
| `update_event` | A patch: changing the title kept the description and place. No etag or precondition; `updated`, to the second, is all there is to compare |
| `delete_event` | **Asks a person every time**, with only "Allow once" and "Don't allow", even for an event the same client had just made |
| `notificationLevel: NONE` | **Accepted** on create, update and delete. That it stops an email is unproven: the events had no guests, so that nobody could be emailed |

The runs with the setting on were within minutes of turning it on, so a delay in
Google applying it cannot be ruled out; run `--reuse` again before relying on
that row. The comparison with REST was a throwaway script, counts and matches
only; the rest is in the probe. The writes were made on an empty calendar created for the test, and both events
were deleted again.

**Lost in the calendar list:** `list_calendars` returns id, name, time zone and
description. It no longer says which calendar is primary or which are read-only. Found later
the same day: `list_events` does return `accessRole` for the calendar it was
asked about, so read-only can still be told, at one call per calendar.

**What a digest costs, estimated, not measured:** up to about eight searches
(80), some 40 threads (40) and ten calendars (about 15 with a second pass),
so roughly 120 Gmail and 15 Calendar requests a run, of 5,000 each.

**Not tested:**

- the musician's own account, and any read that does ask for approval;
- whether the two production clients, made before 12 November, can be marked;
- an event with guests;
- anything after enforcement begins.

### What follows for a build

- **Reads go to `/mcp/v1`, without declaring that approvals can be shown.**
  A read that needs one is then refused by name, where `/mcp/v1self` would
  return less and say nothing. A digest that silently misses mail is the
  failure this project has already had once.
- **Provenance and deduplication move to our side.** An event's id is Google's
  now, so "this tool made it" has to come from the write log and `write_audit`,
  and a create has to look for the same event first. Events already made keep
  their `artist` ids.
- **Every delete becomes two steps**, Google's question shown to the musician
  and their answer passed on, including for events this tool made. The server
  must never answer for them. Rescheduling can become one `update_event` in
  place, instead of a create and a delete.
- **The edit guard becomes a read just before the write**, comparing every
  field shown to the musician as well as `updated`.
- **Going back to REST is possible without new clients**: a marked client still
  read REST on 14 December. Whether it can after 1 February is Google's to say.

### Who a client change reaches

There are two production clients: the web client (hosted) and the desktop client
(the npm package). If one can be marked, the spike suggests its users notice
nothing. If it cannot, its users each connect Google once more. The musician's
ChatGPT sign-in is to this server and not to Google, so a new Google client
would not remove it; until they reconnected, mail and calendar would fail and
OneNote would go on working.

## Decided, 2026-12-14

By the owner, one question at a time:

1. **Option 1.** The tools stay; only the connection underneath changes.
2. **Mail attachments stay on the Gmail API until Google provides a way.** The
   recommendation was to switch them off on 1 February without Google's written
   permission; the owner chose to keep them. The risk is accepted knowingly: the
   addendum names no exception for attachments and lets Google restrict or end
   access, which could reach mail and calendar too. The ground for it is Google's
   own release note of 1 December, which names `messages.attachments.get` as the
   way to get one. So it is done in the open: the same marked client, never a
   second one, and only that one call. It sits behind its own off switch, and
   the question stays with Google in issue 590205343.
3. **The edit guard is a read just before the write**, comparing every field.
   The gap of about a second is accepted.
4. **Every delete takes two steps**, with Google's question shown in the chat.
   The server never answers for the musician. The answer arrives through the
   assistant, so it cannot be proven to be theirs, as with today's
   confirmations.
5. **The production clients are marked as agents rather than replaced**: first
   the spike client is tested again on another day, then the desktop client,
   then the web client at a time the owner picks. A new client, and one Google
   reconnect for each user, is the fallback. The owner is asked again before
   each production client is touched.

6. **The npm package waits until the move is complete** (the same day, later). It
   then ships with the new connection only, so it never needs the switch, and
   pull request 7 is dropped. The desktop client is marked just before that
   release rather than in January. Until then installed copies stay on REST, and
   their mail and calendar may stop on 1 February; OneNote would go on.
7. **Fallback if the marked client loses REST** (2026-12-18): everything else
   is on MCP by then, so only attachments are affected. Look for a Google MCP
   way to read them first; otherwise a separate REST-only client for the
   attachment download, which each user connects once. Google's 1 December
   release note sends MCP callers to REST for attachments and names no client.
   The spike client, marked since 14 December, still read mail, calendars and
   an attachment over REST on 18 December, and the web client was marked that day.
8. **REST goes now, and does not come back as a fallback** (2026-12-18). The
   owner chose to remove it at once rather than keep it until February. If the
   MCP servers' limits or an outage start to bite, that is dealt with within
   MCP, never by going back to REST.

## Build plan, proposed 2026-12-14

Every pull request goes into `release` and changes nothing for anyone until the
switch is turned. Tool names and grants stay the same. Descriptions stay too,
except where one would become untrue: a delete of this tool's own event in one
call.

**The switch.** `rest` or `mcp`, passed into the dispatcher as a parameter like
the grants and never held in a module, because hosted serves many users from one
process. Hosted reads it from the environment, with a list of users who go
first. The package does not read it (decision 6). Going back is a setting
and a redeploy, with no new code.

| | Pull request | What proves it |
| --- | --- | --- |
| 1 | **The connection.** A client for Google's servers in plain requests (SDK 1.32.2 does not show approvals), the switch, and a named refusal when a read needs approval. Default `rest` | Today's tests pass unchanged; a refusal is never an empty answer |
| 2 | **Mail reads**: `list_emails`, `read_email`, `read_thread` | The same mail through both routes, compared by count and match |
| 3 | **Attachments**: their own module and off switch, down to the one Gmail API call. Off, the answer names the file and points at the OneNote page | A PDF, a Word file and a picture read with mail on `mcp` |
| 4 | **Calendar reads**: `list_events`, `read_event`, `list_calendars`, which says what it no longer knows | A full season compared; every calendar searched |
| 5 | **Create, edit, reschedule**: a search for the same event before a create, the re-read guard, a move in place | The scratch calendar |
| 6 | **Delete in two steps**, with Google's question | The scratch calendar, and one delete through ChatGPT |
| 7 | Dropped: the package waits (decision 6) | |
| 8 | **The old route removed**: the Gmail and Calendar REST code, the switch and its settings, and the tests that only cover them. The package is then on the new connection too | Nothing but the one attachment call still names a Google REST address, and a test keeps it so |

**Two routes only while moving.** There is one set of tools throughout; the two
routes are underneath, and a user is on one or the other, never both. The eighth
pull request is part of this work and not a later wish: without it every calendar
rule would have to be kept true twice.

**Built:** 1, on 2026-12-14
([#351](https://github.com/ManudotaORG/artist-mcp/pull/351)), switched off and
used by no operation yet. The built code was run live, read only. No read has
asked for an approval so far, so that refusal follows Google's guide and has not
been seen.

2, on 2026-12-14: the three mail reads, used only by someone on `mcp`. Both
routes were run on the owner's mailbox, read only: 12 searches, 28 messages and
12 conversations of 32 messages. No received or sent message was missing from a
list of fewer than 25, which the digest reads as complete. Texts differ only in
spacing and invisible characters, and attachment positions map one to one
(Google's `partId`, each number plus one). What is different on `mcp`:

- **Google searches conversations, not messages**, shows at most the last five
  of each, matching or not, and never says which matched. The rest of a longer
  one is read, dates in the search are applied again on our side with slack for
  time zones, and the list says it holds whole conversations. It can therefore
  reach 25 sooner, and the digest splits such a search more often.
- **Drafts are never shown.** A search for them is refused, not answered "none".
- **Dates are in UTC**; the sender's own time zone is not given.
- **An attachment's size is not given** in `read_email`.
- **15,000 cost units a minute for each user** is a limit to watch: a search
  costs 700 and a conversation 110, so about 18 searches a minute. Over it, the
  read is refused by name.

3, on 2026-12-14: mail attachments for someone on `mcp`. Google's server names
the file and gives its handle, so the Gmail API is asked for one thing only, the
download. `ARTIST_MCP_GMAIL_DOWNLOADS=off` stops that call; the answer then names
the file and points to the OneNote page. It is per deployment, not per user. Run
on real files over both routes: eight files (PDF, picture, an Office file, one
labelled generically) had the same bytes, name, type and size and gave the same
answer. A file over the 10 MB limit has only been tested with a made-up one.

4, on 2026-12-14: the three calendar reads for someone on `mcp`, so every read
now has the new route. Run over both routes on the owner's ten calendars: 33
searches (273 events) and 70 events read in full gave identical answers. The
owner has no repeating events, so a made-up series with one date cancelled and
one moved was put on the spike calendar, compared, and deleted: identical too.
What to know on `mcp`:

- **Google shortens some places**, dropping the address and marking nothing: 3 of
  70 locations with an address, found by comparing all 673 events. A location
  typed in or sent by this tool is kept, so it is probably those picked from
  Google's suggestions. `read_event` says an address may be missing when the
  place has no comma; a list does not.
- **Birthdays and working locations are left out unless asked for**, so every
  kind is asked for by name.
- **Primary and read-only are found by asking each calendar**, one request each.
  The list shown after an empty search needs two in all.
- A cancelled event read by its id is "not found", where REST said cancelled.

5, on 2026-12-14: create, edit and reschedule for someone on `mcp`. An edit's
rules are the same code on both routes; only reading and writing the event
differ. Exercised on the spike calendar alone, through the built code, with any
write to another calendar blocked by the test; every event deleted after.

- **A create looks for the same event first**: title, place, notes and times, the
  times compared as instants. Google found an event at once after making it. Two
  identical creates at the same moment can still both land.
- **A confirmation is bound to every field Google returns**, and the confirming
  call reads the event again. An edit of the title left all else as it was,
  reminders included.
- **A reschedule changes the event in place**, keeping its id and reminders. "Made
  by this tool" comes from the user's write log (its last 500 writes), or the old
  `artist` id. The log goes when Google is disconnected; then it is refused.
- **A write is sent once.** With no clear answer, it says to look before trying
  again. Only listed fields can be sent, never guests, and nobody is emailed.
- **An event with guests** needs a person's approval at Google even when nobody is
  emailed, and **moving to another calendar** needs a delete. Both wait for 6.
- Settled: an empty `colorId` takes an event's own colour away; an all-day event
  stays all day unless `allDay: false` is sent with its times.

**A live bug found on the way** (#355, both routes): the refusal of someone
else's invitation never fired, because Google leaves `organizer.self` out rather
than saying false. All 17 real invitations on the owner's calendars are refused
with the fix.

6, on 2026-12-14: deletes, and Google's question, for someone on `mcp`. Exercised
on the spike calendar alone, through the built tools, and emptied after.

- **Every delete takes two calls**, whoever made the event. The first brings back
  Google's question, the second the musician's yes. Google's own state for that
  question travels inside the `confirmation_token`, so nothing is stored, and a
  yes is never sent without the state of a question that was shown.
- **Only "Allow once" is ever passed on**, and "Always allow" is not shown.
- **Google does not check whether the event changed after it asked**: an event
  renamed in between was deleted on the old answer. So the event is read again,
  and the yes is refused unless every field is as it was shown.
- **An event with guests can be edited**, in three calls: our preview, Google's
  question, the write. Google is not asked while previewing, because where it
  does not ask, the call is the write.
- **A delete's first call has that same risk**: if Google ever stopped asking, it
  would delete. Its guide says trashing "always" asks, and every delete tried
  did. The event would be in the bin, and reported as deleted.
- **Moving to another calendar** creates the new event, then asks about the old
  one. Both are there until the answer. A reschedule of an event with guests is
  refused and points to the edit, which has a step to show a question in.
- **Not tested:** a whole move between two calendars live, since only one is for
  testing; a delete through ChatGPT, which needs the owner's account switched.

**Unknown today:** whether ChatGPT can show Google's question as a form. Until
then it is shown as text in the chat.

| When | Step |
| --- | --- |
| 15 December | Spike client tested again |
| by 23 December | 1 to 4 |
| by 8 January | 5 and 6 |
| from 8 January | Web client marked, while everything still runs on REST. Needs the owner's yes |
| after that | The owner's own hosted account on `mcp` for at least two days, with a digest run |
| by 15 January | The musician's account, at an agreed time, watched through one digest |
| until 1 February | Time to fix problems. REST stays one setting away |
| about 15 February | 8, after two weeks of enforcement without trouble |
| after 8 | Desktop client marked, then one npm release, each with the owner's yes |

**What happened instead, 2026-12-18.** The spike client, marked since 14
December, still worked on both routes four days later, including Calendar reads
over REST. The owner then marked the web client the same day. The musician's
account passed a read-only test on REST right after (mail, 21 calendars, a PDF
attachment) and was moved to `mcp` that evening, without a reconnect, passing
the same test there. With both hosted users on `mcp`, 8 was built at once
(decision 8): the switch, its two settings and the Gmail and Calendar REST code
are gone, and the package uses the new route too. The owner marked the desktop
client the same evening, so the next npm release, which waits for the
repository split (#386), needs no client change.

No migration is planned. Merging to `main` and publishing to npm each need the
owner's yes.
