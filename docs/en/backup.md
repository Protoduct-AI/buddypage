<!-- i18n: source=docs/backup.md sha256=9660bade2db9 machine=no -->
# Backup and restore

日本語: [`docs/backup.md`](../backup.md)

Run commands from the **repository root**, in bash. `<name>` is your deployment name and the config is
`packages/api/wrangler.deploy.jsonc` ([`self-host.md`](self-host.md)).

> **Some things cannot be restored.** Room content (Durable Objects) cannot be restored to a point in time. A restored room starts
> from the last saved version, and edits after it are lost. Save a version from the app at moments that matter.

## What is stored where

| Store | Contents | How to restore |
|---|---|---|
| D1 `<name>-db` | People, organisations, members, the file list and titles, shares and public links (tokens sealed), the version list, comments, notifications, approvals, the audit log, API keys and OAuth grants (hashed), invitations | **Time Travel** (30 days on Workers Paid, 7 on free; overwrites in place) and **export** (you take it; any age) |
| R2 `<name>-files` | Version content (snapshots of documents, boards, …) and images. Keys are the content's SHA-256 (`sha256/<64 chars>`). Records moved away by repair (`room-quarantine/…`) | **Cloudflare has no way to restore it** (no object versions, no point-in-time restore). Take your own copy (below) |
| Durable Objects (rooms) | The **current content** of documents, boards, sheets, slides and pages (including edits after the last version) | **Cannot be restored.** Cloudflare's point-in-time recovery (30 days) can only be called from inside the Durable Object's code, and BuddyPage has no such path. A room with empty storage starts from the last version (D1 + R2) |
| KV `<name>-sessions` | Browser sign-in state | Not restored (people sign in again) |
| KV `<name>-oauth` | Storage for the OAuth library (D1 is the source of truth) | Not restored. In a new deployment, agents connected by OAuth will likely need to connect again (not checked) |
| Worker secrets | `SESSION_SECRET`, `ROOM_TICKET_SECRET`, `LINK_TOKEN_KEY` | Cannot be read back from Cloudflare. Keep `LINK_TOKEN_KEY` in your own secret store (section 2c of [`self-host.md`](self-host.md)). The other two can be made anew (everyone signs in again) |
| Config | `packages/*/wrangler.deploy.jsonc`, `.setup/<name>.json` | `bun run setup` recreates them |

R2 content is keyed by its hash, so it is never overwritten. It is only deleted when a file that has been in the trash for 30 days is
purged (daily at 03:00 UTC), and only content nothing else points to.

## Taking a backup

Export D1 as two files (schema and rows), then copy every R2 key listed in D1, one by one.

```bash
set -euo pipefail
N=<name>
CFG=packages/api/wrangler.deploy.jsonc
OUT="$HOME/backups/$N/$(date -u +%Y%m%dT%H%M%SZ)"   # outside the repository
mkdir -p "$OUT/r2"
# 1. D1 (schema and rows in separate files; a single combined file fails to restore, see "What we checked")
bunx wrangler d1 export DB --remote -c "$CFG" --no-data --output "$OUT/d1-schema.sql"
bunx wrangler d1 export DB --remote -c "$CFG" --no-schema --output "$OUT/d1-data.sql"
# 2. The list of R2 keys (version content and images)
bunx wrangler d1 execute DB --remote -c "$CFG" --json \
  --command "SELECT storage_key AS k FROM versions UNION SELECT 'sha256/' || content_hash FROM attachments" \
  | bun -e 'for (const r of JSON.parse(await Bun.stdin.text())[0].results) console.log(r.k)' > "$OUT/r2-keys.txt"
# 3. Copy R2 one object at a time (keys that could not be fetched go to r2-missing.txt)
while read -r k; do
  mkdir -p "$OUT/r2/$(dirname "$k")"
  bunx wrangler r2 object get "$N-files/$k" --remote -c "$CFG" --file "$OUT/r2/$k" < /dev/null > /dev/null 2>&1 \
    || { rm -f "$OUT/r2/$k"; echo "$k" >> "$OUT/r2-missing.txt"; }
done < "$OUT/r2-keys.txt"
wc -l "$OUT/r2-keys.txt"; [ -f "$OUT/r2-missing.txt" ] && wc -l "$OUT/r2-missing.txt" || echo "r2-missing: 0"
```

Check the copy (every object matches the hash in its key):

```bash
cd "$OUT" && bun -e '
const { readFileSync } = require("node:fs")
const { createHash } = require("node:crypto")
let bad = 0
for (const k of readFileSync("r2-keys.txt", "utf8").split("\n").filter(Boolean)) {
  let h = ""
  try { h = createHash("sha256").update(readFileSync(`r2/${k}`)).digest("hex") } catch { console.log("missing:", k); bad++; continue }
  if (k.startsWith("sha256/") && h !== k.slice(7)) { console.log("hash differs:", k); bad++ }
}
console.log(bad === 0 ? "OK: every object is present and matches its key" : `${bad} object(s) missing or different`)'
```

Keep in mind:

- **Always pass `--remote`.** Without it, `wrangler r2 object` and `wrangler d1 export` read the local store (the one `wrangler dev` uses).
- **Backups contain personal data** (e-mails, document content and images, comments, key hashes, sealed link tokens). Store them encrypted,
  do not share them, and delete them when no longer needed. Never keep them inside the repository.
- While D1 is exporting, other requests to that database wait (Cloudflare's docs). Take backups at a quiet time.
- If you run it during the daily 03:00 UTC purge, content deleted before it was copied shows up in `r2-missing.txt`. Avoid that time.
- R2 is copied one object at a time, so it takes time per object (about a second each locally). With many objects, you can instead copy
  the whole `<name>-files` bucket with R2's S3-compatible API and a tool that supports it (such as rclone). That needs an R2 API token,
  and we have not checked this method.
- `room-quarantine/…` (records removed by repair) is not in the list; it is not needed to restore.

## Restoring

### Restore only D1 to an earlier point (Time Travel, within 30 days)

For mistakes such as a large deletion or change, or to undo a migration. It overwrites D1 in place.
**First export the list from "Protections that come back" below.**

```sh
bunx wrangler d1 time-travel info <name>-db                                 # the current bookmark (note it)
bunx wrangler d1 time-travel restore <name>-db --timestamp <time>           # Unix seconds or RFC3339 (e.g. 2026-11-28T09:00:00Z)
# or: bunx wrangler d1 time-travel restore <name>-db --bookmark <bookmark>
```

- The restore prints **a bookmark that undoes it**. Keep it (restoring to it again takes you back).
- Requests in flight are cancelled. Turning on the write freeze first (`WRITE_FREEZE`, section 7 of [`self-host.md`](self-host.md)) is safer.
- **What is not rolled back**:
  - Room content. Document bodies stay **as they are now** (the restored version list in D1 may not match the room's content).
    To take a document's content back, restore one of its versions from the version history in the app.
  - R2. Content added after that point stays (unused if nothing points to it).
  - Files purged from the trash after that point come back in D1, but their content is gone from R2, so they do not open (the room stays
    closed rather than opening empty). Put them back in the trash (we have not checked how this looks in the app).
  - **Every revocation made after that point is undone** (see "Protections that come back" below). Export the list before restoring and redo it afterwards.

### Restore everything into a new deployment (from an export)

When D1 is lost, when you need a point older than 30 days, or to move to another account. Restore from the copy taken above (`$OUT`).
Revocations made after the copy was taken are undone (see "Protections that come back" below). If the current D1 can still be read,
export the list first. If you have more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` to the target account's ID before running
these commands (they refer to resources by name, without a config file).

```bash
set -euo pipefail
N=<name>                 # the new deployment's name (the old name works too, if the old resources are gone)
OUT=<backup folder>
# 1. Create an empty D1 and load the schema, then the rows (the migration records come along, so no migration runs later)
bunx wrangler d1 create "$N-db"
bunx wrangler d1 execute "$N-db" --remote --file "$OUT/d1-schema.sql" -y
bunx wrangler d1 execute "$N-db" --remote --file "$OUT/d1-data.sql" -y
# 2. Create R2 and put the copies back
bunx wrangler r2 bucket create "$N-files"
while read -r k; do
  [ -f "$OUT/r2/$k" ] || continue
  bunx wrangler r2 object put "$N-files/$k" --remote --file "$OUT/r2/$k" < /dev/null > /dev/null
done < "$OUT/r2-keys.txt"
```

3. Run `bun run setup --name <name> …` (section 1 of [`self-host.md`](self-host.md)). It finds D1 and R2 by name and uses them, migrations
   say "No migrations to apply", and it creates KV, deploys the three Workers and sets new secrets.
4. If you kept `LINK_TOKEN_KEY`, put it back (without it, existing public links open but cannot be copied later):
   `bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc` (paste it when asked).
5. Create the Access applications, or point them at the new hostname (section 3 of [`self-host.md`](self-host.md)).
6. What to expect afterwards:
   - Every room starts empty, so each file **starts from its last version** when opened, and the organisation's admins get a "room damaged
     (storage empty)" notice per file. Edits after the last version are not recovered.
   - Everyone signs in again. Agents connected by OAuth will likely need to connect again.
   - Files whose version content is missing from R2 (keys listed in `r2-missing.txt`) do not open (the room stays closed rather than opening empty).
   - Redo the revocations made after the copy (below).

## Protections that come back

Restoring D1 to an earlier point (Time Travel, restoring from a copy, or rolling back after an upgrade) **undoes every revocation, removal
and switch-off made after that point**. Following the guide does not warn you; the protections silently come off.

| What comes back | What happens |
|---|---|
| Revoked shares and public links (`shares.revoked_at`) | A link revoked after a leak opens again |
| People removed from the organisation (`org_members.removed_at`), and role downgrades | Removed people can get in again, or get their old role back |
| Deactivated people (`users.is_active`, `deactivated_at`) | They can sign in again |
| Revoked invitations (`invitations.revoked_at`) | They can be accepted again |
| Revoked API keys and OAuth grants (`revoked_at` in `api_keys`, `oauth_grants`, `oauth_access_tokens`) | They work again |
| Organization rules (external sharing, public links, pages or agents turned off, invite domains narrowed, …) | Back to the earlier rules |
| The audit log | Rolled back too, so what happened in between cannot be traced later |

**Before restoring**, export "revocations after that point" from the current D1 and keep the file encrypted (`<time-ms>` is the restore
point in Unix milliseconds; for example `date -u -d 2026-11-28T09:00:00Z +%s000`, or on macOS
`date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-11-28T09:00:00Z +%s000`):

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --json --command "SELECT 'share' AS what, id, revoked_at AS at FROM shares WHERE revoked_at >= <time-ms> UNION ALL SELECT 'member_removed', org_id || '/' || user_id, removed_at FROM org_members WHERE removed_at >= <time-ms> UNION ALL SELECT 'user_deactivated', id, deactivated_at FROM users WHERE deactivated_at >= <time-ms> UNION ALL SELECT 'invitation', id, revoked_at FROM invitations WHERE revoked_at >= <time-ms> UNION ALL SELECT 'api_key', id, revoked_at FROM api_keys WHERE revoked_at >= <time-ms> UNION ALL SELECT 'oauth_grant', id, revoked_at FROM oauth_grants WHERE revoked_at >= <time-ms> UNION ALL SELECT 'org_rules_changed', id, updated_at FROM orgs WHERE updated_at >= <time-ms>" > revoked-after.json
```

Role downgrades leave no time stamp, so they are not in this list.

**After restoring**, redo the list in the app:

1. With the write freeze still on (section 7 of [`self-host.md`](self-host.md)), revoke keys and grants under "Settings → API keys" and
   "Settings → Connect an agent" (the list of connected agents) (these two work during the freeze).
   The write freeze does not stop reads, so revived shares and public links can be opened during the freeze (changing organization rules
   is a write, so it cannot be done during the freeze).
2. Right after lifting the freeze, **first turn public links off under "Settings → Organization rules"**, then revoke shares and public
   links in the Share dialog, remove or deactivate members, revoke invitations, and fix the other organization rules (if you keep using
   public links, turn them back on after the revocations are done).

Without the list (if the current D1 cannot be read), review every screen for shares, members, keys, connected agents and organization rules.

## What we checked (locally)

On a local D1 and R2 (the miniflare that `wrangler dev` uses, wrangler 4.167), with made-up rows in every table:

- We ran the D1 and R2 parts of "Taking a backup" and "Restore everything into a new deployment" with `--local` instead of `--remote`.
  A second backup taken from the restored copy matched the original (same schema, same rows, no foreign-key violations, R2 content identical
  byte for byte). The only difference was one row of `sqlite_sequence` (the autoincrement record). `migrations apply` after restoring said
  "No migrations to apply".
- **A single combined export** (without `--no-data` / `--no-schema`) failed on an empty D1 with `no such table: main.users` (the export
  creates tables and inserts their rows in name order, so child rows arrive before their parent table exists). Always use two files.
- Loading an export into a D1 that already has the migrations applied fails (the migration records clash). Restore into an empty D1.
- `wrangler r2 object get` created an empty file even when the fetch failed (the commands above delete it and record the key in `r2-missing.txt`).
- `wrangler r2 object` used the local store unless `--remote` was given.
- Rooms (behaviour covered by tests): a room with empty storage starts from the last version and notifies admins. If the version's content
  is missing from R2 or does not match its hash, the room stays closed instead of opening empty. While writes are frozen, it opens empty
  without reading the version and writes nothing.

## Not checked

- Any of the commands above on real Cloudflare (`--remote` export and import, the R2 copy, Time Travel restore, how rooms open afterwards).
- What happens when a version is added to a document whose room content is newer than a D1 restored by Time Travel.
- What happens to agents connected by OAuth and to API keys in a new deployment.
- How long exporting a large D1 (hundreds of MB and up) takes, and behaviour near the `d1 execute --file` limit (5 GiB per Cloudflare's docs).
- Copying R2 as a whole with S3-compatible tools.

Sources (Cloudflare docs): [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
[D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/),
[Durable Objects SQLite point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
[wrangler R2 commands](https://developers.cloudflare.com/workers/wrangler/commands/r2/).
