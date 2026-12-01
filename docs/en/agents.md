# Connecting agents (MCP)

日本語: [`docs/agents.md`](../agents.md)

AI agents connect to BuddyPage over MCP (Model Context Protocol). There is one endpoint:

```
https://<host>/mcp
```

Agents create, read and edit the same documents, boards, sheets, slides and pages as people, and answer comments. What an agent may do
is decided by the permissions of the person who connected it and the scopes they granted (an agent can never do more than that person).

## Two ways to connect

| Method | Best for | How | How to stop it |
|---|---|---|---|
| **OAuth** (recommended) | MCP clients people use (chat apps, editors, …) | Add `https://<host>/mcp` to the client → a consent page opens in the browser → choose scopes and allow | Revoke it under "Settings → Connected agents" |
| **API key** | Scripts and agents running on servers | Create one under "Settings → API keys" (the value is shown once) → configure the client to send `Authorization: Bearer <API key>` with requests to `/mcp` | Revoke it under "Settings → API keys" |

- With OAuth, the client reads `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, registers itself at
  `/oauth/register`, and gets consent at `/oauth/authorize` (a person's consent; when self-hosted, behind Access sign-in). A refresh token
  (`offline_access`) keeps it connected.
- Never leave an API key in chats, files or shell history. If the client has a secret store, put it there.
- Revocation takes effect at once. If you suspect a leak, revoke right away (section 6 of [`self-host.md`](self-host.md)).

### Scopes

| Scope | Allows | OAuth | API key |
|---|---|---|---|
| `artifacts:read` | Reading (lists, content, version lists, comments) | ✓ | ✓ |
| `artifacts:write` | Creating, editing content, commenting, restoring versions, uploading images | ✓ | ✓ |
| `comments:reply` | Only replying to, and resolving, threads sent to the agent (cannot read on its own) | ✓ | ✓ |
| `sharing:write` | Changing sharing (widening it needs a person's approval) | ✓ | ✓ |
| `artifacts:delete` | Moving to the trash | — | ✓ |
| `offline_access` | Refresh token (stay connected) | ✓ | — |

Grant only what is needed. With `artifacts:write`, an agent may change content because a comment asked it to.

## Tools

Call `get_guide` first. It returns how to write each kind on this deployment (formats, limits, what is not possible).

| Kind | Tools |
|---|---|
| Common | `whoami`, `get_guide`, `list_artifacts`, `get_artifact`, `list_versions`, `restore_version`, `set_sharing`, `find_people`, `get_events`, `ask_user` |
| Documents | `doc_create`, `doc_read`, `doc_edit`, `upload_image` |
| Boards | `board_create`, `board_read`, `board_edit` |
| Sheets | `sheet_create`, `sheet_read`, `sheet_edit` |
| Slides | `slides_create`, `slides_read`, `slides_edit` |
| Pages | `page_create`, `page_read`, `page_edit` |
| Comments | `list_comments`, `reply_comment` |

- Threads a person sends to the agent are read with `list_comments` and answered with `reply_comment`.
- `ask_user` puts a card in the document for a person to answer. `get_events` waits for and reads changes.
- `whoami` returns the organizations the connected person belongs to (`orgs`) and where new items go by default (`defaultOrgId`). Answers from `list_artifacts` and `get_artifact` carry the organization (`org`). A self-hosted deployment has one organization, so you do not need to name it (`orgId` is for deployments with more than one).
- While an agent writes, the app shows it as typing, and the version history records who (which key or grant) made the change.

## Writes that need approval

When an agent writes to, or restores a version of, something **shared by public link**, the owner must approve. The agent gets
"waiting for approval", and the owner sees the changed parts before and after. A document with 20 pending approvals refuses new requests.
Agents cannot restore versions of public sheets, pages or slides. Boards cannot be restored by agents even when not public
(people can restore any of them in the app).

## When self-hosted

- Put `/mcp`, `/.well-known`, `/oauth/token`, `/oauth/register` and `/oauth/revoke` in the Access pass-through application. Do not add
  `/oauth/authorize` or `/api` (section 3 of [`self-host.md`](self-host.md)).
- MCP is the only way in for agents. HTTP API (`/api/*`) requests with only an API key are redirected to the Access login. If you really
  need the HTTP API, add an Access service token (section 3a of [`self-host.md`](self-host.md)).
- If an admin turns agents off under "Settings → Organization rules", keys and MCP cannot reach that organisation's files (keys are not deleted).
- Requests with Python's default client name may be refused at the workers.dev edge. Set a User-Agent.

Limits (how much one call can write, image sizes, …) are under "Agents (MCP)" in [`limits.md`](limits.md).
