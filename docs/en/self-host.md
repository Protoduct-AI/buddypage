<!-- i18n: source=docs/self-host.md sha256=9420a17f2101 machine=no -->
# Self-hosting BuddyPage

This guide puts BuddyPage on your own Cloudflare account, with sign-in protected by Cloudflare Access (the self-hosted edition).
日本語: [`docs/self-host.md`](../self-host.md)

- Run commands from the **repository root** unless a step says otherwise. `<name>` is your deployment name (what you pass to
  `bun run setup --name`).
- The main Worker's config is `packages/api/wrangler.deploy.jsonc`. `bun run setup` writes it. It contains your account's IDs, so it is
  kept out of git (it is in `.gitignore`).
- Other guides: upgrading and rolling back [`upgrade.md`](upgrade.md), backup and restore [`backup.md`](backup.md),
  connecting agents [`agents.md`](agents.md), limits per kind [`limits.md`](limits.md),
  reporting a vulnerability [`SECURITY.md`](../SECURITY.md).

## The shortest path

This is all it takes. The numbered sections below have the details.

**You need** (details in 0): a Cloudflare account on the Workers Paid plan, Cloudflare Zero Trust (the free plan is fine),
[Bun](https://bun.sh) 1.4.5, and Node 20 or later.

**1. Deploy** (details in 1)

```sh
git clone https://github.com/Protoduct-AI/buddypage.git && cd buddypage
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run   # prints what it would create; touches nothing
bun run setup             # asks for the values it needs; creates D1, R2, KV, three Workers and the secrets
```

**2. Create two Cloudflare Access applications** (details in 3). `bun run setup` ends by printing the steps with your values.

- **Protect**: the whole hostname, only the e-mails you want, HTTP Only on.
- **Pass-through** (Bypass): only `/mcp`, `/.well-known`, `/s`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`, `/assets`,
  `/fonts`, `/favicon.svg` and `/apple-touch-icon.png`. Do not add `/api` or `/oauth/authorize`.

**3. Put in the AUD of the protect application and run it again**

```sh
bun run setup --name <name> --access-aud <AUD>
```

**4. Check** (without signing in; all the checks are in 3)

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/      # 302 (to Access)
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/mcp   # 401 (the Worker answers)
```

**5. Sign in first** (details in 4). The person whose e-mail you gave as `--owner-email` opens the URL, signs in and becomes the owner.

**6. Connect an agent**: [`agents.md`](agents.md).

New deployments have projects turned on (the switch is `PROJECTS_MODE`, 7e).

## 0. What you need

- A Cloudflare account on the **Workers Paid plan** (used for the every-minute cron, the calc Worker's 5-second CPU limit, and
  30 days of D1 Time Travel), and `wrangler` signed in (`bunx wrangler login`).
- Cloudflare Zero Trust (the free plan is fine) and your Access team name (`<team>.cloudflareaccess.com`).
- [Bun](https://bun.sh) 1.4.5 and Node 20 or later (for building and migrations). Install dependencies with `bun install --frozen-lockfile`.
- The URL people will open. A workers.dev hostname or your own domain both work (for your own domain, its zone must be in the same account).
- Optional: an origin for the content Worker (pages and document diagrams). A **different registrable domain** from the app is recommended (2d).

What gets deployed: three Workers (main, content for pages, calc for sheets), D1, R2, two KV namespaces, Durable Objects, cron triggers,
rate limits, and two Cloudflare Access applications. The content and calc Workers are optional (without them, pages and document diagrams,
and server-side sheet calculation, are not available).

## 1. Deploy with the script (`bun run setup`, recommended)

```sh
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run   # prints what it would create, the secret names, and the files; touches nothing, needs no login
bun run setup             # does it; asks for the values it needs
```

You can pass the values as flags: `--name` (deployment name: lower-case letters, digits, `-`), `--public-origin` (the app URL),
`--access-team-domain`, `--owner-email` (the first owner, section 4), `--content-origin` (the content Worker URL) or `--no-content`,
and `--no-calc` (skip the calc Worker).
Choose the output language with `--lang=en` or `--lang=ja` (the same for `bun run upgrade`). Without it, the output is Japanese when the
`LC_ALL` or `LANG` environment variable starts with `ja`, and English otherwise.

```sh
bun run setup --dry-run --name pages --public-origin https://pages.example.com \
  --access-team-domain myteam.cloudflareaccess.com --owner-email owner@example.com \
  --content-origin https://pages-content.example.workers.dev
```

What the script does:

1. Creates D1 `<name>-db`, R2 `<name>-files`, KV `<name>-sessions` and `<name>-oauth` (an existing one with the same name is reused).
2. Writes `wrangler.deploy.jsonc` from the templates `packages/{api,content,calc}/wrangler.example.jsonc`. Its state goes to
   `.setup/<name>.json` (resource IDs and your inputs; no secrets).
3. Runs the D1 migrations, then deploys calc `<name>-calc` → content `<name>-content` → main `<name>`. Cloudflare creates the Durable
   Objects, cron triggers and rate limits when the main Worker is deployed.
4. Generates `SESSION_SECRET`, `ROOM_TICKET_SECRET` and `LINK_TOKEN_KEY` (32 random bytes each) and passes them on standard input.
   The values are never printed or written to a file. **Existing secrets are not replaced** (to rotate, see 2c). If you want to keep a copy
   of `LINK_TOKEN_KEY` (you need it to rotate the key or to restore elsewhere), then right after deploying, **before anyone creates a
   public link**, make your own value, store it in your password manager, and set it with
   `bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc` (paste it when asked). Running `bun run setup`
   again does not replace existing secrets.
5. Prints the Cloudflare Access steps with your values filled in (you set up Access by hand, section 3).

Then:

```sh
# put the AUD of the "protect" application from section 3, and run it again (until then, sign-in answers 503)
bun run setup --name <name> --access-aud <AUD>
```

- The rate limit `namespace_id`s are 10 consecutive numbers derived from the name, between 100000 and 999990. If they clash with
  another Worker in the account, pass `--ratelimit-base <number>` (`--dry-run` shows the numbers).
- If it stops part-way, run it again; it continues (existing resources are reused, and a Worker already deployed with the same version
  and config is not redeployed).
- The "Deploy to Cloudflare" button does not work for this project (three Workers, and a button deploys one Worker without workspace
  dependencies).
- The script does not ask about e-mail (7a); the default is no e-mail.
- Organization limits (`LIMIT_*`, 7d) go into the `vars` of `packages/api/wrangler.deploy.jsonc`. Re-running the script keeps them.
- New deployments get projects turned on (`PROJECTS_MODE`, 7e; `--dry-run` shows it too). Deployments set up by an earlier version stay
  `off` when you run it again. So does a run that reuses an existing D1 after `.setup/` was lost (the `--dry-run` plan still says `on`).

## 2. Deploy by hand (without the script)

This creates the same things by hand. The order is **resources → config → calc → content → migrations → main → secrets → Access**.

```sh
bunx wrangler d1 create <name>-db
bunx wrangler r2 bucket create <name>-files
bunx wrangler kv namespace create <name>-sessions
bunx wrangler kv namespace create <name>-oauth
```

Copy the templates and replace every `REPLACE_WITH_…` with your values (none of the three files go into git):

```sh
cp packages/api/wrangler.example.jsonc packages/api/wrangler.deploy.jsonc
cp packages/calc/wrangler.example.jsonc packages/calc/wrangler.deploy.jsonc
cp packages/content/wrangler.example.jsonc packages/content/wrangler.deploy.jsonc
```

In the main config (`packages/api/wrangler.deploy.jsonc`):

| Field | Value |
|---|---|
| `name` | The main Worker's name (`<name>`) |
| `PUBLIC_ORIGIN` | **Exactly** the URL people open (otherwise `/mcp` and the consent page answer wrongly) |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Your Access team, and the AUD of the "protect" application from section 3 |
| `BOOTSTRAP_OWNER_EMAIL` | The e-mail of the first owner (section 4) |
| `CONTENT_ORIGIN` | The content Worker's origin (2d). Remove the line if you skip it |
| D1, R2, KV | The names and IDs you created above |
| `CALC` in `services` | The calc Worker's name (2e). Remove the `services` line if you skip it |
| Rate limit `namespace_id`s | Ten integers, unique within the account (a different one per line) |
| `workers_dev`, `routes` | `"workers_dev": true` for workers.dev; for your own domain, `routes` with `{ "pattern": "<host>", "custom_domain": true }` |

If any `REPLACE_WITH_…` value is left, sign-in and the consent page answer 503 and name the setting. For the content and calc configs,
see 2d and 2e.

Deploy (calc → content → migrations → main → secrets):

```sh
bun packages/calc/scripts/deploy.ts --config packages/calc/wrangler.deploy.jsonc --main-config packages/api/wrangler.deploy.jsonc --dry-run
bun packages/calc/scripts/deploy.ts --config packages/calc/wrangler.deploy.jsonc --main-config packages/api/wrangler.deploy.jsonc
bun run --filter @app/content build
bunx wrangler deploy -c packages/content/wrangler.deploy.jsonc
bunx wrangler d1 migrations apply DB --remote -c packages/api/wrangler.deploy.jsonc
CONTENT_ORIGIN=https://<content-host> PUBLIC_ORIGIN=https://<app-host> bun run build:web   # without the content Worker: bun run build:web
bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put SESSION_SECRET -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put ROOM_TICKET_SECRET -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc
```

- Add `--dry-run` to any `wrangler deploy` first to check the config and bundle without uploading.
- Never print secret values or write them to files or chats; pipe them in. To keep a copy of `LINK_TOKEN_KEY`, make your own value,
  store it, and paste it when asked (1, step 4).
- Until the secrets are set, sign-in answers 503 (it fails closed).
- `LINK_TOKEN_KEY` is the public link key (2c). Without it, new public links cannot be created (503 `link_key_unavailable`).
  Existing public links still open, but without images (links in the older form still show them).

### 2a. Upgrading to a new version

See [`upgrade.md`](upgrade.md) (`bun run upgrade`, the manual order, and the migration rules).

### 2b. Rolling back

See "Rolling back" in [`upgrade.md`](upgrade.md) (`bun run upgrade --rollback`, code-only rollback, D1 point-in-time restore).
To restore data, see [`backup.md`](backup.md).

### 2c. The public link key (`LINK_TOKEN_KEY`)

Public link URLs look like `https://<host>/s#<token>`. The part after `#` is never sent to the server, so it does not appear in logs or
in the Referer header. The key is used for two things:

- So that the owner can copy the URL again later, the token is **sealed with this key** and stored in D1 (`shares.link_token_enc`).
  You need the value when you rotate the key, so also keep it in your own secret store (a password manager). A leak of D1 alone does not
  reveal tokens. Editors and agents cannot copy a link later (only the response at creation shows it).
- Images on the public page are fetched through **signed paths** that expire in 10 minutes (`/s/~/f/…`; they do not contain the token).
  The signature uses this key too.

Public links made in the older form (`/s/<token>`) still open, but cannot be copied later (create them again).

#### Rotating the key

When you think the key leaked, or on a schedule. Existing public links keep opening during and after the rotation.

1. Put the current key in `LINK_TOKEN_KEY_PREVIOUS` (Worker secrets cannot be read back, so use the copy you stored):
   `bunx wrangler secret put LINK_TOKEN_KEY_PREVIOUS -c packages/api/wrangler.deploy.jsonc` (paste it when asked).
   Without a copy, skip this step. Existing public links still open after step 2, but **can no longer be copied later**
   (`GET /api/shares/:id/link` answers 503). Recreate the links you need.
2. Put the new key: `openssl rand -hex 32 | bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc`
   (to keep a copy, make the value first, store it, then put the same value).
3. An hourly job (`link-keys-reseal`) reseals **only the rows sealed with the previous key**, 200 rows at a time, with the new key.
   The Worker log shows `link-keys-reseal:` lines (`resealed` is the count). **When those lines stop, it is done** (nothing left to
   reseal). If `resealed` stays 0 and only `unreadable` keeps appearing, those rows are damaged (those links cannot be copied later;
   recreate them if needed, then delete the previous key). Counts per key label (labels are not secret):

   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT substr(link_token_enc, 1, 11) AS kid, count(*) AS n FROM shares WHERE link_token_enc IS NOT NULL GROUP BY kid"
   ```

   If there are three or more labels, rows that match neither the current nor the previous key were sealed with an older key (for
   example, rotated without a copy in step 1). They cannot be opened any more, are not resealed, and you can ignore them (the links
   still open but cannot be copied later; recreate them if needed).
4. When done, delete the previous key: `bunx wrangler secret delete LINK_TOKEN_KEY_PREVIOUS -c packages/api/wrangler.deploy.jsonc`

Signed image paths expire in 10 minutes and the page fetches new ones, so nothing is left over after rotating. Do not reuse another
secret's value (such as `SESSION_SECRET`) for this key.

### 2d. Where diagrams and pages run (content Worker, `CONTENT_ORIGIN`, optional)

Document diagrams (```mermaid blocks) and pages (HTML, React, SVG, Mermaid) run inside a frame served by the "content Worker"
(`packages/content`) on a separate origin; they never run on the app's origin. Charts (```chart) work without it.

1. Deploy the content Worker (automatic with `bun run setup`; by hand, set `name`, `CONTENT_ORIGIN` to its own origin and `APP_ORIGINS`
   to the app's origin in `packages/content/wrangler.deploy.jsonc`). A **different registrable domain** from the app is recommended (if
   the app is on your own domain, a workers.dev hostname is enough. If the app is on workers.dev too, hostnames under the same
   account's `<account>.workers.dev` are the same registrable domain; to separate them, put the app on your own domain, or the content
   Worker on another account's workers.dev). **Do not put it behind Access** (the frame could not load it).
   Serve it on one hostname only (if it is on both workers.dev and your domain, one of them refuses every request).
2. Set `CONTENT_ORIGIN` in the main Worker's vars (the content origin: `https://host` only, no path, no `*`, not the app's origin).
3. Pass the same value and the app origin when building the app: `CONTENT_ORIGIN=https://… PUBLIC_ORIGIN=https://… bun run build:web`
   (it goes into the CSP in the static `_headers`). A malformed value, the app's own origin, or a missing `PUBLIC_ORIGIN` stops the build.
   Write values exactly (upper case or surrounding spaces are refused, not fixed; the content Worker does the same). **Use the same value
   for the Worker and the build**; otherwise `frame-src` differs between the shell served as a static file and the shell served by the Worker.

When set, the shell's CSP `frame-src` allows only the content origin (`'self'` is dropped too). Without it, or with a malformed value,
diagrams stay as text with a notice that no diagram origin is configured, and pages cannot be created.

### 2e. The sheet calc Worker (`packages/calc`, optional)

A calculation-only Worker that computes sheet formulas when nobody has the sheet open (for an agent's `sheet_read`). Only the main Worker
calls it, through a service binding (`CALC` in `services`). **It has no public route** (no `workers_dev`, no routes, no D1, R2, KV or
secrets). One call may use up to 5 seconds of CPU (`limits.cpu_ms`, a Workers Paid setting).

1. By hand, change only `name` in `packages/calc/wrangler.deploy.jsonc` (unique in the account, for example `<name>-calc`). Do not add
   bindings, routes or `vars` (the deploy script refuses).
2. Set `service` of `services` in the main config to that name.
3. Deploy the calc Worker before the main Worker (the commands in section 2). `--dry-run` only checks the config and bundles it (no upload).
   The script refuses to deploy if there are routes, bindings, storage or `vars`, if the CPU limit is missing, or if the main config's
   binding name differs.
4. Then deploy the main Worker.
5. Check: in the Cloudflare dashboard, the calc Worker's "Settings" → "Domains & Routes" is empty (workers.dev disabled too).

**Without it**: remove the `services` line from the main config (`bun run setup --no-calc`). Sheets still work (people's browsers do the
calculation). An agent's `sheet_read` returns formulas and entered values without computed results (not an error). Formula checks skip the
two steps that need the calc Worker and run only the first.

**Locally**: `bun run dev:api` at the root runs the main Worker and this one in one `wrangler dev`
(the same as `-c packages/api/wrangler.jsonc -c packages/calc/wrangler.jsonc`).

**When upgrading**: deploy the same version of the main and calc Workers (if the wire version `CALC_WIRE_VERSION` differs, the calc Worker
refuses and the main Worker treats it as unavailable). Deploy calc first (`bun run upgrade` uses this order).

## 3. Create two Cloudflare Access applications

`bun run setup` prints these steps with your values. Create them in Zero Trust → Access → Applications.

1. A **protect** application: the destination is the whole BuddyPage hostname. The policy allows only the e-mails you want (for example,
   one-time PIN).
   - In the cookie settings, turn **HTTP Only on** (otherwise page scripts can read `CF_Authorization`).
   - Put its AUD (Application Audience (AUD) Tag) in `ACCESS_AUD` (`bun run setup --name <name> --access-aud <AUD>`).
2. A **pass-through** application (action Bypass, everyone), for these paths only:
   - `/mcp`, `/.well-known`, `/s` (public links), `/oauth/token`, `/oauth/register`, `/oauth/revoke`
   - Static files the public link page loads: `/assets`, `/fonts`, `/favicon.svg`, `/apple-touch-icon.png` (bundled files with no
     secrets; without them, a signed-out visitor to a public link gets the Access login instead of the page's scripts, and the page does not show)
   - **Do not add `/oauth/authorize`.** It is the consent page a person opens in the browser after adding the URL to an agent, so it must go through Access sign-in (if you bypass all of
     `/oauth`, signed-out people get stuck instead of being sent to sign in).
   - **Do not add `/api`** (3a).
3. Do not put the content Worker (2d) behind Access.

The Access login page and the one-time PIN e-mail come from Cloudflare; we cannot translate them.

Check without signing in:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/            # 302 (to Access)
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/oauth/authorize  # 302 (to Access)
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/mcp          # 401 (the Worker answers)
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/.well-known/oauth-authorization-server  # 200
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: text/html' https://<host>/s/x   # 200 (the page shell)
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/favicon.svg                  # 200
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/fonts/v1/fonts.css            # 200
```

File names under `/assets/` change with each build. Pick one `/assets/….js` from the HTML of `/s/x` and check that it answers 200 too.
Finally, open a public link in a signed-out browser (a private window) and check that the content shows. If you set up 2d,
also open one public link each of a page, an HTML slide deck and a document with a diagram (```mermaid), and check that they draw.

**Do not connect an identity provider that does not verify e-mail addresses to Access.** BuddyPage identifies people by the e-mail
Access passes on. With such a provider, someone could claim another person's e-mail and get in.

### 3a. Agents use MCP only (the HTTP API with an API key is not reachable)

When self-hosted, all of `/api/*` sits behind the protect application (Access sign-in). HTTP requests with only an API key
(`GET /api/docs/:id`, `GET /api/boards/:id`, `POST /api/artifacts/:id/attachments`, …) are redirected to the Access login (302) before they
reach the Worker. They pass if you add an Access service token (below).

- Connect agents through **MCP (`/mcp`)** ([`agents.md`](agents.md)). `/mcp` is in the pass-through application. Normally you add the
  URL to the agent and allow it in a browser (OAuth). Scripts and servers can use an API key instead.
- Boards work the same way. Agents create, read and edit boards with the MCP tools `board_create`, `board_read` and `board_edit`. The
  agent guide (`get_guide`) does not point agents to HTTP routes for boards. Agents cannot restore a board version yet (people can, in
  the app). Board comments are read and answered with the same `list_comments` and `reply_comment` as documents; to fix a thread that
  was sent to the agent, pass `thread_id` to `board_edit`.
- Agents connected only through MCP can upload images up to the MCP `upload_image` limit (5 MiB). Larger images are uploaded by people
  in the app.
- **Do not add `/api` to the pass-through application.** The app itself uses `/api`, so this would remove the Access sign-in protection.

#### Using the HTTP API with an Access service token

Only for scripts or agents that need the HTTP API (`/api/*`). Use MCP otherwise.

Cloudflare's rules (from the official docs, sources below):

- Service tokens are created in Zero Trust → Access. You get a **Client ID** and a **Client Secret**. **The Client Secret is shown once,
  at creation** (move it to your secret store right away).
- You set the duration at creation (for example `60m`, `8760h`). You can extend it, and rotate it with an overlap.
- Add a policy with action **Service Auth** to the protect application, and select the token.
- Requests carry the headers `CF-Access-Client-Id: <Client ID>` and `CF-Access-Client-Secret: <Client Secret>`.
- Whether the free Zero Trust plan supports it is not stated in the docs (not checked).

Usage: send both headers **and a BuddyPage API key (`Authorization: Bearer <API key>`)** to `/api/*`. The service token only gets you
through Access; who you are and what you may do is decided by the API key.

```sh
# Read the values from your secret store into environment variables; do not leave them in shell history or files.
curl -s https://<host>/api/docs/<document ID> \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer $BUDDYPAGE_API_KEY"
```

**Keep in mind:**

- **Keep token lifetimes short** (for example `60m` for one job) and **delete tokens when done** (revoke them in Zero Trust).
- The Client Secret is shown once. Move it to your secret store at once; never leave it in chats, files or shell history.
- One token per purpose. Give the API key only the scopes it needs (`artifacts:read` / `artifacts:write`).

**Results we observed** (on a test deployment):

| Sent | Request | Answer |
|---|---|---|
| Token + API key | `GET /api/docs/:id` | **200** |
| Token + API key | `POST /api/artifacts/:id/attachments` (image) | **201** |
| API key only (no token) | `/api/*` | 302 (to the Access login) |
| Token + fake API key | `/api/*` | **401** (the Worker refuses; passing Access still leaves the app's own check) |
| Token + API key | `/api/me` | 403 (people only) |
| Token only | `/` (app) | 200 (the shell only; content needs the app's own check) |

Not checked yet:

- Whether a revoked or expired token gets a 302 immediately.
- Whether it works on the free Zero Trust plan.

Sources: https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/ , https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/service_tokens/methods/create

## 4. The first person in (owner)

- The owner is the person in `BOOTSTRAP_OWNER_EMAIL` (`bun run setup --owner-email`), not "whoever signs in first".
- **That person should sign in first.** On sign-in they become the owner of the organisation (Workspace).
- E-mails are compared after trimming spaces and lower-casing.

### If no owner is left

People who were removed or deactivated do not become owner again, even with the configured e-mail. If nobody can manage the
organisation, the operator fixes it.

**Use this first (no manual database change):**

1. Pick one person to take over. They must be a member (member or admin) of the organisation, not removed and not deactivated.
2. Set `BOOTSTRAP_OWNER_EMAIL` to their e-mail and redeploy (`bun run setup --name <name> --owner-email <their e-mail>`; if you deployed
   by hand, edit the config and run `bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc`).
3. Ask them to open BuddyPage. In an organisation with no active owner, the configured person becomes owner on their next sign-in.

**Only if that is not possible**, change the database by hand. First note a point you can restore to
(`bunx wrangler d1 time-travel info <name>-db`; see [`backup.md`](backup.md)).

1. List the organisation and its members:
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT m.org_id, m.user_id, m.role, m.removed_at, u.is_active, u.email FROM org_members m JOIN users u ON u.id = m.user_id"
   ```
2. Make the chosen person owner (one statement with every condition; if a condition fails, nothing changes):
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "UPDATE org_members SET role = 'owner' WHERE org_id = '<organisation ID>' AND user_id = '<their user ID>' AND removed_at IS NULL AND role IN ('member', 'admin') AND user_id IN (SELECT id FROM users WHERE is_active = 1)"
   ```
   Guests are never made owner. A deactivated or removed person made owner does not count as an active owner, and nobody can manage it still.
3. Add one audit row (`audit_log` rows cannot be changed or deleted, only added):
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "INSERT INTO audit_log (id, org_id, actor_via, action, target_type, target_id, detail, created_at) VALUES (lower(hex(randomblob(16))), '<organisation ID>', 'system', 'org.owner_restored_by_operator', 'user', '<their user ID>', json_object('reason', '<reason>'), CAST(strftime('%s','now') AS INTEGER) * 1000)"
   ```
4. Tell the organisation's members what you changed.

You do not need to change document owners.

## 5. When a room is damaged (repair)

- When a room (a document, board, …) finds a damaged record while loading, it stops editing, notifies the organisation's admins, and writes
  `room.damaged` to the audit log.
- There is no repair screen. An admin (admin or owner) calls the API from a signed-in browser:

```
POST /api/admin/artifacts/<document ID>/room/repair
{ "mode": "check" }
{ "mode": "quarantine", "expectHash": "<hash from check>" }
{ "mode": "revert-to-snapshot", "expectHash": "<hash from check>", "acceptLoss": true }
```

1. **Call `check` first.** It returns only counts and a hash of what it checked (no content).
2. For a repair (`quarantine` or `revert-to-snapshot`), pass the hash from `check` as `expectHash`. If the records changed since, it
   answers `409 hash_mismatch` (so it never rewrites records other than the ones you checked). Start again from `check`.
3. `quarantine` (move the records that cannot be applied to R2): if other edits depend on them, they are lost, so `"acceptLoss": true` is required.
4. `revert-to-snapshot` (go back to the last good snapshot): later records are moved away and those updates are lost. `afterSnapshot` in
   the `check` answer is the number of updates you lose (records, not keystrokes: the editor sends about half a second of typing as one
   update). `"acceptLoss": true` is required. To go back to a saved version, use version restore after the repair.

A check alone is also written to the audit log.

- If `quarantine` removes every record, the room's storage is empty. On the next open, the room starts from the "current version" in D1 and
  writes `room.started_from_version` and `room.damaged` (`reason: storage_empty`) to the audit log (edits after the last version are not recovered).
- A document whose room storage is gone or empty also starts from its current version, with a `room.damaged` notice. The only exception is
  a fresh copy opened for the first time (a copy is meant to start from a version). (Known gap: if, right after a copy first opens from its
  version, the D1 write fails and the room storage is lost again in between, the next open also counts as "fresh" and sends no notice.
  This needs both failures at once.)
- If a version's content is missing from R2, or does not match its hash, the room does not open empty; it stays closed ([`backup.md`](backup.md)).

## 6. If you suspect a leak

- Revoke the grant or key under "Connect an agent" (the list of connected agents) and "API keys" in Settings. Revocation takes effect at once
  (in our test, the token answered 401 and the refresh token 400 two seconds later). Removing the connection only in the client may
  leave the grant in place.
- Detection of a reused refresh token **may be delayed by the 30-second grace period** (which keeps simultaneous refreshes working).
- If you think `SESSION_SECRET` or `ROOM_TICKET_SECRET` leaked, put a new value and redeploy
  (`openssl rand -hex 32 | bunx wrangler secret put SESSION_SECRET -c packages/api/wrangler.deploy.jsonc`; everyone signs in again).
  Rotate `LINK_TOKEN_KEY` as in 2c.

## 7. Write freeze (maintenance)

- Set `WRITE_FREEZE` to `"1"` in `packages/api/wrangler.deploy.jsonc` and redeploy with `bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc`
  to refuse every write with 503. Reads are not stopped.
- Running `bun run setup` or `bun run upgrade` (including `--rollback`) does not lift the write freeze (hand-added settings are kept, except when rolling back to an older version that does not keep them; see
  "Settings you added by hand" in [`upgrade.md`](upgrade.md)). It prints that the write freeze stays on. To lift it, set `"0"` and redeploy.
- **Revoking grants and API keys still works** while frozen.
- While frozen, a room whose storage is empty opens empty without reading its version and writes nothing (lift the freeze, then open it again).
- After rebuilding ledger tables or restoring from a backup, redo the revocations that may have been lost in between, or stop all grants and keys.

## 7a. E-mail (invitations and notifications)

- The default is **no e-mail** (`MAIL_PROVIDER` is `"none"`). Invitations are links you copy and pass on; notifications appear in the app
  only. Everything works without e-mail.
- To send e-mail you need **Workers Paid** and **a sending domain on your Cloudflare account** (Cloudflare Email Sending, beta). On the free
  plan you can only send to verified addresses, so invitation e-mails effectively cannot be sent. Use a domain (or subdomain) just for mail,
  not the one your company mail uses (it touches DMARC).
- Setup: in `packages/api/wrangler.deploy.jsonc`, add `"MAIL_PROVIDER": "cloudflare"` and `"MAIL_FROM": "<sender address>"` to `vars`
  and the binding `"send_email": [{ "name": "MAIL" }]`, then redeploy. If you forget, `/api/health` answers 503 with the setting's name, and
  the every-minute cron is logged as failing. There is exactly one sender address (users cannot change it).
  Running `bun run setup` or `bun run upgrade` keeps these settings (see "Settings you added by hand" in [`upgrade.md`](upgrade.md)).
- Locally, `wrangler dev` **does not send**. It prints the recipient and subject and writes the body to a temporary file (removed when it stops).
- Sending limits (provisional): one person can invite 20 per 24 hours, an organisation 200, and one address receives at most 3 invitations.
  A person receives at most 50 notifications per 24 hours (notifications older than 24 hours are not sent). E-mails contain only the title,
  who did what, and a link; never the body or comments. Permissions are checked again just before sending.
- When Cloudflare refuses: daily limit → sent the next day (after 00:05 UTC). Suppressed recipient → remembered as "undeliverable" for 30 days,
  and the inviter is told in the app. **Account suspended or sending domain missing → everything stops and admins are told in the app.**
  After fixing the cause, an admin of the deployment's organisation resumes it with `POST /api/mail/resume` (body `{"orgId": "…"}`;
  status at `GET /api/mail/status?orgId=…`).
- Every notification e-mail has an unsubscribe link (works without sign-in, and only changes that recipient's setting).
  **When you use mail, also add `/mail/unsubscribe` to the pass-through application in section 3.** Without it, people who click the link
  are sent to the Access login.

## 7b. Invitations

- Owners of documents invite by e-mail from the "Share" dialog; organisation admins from "Settings → Invite people". The invitation link
  looks like `/invite#…` and is shown once, right after creation (if lost, use "Make a new link"; the old link stops working). It expires in 14 days.
- **Only a person signed in to Access with the invited e-mail can accept** (a forwarded link does not work). BuddyPage does not change your
  Access settings, so **an admin must also add the invited address to the Access allow list**.
- Invitations treat the e-mail in the Access token as verified. **If you use invitations, connect only sign-in methods that verify e-mail
  (one-time PIN, Google, …) to Access.**
- Without e-mail (`MAIL_PROVIDER` is `none`), copy the link and pass it on.
- You can cap invitation e-mails for the whole deployment (optional `vars` entry `MAIL_CAPS`, JSON), for example
  `"MAIL_CAPS": "{\"invitesPerDay\": 300, \"newAccountDays\": 7, \"newAccountInvitesPerDay\": 5}"`. Write `newAccountDays` and
  `newAccountInvitesPerDay` together. A malformed value makes `/api/health` answer 503 with `MAIL_CAPS`, and no mail is sent.
- One person can create 20 invitations per 24 hours, an organisation 200.

## 7c. Organization rules and the audit log

Admins (admin, owner) choose these in "Settings → Organization rules". Changes apply at once and are written to the audit log
(who, when, before and after). The cloud edition behaves the same.

| Rule | When off | When turned back on |
|---|---|---|
| External sharing | Guests cannot open things; public links stop | Resumes |
| Public links | Existing links stop and new ones cannot be made (links are not deleted) | The same links work again |
| Pages | New pages cannot be created or copied; public links to pages stop; existing pages still open and export | Back as before |
| Agents (API keys and MCP) | Keys and MCP cannot reach this organisation's files (they disappear from lists); keys are not deleted | The same keys work |
| Who can invite to the organisation | "Admins only" means members' pending invitations to the organisation can no longer be accepted | "Members too" makes them acceptable again |
| Allowed invite domains | E-mail invitations and new shares with people outside the organisation are limited to these domains (exact match, no subdomains). Pending invitations to other domains cannot be accepted. Existing shares are not stopped | Empty means no limit |
| Report contact | Shows "Report" on public link pages (an https URL or an e-mail) | Empty hides it |

- The audit log is under "Settings → Audit log" and can be exported as CSV (the newest 10,000 rows). Admins only, signed in to the app
  (API keys and MCP cannot read it). It contains no document titles, bodies or e-mails.
- API: `GET /api/org` (includes the settings; members can read it), `PATCH /api/org` (only the fields to change, for example
  `{"orgId": "…", "settings": {"agents": false}}`), `GET /api/org/audit?orgId=…&limit=50&before=…`, `GET /api/org/audit.csv?orgId=…`.
- Migration `0013_org_settings` adds the columns. Organisations from before the upgrade behave as before (everything on, only admins invite, no limits).

## 7d. Organization limits

Self-hosted deployments have **no limits unless you set them**. To set one, add it to the `vars` of the main Worker's settings
(`packages/api/wrangler.deploy.jsonc`, the same file whether you used the script or deployed by hand) and deploy again.
These are not secrets. Re-running `bun run setup` keeps them.

| Setting | Meaning | Example |
|---|---|---|
| `LIMIT_ARTIFACTS` | Number of live items (not in the trash) | `"5000"` |
| `LIMIT_ATTACHMENT_MB` | Total attachment storage in MiB (the same image counts once; items in the trash count until they are deleted for good) | `"10240"` |
| `LIMIT_PUBLIC_LINKS` | Public links that are not turned off (expired links count until they are turned off) | `"100"` |
| `LIMIT_MEMBERS` | Members (owner, admin, member; guests do not count) | `"50"` |
| `LIMIT_KINDS_OFF` | Kinds that cannot be created (`doc`, `board`, `sheet`, `slides`, `page`, comma-separated) | `"page"` |
| `LIMIT_PUBLIC_LINK_KINDS_OFF` | Kinds that cannot get a public link | `"page"` |

- A limit stops only **creating** (create, duplicate, import, restore from the trash), **uploading** (images), **publishing**
  (public links) and **inviting** (organization invitations and accepting them, raising a guest to member, bringing back a removed
  person). **Reading, exporting, editing and deleting always work**, also over a limit (lowering a limit deletes nothing).
- A refusal is 403 `limit_reached`, with `limit` (which one), `max` and `used`. The screens say which limit was reached.
- Once `LIMIT_MEMBERS` is reached, people who sign in for the first time join as guests (they see only what is shared with them).
  The first owner (`BOOTSTRAP_OWNER_EMAIL`) is always the owner.
- A value that cannot be read (`"ten"`, a negative number, an unknown kind) closes (0, or no kind can be created), and
  `GET /api/org/limits` names the setting in `problems`. Numbers may be written as text (`"100"`) or as numbers (`100`).
- The current usage and what is left: `GET /api/org/limits?orgId=…` (members and above; also with an API key or MCP token). The
  numbers are counted from the tables each time, so they do not drift (there is no recount job).
- Once any limit is set, Settings shows a **Usage** section (members and above; with no limits it is not shown). The
  messages shown when a limit is reached point there.
- Lowering `LIMIT_PUBLIC_LINKS` below the current number does not stop existing public links (only new ones are refused).

## 7e. Projects (`PROJECTS_MODE`)

Projects turn a top-level folder into a space shared with chosen people. Turn them on or off with `"PROJECTS_MODE"` in the `vars`
of the main Worker's settings (`packages/api/wrangler.deploy.jsonc`). It is not a secret.

| Value | Behavior |
|---|---|
| `"on"` | Projects can be used (screens, API, MCP tools) |
| `"off"`, or no line | Projects cannot be used (the screens show plain folders, as before) |

- **New deployments are `"on"`.** It is in the template `packages/api/wrangler.example.jsonc` and in the config that `bun run setup`
  writes.
- The code default is `off`. Deleting the line turns projects off.
- **Deployments set up by an earlier version stay `off` after an upgrade** (`bun run setup` and `bun run upgrade` do not add the line).
  To use projects, add `"PROJECTS_MODE": "on"` yourself and run again ([`upgrade.md`](upgrade.md), "The projects switch").
- A value you wrote (`on`, `off`, or a deleted line) is kept when you run again.
- If you lost `.setup/` or run from another machine, write `PROJECTS_MODE` in the config file first, then run (`.setup/` and
  `wrangler.deploy.jsonc` are not in git, so the earlier value is unknown).
- Turning it back to `off` after `on` returns the screens to plain folders and stops the project API and MCP tools, accepting
  invitations and the hourly recheck. **The boundary rules of projects that were already shared stay in force on the server** (what was
  shared does not spread to other people).

## 8. Things to know (found during testing)

- **Public link tokens**: Workers Logs (Observability) keep request URLs. Cloudflare replaces strings that are "21+ characters with at
  least two upper-case, two lower-case and two digits" with `REDACTED`, but it is a heuristic, and tokens with few digits were kept as-is
  (Access logs did not keep the bypassed paths). That is why new links use the `/s#<token>` form (2c). The `X-Link-Token` header the page
  sends was `REDACTED` in stored Workers Logs even for tokens without digits (redacted by header name). Tail Workers can still read raw values
  with `getUnredacted()`, so take care if you add a Tail Worker or Logpush that forwards that header. People holding older `/s/<token>`
  links can recreate them to keep them out of logs.
- **Python's default client name** (`Python-urllib/…`) got 403 at the workers.dev edge (before reaching the Worker). Set a User-Agent in scripts.
- A missing `/assets/…` path currently returns the app shell (index.html) with a long cache lifetime.
- A document of about 1.5 million characters makes the browser slow (the room itself does not crash).
- **Agent writes to public documents need approval**: when an agent or API key writes to, or restores a version of, a document shared by
  public link, the owner must approve (the approval screen shows the changed blocks before and after). The room re-reads `meta_rev` from D1
  just before writing to see whether sharing changed. **If a public link is created between that read and the save (one D1 query), that one
  write goes in without approval** (known behaviour). Even then, a "latest" public link shows it only after the next version snapshot, and a
  link pinned to a version never shows it. For sensitive documents, check that agent writes have finished before creating a public link.
  A document with 20 pending approvals refuses new agent requests.
- **Backups contain personal data**: a D1 export includes e-mails, organisations, comments, key hashes and sealed link tokens; R2 copies
  include document content and images. Store them encrypted and delete them when no longer needed ([`backup.md`](backup.md)).

## 9. Backup and restore

See [`backup.md`](backup.md). D1 has Time Travel (30 days on Workers Paid, 7 on free) and export; R2 you copy yourself; rooms (Durable
Objects) cannot be restored to a point in time (they start from the last version).

## 10. Limits

Limits per kind are collected in one place: [`limits.md`](limits.md).
