<!-- i18n: source=docs/agents.md sha256=9bfb63e7a946 machine=no -->
# Connecting agents (MCP)

日本語: [`docs/agents.md`](../agents.md)

AI agents connect to BuddyPage over MCP (Model Context Protocol). There is one endpoint:

```
https://<host>/mcp
```

Agents create, read and edit the same documents, boards, sheets, slides and pages as people, and answer comments. What an agent may do
is decided by the permissions of the person who connected it and the scopes they granted (an agent can never do more than that person).

## Connect (just add the URL)

MCP clients that people use, such as chat apps and editors, connect by adding the URL and allowing it in a browser (OAuth).
You do not need to create a key.

1. Add `https://<host>/mcp` to the client's MCP connections.
2. When a browser window opens, sign in, choose what to allow, and press "Allow".
3. Ask the agent (for example, "Turn the November meeting notes into a document").

- Copy the URL exactly as the app shows it ("Settings → Connect an agent", or "Create from an agent" in the list) with the "Copy" button.
  Do not add a trailing `/` or change the host name (some clients require the URL you enter to match the server's advertised URL exactly).
- If you start in a browser that is not signed in, you come back to the same consent page after signing in (checked on 2026-12-03 on
  a staging deployment with Access, as when self-hosted).
- How it works: after a 401 from `/mcp`, the client reads `/.well-known/oauth-protected-resource` and
  `/.well-known/oauth-authorization-server`, registers itself at `/oauth/register`, and gets consent at `/oauth/authorize` (a person's
  consent; when self-hosted, behind Access sign-in).

### Steps for each client

The URL is always `https://<host>/mcp`, with no trailing slash. After adding it, sign in and allow it in your browser. Names in a client's
screens can change when the client is updated.

**Claude Code**

```sh
claude mcp add --transport http buddypage https://<host>/mcp
```

Then open `/mcp` in Claude Code, choose `buddypage` and go on to allow it.

**Claude (claude.ai and the desktop app)**

In the left menu, open "Plugins" (プラグイン) → "Add" (追加) → "Add custom connector" (カスタムコネクタを追加), enter the URL and continue.
Check the name, add it, and allow it in your browser (checked on claude.ai on 2026-12-18 with the Japanese screens; the English names may differ). Claude's servers make the
connection, so the hostname must be reachable from the internet (a URL on your own machine does not work).

**Codex**

```sh
codex mcp add buddypage --url https://<host>/mcp
codex mcp login buddypage
codex mcp list
```

**Other clients**: any client that can add an MCP server by URL (Streamable HTTP) and supports OAuth connects as described under
"Connect" above. Where nobody can allow access in a browser, use an API key (below).

### Scopes

| Scope | Allows | Connect by URL (OAuth) | API key |
|---|---|---|---|
| `artifacts:read` | Reading (lists, content, version lists, comments) | ✓ | ✓ |
| `artifacts:write` | Creating, editing content, commenting, restoring versions, uploading images | ✓ | ✓ |
| `comments:reply` | Only replying to, and resolving, threads sent to the agent (cannot read on its own) | ✓ | ✓ |
| `sharing:write` | Changing sharing (widening it needs a person's approval) | ✓ | ✓ |
| `artifacts:delete` | Moving to the trash | — | ✓ |
| `offline_access` | Keep access while you are away (refresh token) | ✓ | — |

- Grant only what is needed. With `artifacts:write`, an agent may change content because a comment asked it to.
- The consent page shows the scopes the client asked for. If the client asks for none, only "Read" is shown and no refresh token is issued.
- If a client that can use refresh tokens (such as ChatGPT) does not ask for "Keep access while you are away", the page still shows that box. If you untick it, the connection ends after one hour.
- `sharing:write` (sharing with people outside) starts unticked on the consent page, even when the client asks for it. It is granted only if you tick it; the server grants only the scopes sent from the page.

### How long it lasts

- If you allowed "Keep access while you are away" (`offline_access`): **it lasts for as long as the agent uses it (there is no upper
  limit). It ends after 30 days without use.** Each time the agent refreshes its tokens (every hour, the length of an access token),
  the end moves to 30 days from then. When it ends, connect again the same way (one approval is enough).
- If you leave the agent in a client's settings, a client that connects every time it starts may keep it alive without anyone asking.
  When you stop using it, revoke it as described under "Stop it".
- If you did not: it ends after one hour (this session only). It is not extended.
- While the account is stopped (account deletion pending, or stopped by an administrator), refreshing is refused (the access stays).
  Once the account is back, it works again if it has not ended in the meantime.
- The list under "Settings → Connect an agent" shows when each one was connected, when it ends ("extends with use") and when it was
  last used. One connected for more than 180 days is marked "Connected for 180+ days".

### Stop it

- Press "Revoke" in the list under "Settings → Connect an agent". It takes effect at once.
- **Removing the connection in the client (deleting a connector, removing a server, signing out) may leave the access here in place**
  (some clients do not send a revocation). After removing it there, revoke it here too.
- If you suspect a leak, revoke right away (section 6 of [`self-host.md`](self-host.md)).
- Access has no upper limit, so **if the tokens of a client you no longer use are stolen and kept in use, nothing here stops them.**
  Look at "Last used" and the 180-day mark in the list from time to time. Revoke anything you do not recognise, or anything used
  recently that you have not been using.

## Tools

Call `get_guide` first. It returns how to write each kind on this deployment (formats, limits, what is not possible).

In document Markdown you can use callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), image captions
(`![alt](attachment:ID "Caption")`), image rows (only attachment images in one paragraph; the number on the first line sets the
columns) and images in table cells. `doc_read` returns them in the same form.

| Kind | Tools |
|---|---|
| Common | `whoami`, `get_guide`, `list_artifacts`, `get_artifact`, `list_versions`, `restore_version`, `set_sharing`, `find_people`, `set_star`, `get_events`, `ask_user` |
| Projects | `list_projects`, `project_create`, `move_artifact` |
| Documents | `doc_create`, `doc_read`, `doc_edit`, `upload_image`, `upload_file` |
| Boards | `board_create`, `board_read`, `board_edit` |
| Sheets | `sheet_create`, `sheet_read`, `sheet_edit` |
| Slides | `slides_create`, `slides_read`, `slides_edit` |
| Pages | `page_create`, `page_read`, `page_edit` |
| Comments | `list_comments`, `reply_comment` |

The agent chooses the kind from what you ask for: running text becomes a document; ideas to sort out, flows and timelines go on a whiteboard; something to present becomes slides; a table of numbers to total or sort becomes a sheet; something people operate (a calculator, a dashboard) becomes a page. To be sure, name the kind in your request ("as a whiteboard", "as slides"). If the agent makes the wrong kind, say so and it creates the right one (delete the old one yourself). If an update does not take effect, reconnect the agent or refresh its list of tools in your client.

- Slides are made in HTML (the agent writes each slide in HTML and CSS, and people adjust it in the app). `slides_create` puts HTML first and copies the starter CSS (`starter`: classes such as `.slide`, `.bp-title` and `.bp-cards`), and `get_guide` for `"slides"` returns how to write them and 11 examples (title, section, bullets, two columns, image and text, numbers, chart, table, quote, timeline, blank). After a write, `notices` point out text that is too small, positions past the edge, too much text and slides without notes (nothing is refused). Layout slides (`layout` and slots) still work, and the answer (also one waiting for approval) carries `layout_deprecated`, but they will be changed to HTML and removed later. After that, a layout write is refused with `layout_removed` (nothing is written), and an approval asked for a layout write before then can no longer be used: ask the agent again.
- Threads a person sends to the agent are read with `list_comments` and answered with `reply_comment`.
- `ask_user` puts a card in the document for a person to answer. `get_events` waits for and reads changes.
- `whoami` returns the organizations the connected person belongs to (`orgs`) and where new items go by default (`defaultOrgId`). Answers from `list_artifacts` and `get_artifact` carry the organization (`org`). A self-hosted deployment has one organization, so you do not need to name it (`orgId` is for deployments with more than one).
- While an agent writes, the app shows it as typing. When the writes settle (about 1 minute after the last one), the version history gets a version with the Agent label and who asked which agent. The content from before the agent wrote is kept as a version too, so you can go back. If a person wrote at the same time, their changes are in that version as well.

### Projects and folders

A project is a top-level folder. Some are only for organizing, others are shared with the people you choose. These tools appear only where
projects are `on` (section 7e of [`self-host.md`](self-host.md)); where they are `off`, a call is refused with `projects_off`.

- `list_projects` returns the projects the connected person can see. `hasGuests` means people from outside the organization are in it.
- `project_create` makes a project for organizing only (no approval needed). **Sharing it with people is done by a person in the app.**
- `move_artifact` moves a file into a project or folder (`folderId` `null` moves it to the top). It also needs `metaRev`, the number in
  the answer of `list_artifacts` or `get_artifact`; if the file changed since, read it again. Only files the connected person owns can be
  moved.
- The create tools (`doc_create` and so on) take a `folderId` to choose the place. `list_artifacts` can filter by `projectId` and by
  starred files (`filter: "starred"`; the earlier `"pinned"` still works).
- **Putting something into a shared project from outside needs a person's approval** (everyone in that project will see it). With a
  create tool, the file is created at the top and the answer carries `pendingApproval`. The exception is the place a person chose under
  "Settings → Where agents put new items" (`defaultFolderId` in `whoami`): files go there without approval.

### Uploading files (videos, PDFs and other files)

`upload_file` uploads a file to a document. The type is decided from the first bytes of the file, not from its name. MP4, MOV and
WebM are videos, a PDF can be read in the document, and other files are offered for download. HTML, SVG and programs (`.exe`, `.js`,
`.sh`, …) are refused.

- **Up to 5 MiB**: send the bytes as base64 in `data` (for clients without a shell). The file goes up at once.
- **Larger files (up to 95 MiB; an organization's plan can allow less)**: send `sha256` (the SHA-256 of the file) and `size_bytes`.
  The answer is an upload ticket and a `curl` command. Replace `FILE` with the path of the file and run it (`PUT /mcp/upload`; the
  ticket goes in a header). A ticket works **once, for 30 minutes, only for those bytes and only for that document**. When it is
  used, the agent's access is checked again (it is refused if the key or grant was revoked, the document's sharing was removed, the
  organization turned agents off, or the document is now shared by public link). If the upload fails, call `upload_file` again for a
  new ticket.
- Large images (over the 5 MiB of `upload_image`, up to 10 MiB) can go up the same ticket way. Images can also go to slide decks;
  other files go to documents only.
- Uploading alone changes nothing. Put the `markdown` from the answer (`[name](attachment:ID)`, or `![name](attachment:ID)` for an
  image) alone on its own line with `doc_edit`: it becomes a file block. `doc_read` returns it the same way and adds the type and
  size in `files` (it does not return the bytes).
- People who can see the document see the file name. Information inside the file (where a photo was taken, who made it, …) is not removed.

## Writes that need approval

When an agent writes to, or restores a version of, something **shared by public link**, the owner must approve. The agent gets
"waiting for approval", and the owner sees the changed parts before and after. A document with 20 pending approvals refuses new requests.
Agents cannot restore versions of public sheets, pages or slides. Boards cannot be restored by agents even when not public
(people can restore any of them in the app).

## Advanced: API keys

Keys are for places that cannot allow access in a browser: scripts, agents running on servers, nightly jobs. For clients that people use,
use "Connect (just add the URL)" above.

- Create one under "Settings → API keys (advanced)" (folded when you have no active key; press the heading to open it). Choose a name,
  an expiry (required: 1, 7, 30, 90, 180 or 365 days; 90 by default) and scopes. The value is shown once.
- Use it by sending `Authorization: Bearer <API key>` with requests to `/mcp`.
- Never leave the value in chats, files or shell history. If the client has a secret store, put it there.
- Revoke it under "Settings → API keys". It takes effect at once.
- Only API keys can hold `artifacts:delete` (move to the trash).

## API behaviour that changed in 0.3.0 (folders and projects)

For people whose own code uses the folder API (`/api/folders`) or the `folderId` of files.

1. Deleting an inner folder moves what was in it **one folder up** (it used to go to the top). This is always so inside a shared project;
   for folders that only organize, it is so only when `PROJECTS_MODE` is `on`. On an upgraded deployment that stays `off`, they work as
   before (to the top).
2. A shared project may be missing from the folder list of someone who is not a member of it.
3. Moving a folder across the boundary of a shared project answers `409`.
4. Putting a file into a shared project needs a role in that project that can edit.
5. Changing a shared project or the folders inside it (create, rename, describe, move, delete) answers `403 session_required` to API
   keys and OAuth. A person does it in the app. Projects for organizing only work as before.
6. A file's `folderId` can be an ID that is not in the folder list (the file is in a project you are not a member of). Write your code
   so that an unknown ID does not stop it.
7. Only on deployments with plans: `POST /api/folders` answers `403 limit_reached` on a plan that cannot create folders, and adding to a
   project whose sharing is paused answers `409 project_paused`. Neither happens when self-hosted.

## When self-hosted

- Put `/mcp`, `/.well-known`, `/oauth/token`, `/oauth/register` and `/oauth/revoke` in the Access pass-through application. Do not add
  `/oauth/authorize` or `/api` (section 3 of [`self-host.md`](self-host.md)).
- MCP is the only way in for agents. HTTP API (`/api/*`) requests with only an API key are redirected to the Access login. If you really
  need the HTTP API, add an Access service token (section 3a of [`self-host.md`](self-host.md)).
- The ticket upload path (`/mcp/upload`) is covered by the `/mcp` entry of the pass-through application. Nothing to add.
- If an admin turns agents off under "Settings → Organization rules", keys and MCP cannot reach that organisation's files (keys are not deleted).
- Requests with Python's default client name may be refused at the workers.dev edge. Set a User-Agent.

Limits (how much one call can write, image sizes, …) are under "Agents (MCP)" in [`limits.md`](limits.md).
