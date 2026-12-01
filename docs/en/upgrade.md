# Upgrading and rolling back

日本語: [`docs/upgrade.md`](../upgrade.md)

Run commands from the **repository root**. `<name>` is your deployment name and the config is `packages/api/wrangler.deploy.jsonc`
([`self-host.md`](self-host.md)).

## Versions

Versions are `major.minor.patch` (`version` in the root `package.json`). Changes per version are in [`CHANGELOG.md`](../../CHANGELOG.md).
**Breaking changes** (something to do by hand before upgrading, or a change the previous version's code cannot run on) are listed first
in that version's section, under `### 壊す変更` (Breaking changes).

- patch: fixes only. Configuration and migration steps do not change.
- minor: features or migrations added. Migrations are written so that the previous version's code still works (rolling back means
  deploying the previous code only).
- major: has breaking changes.

Migrations (D1 schema changes) **only go forward**. Migrations that rebuild a table (`DROP TABLE`, `RENAME`, …) are not allowed;
`bun run lint` refuses them, because foreign-key cascades would delete versions, shares, comments and other rows
(`packages/api/drizzle/README.md`).

## Upgrading (deployed with `bun run setup`)

```sh
git pull                      # get the new version (or check out its tag)
bun install --frozen-lockfile
bun run upgrade --dry-run --name <name>   # prints the current and new versions, the changelog in between, the migrations and the order; touches nothing
bun run upgrade --name <name>
```

- `bun run upgrade` stops if `.setup/<name>.json` (written by `bun run setup`) is missing. If you deployed by hand, see "Upgrading by hand".
- **Before migrating it takes a D1 Time Travel bookmark**, stores it in `.setup/<name>.json` and prints it. If it cannot get one, it stops.
  You use the bookmark to roll back (below).
- Order: resources (only ones the new version adds) → rewrite the config files → D1 bookmark → pending migrations → calc → content → main →
  only secrets the new version adds (existing secrets are not replaced).
- For a major upgrade (breaking changes), read and do what "Breaking changes" in `CHANGELOG.md` says, then add `--allow-major`.
- If it stops, run it again; it continues.
- Before big changes, also back up D1 and R2 ([`backup.md`](backup.md); Time Travel only restores D1).

### Settings you added by hand

`bun run setup`, `bun run upgrade` and `bun run upgrade --rollback` rebuild `packages/*/wrangler.deploy.jsonc` from the template
(`wrangler.example.jsonc`) and your inputs every time, but **they keep settings you added or changed by hand** (`WRITE_FREEZE`, the e-mail
settings `MAIL_PROVIDER`, `MAIL_FROM` and the `send_email` binding, the `LIMIT_*` limits, and anything else not in the template).
The names of the kept settings are printed when you run them (and with `--dry-run`); values are not printed. If the write freeze is on,
it says so.

- Values that setup sets (names, origins, Access values, the first owner, resource IDs, the calc Worker's name, rate limits) are rewritten
  from your inputs even if you changed them by hand (their names are printed). Change them with `bun run setup` options.
- If you changed a setting that the new version's template also changed, it stops without rewriting anything and prints its name. Set it
  to the template's value, run again, then change it by hand again and run once more (from then on it is kept).
- It also stops if the config cannot be read, or belongs to another deployment (a different Worker name).
- Deleting the config file loses the settings you added by hand. Comments (`//` lines) in the file are dropped when it is rebuilt
  (values are kept).
- Without the earlier record (`.setup/<name>.json`), a value that is also in the template but differs is kept from your file, and its name
  is printed with a note that it cannot tell whether you or the template changed it. Edit it by hand if you want the new version's value.

## Upgrading by hand

1. Note a point to restore to: `bunx wrangler d1 time-travel info <name>-db` (note the time or bookmark it prints).
2. See which migrations are pending: `bunx wrangler d1 migrations list DB --remote -c packages/api/wrangler.deploy.jsonc`.
3. Apply migrations, then deploy the Workers (**migrations before code**; order calc → content → main; commands in section 2 of
   [`self-host.md`](self-host.md)). Apply migrations only with `migrations apply` (running a migration file with `d1 execute --file`
   leaves no record, and the next apply fails). If everything is applied, it says "No migrations to apply".
   ```sh
   bunx wrangler d1 migrations apply DB --remote -c packages/api/wrangler.deploy.jsonc
   ```
4. Deploy the same version of the main and calc Workers (otherwise the calc Worker refuses).

### Checks per migration

**0007 (new kind column `kind_v2`)**: adds one column and copies the kind; no table is rebuilt (one UPDATE per `artifacts` row).
After applying it, check that this is empty (`n` is 0 and `foreign_key_check` returns nothing):

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT count(*) AS n FROM artifacts WHERE kind <> (CASE WHEN kind_v2 IN ('sheet','slides') THEN 'page' ELSE kind_v2 END); PRAGMA foreign_key_check"
```

**0013 (organization rules)**: only adds columns. Organisations from before the upgrade behave as before (everything on, only admins
invite, no limits).

**0014 (when the email was last checked)**: only adds one column to `users`. A self-hosted (Access) deployment does not use it and
leaves it empty. Nothing to do by hand.

## Rolling back

### Code only (the usual way)

If you deployed with `bun run setup`, check out the previous version and use `--rollback` (no migrations run, D1 stays as it is; the
previous code is deployed again):

```sh
git checkout <previous version tag>
bun install --frozen-lockfile
bun run upgrade --rollback --dry-run --name <name>
bun run upgrade --rollback --name <name>
```

`--rollback` only works with code older than the deployed version (with the same or a newer version it stops and says so). If you deployed
by hand, deploy calc → content → main from the previous version's code (no migrations).

Migrations are written so the previous version's code keeps working, so D1 can stay as it is. Known behaviour:

- Rolling back to code from before 0007 after applying it: the old code reads the old `kind` column. Sheets and slides look like `page` and
  writes to them are refused (they do not open as documents). Rows the old code creates get the new column filled in by a trigger, so a board
  never turns into a document after upgrading again. But **copying** a sheet or slides with the old code creates the copy as `page` in the old
  column, and it stays `page` after upgrading (the original is fine). Do not copy sheets or slides while rolled back.
- After an upgrade, sheet writes from people who still have the previous version's app open are refused and the page reloads.

### Restore D1 to an earlier point

Restore to the bookmark taken before the upgrade (`bookmark` under `upgrades` in `.setup/<name>.json`, or the time you noted).
**Every D1 write after that point is lost**, including revocations made since (shares, public links, members, keys, grants,
invitations, organization rules). Room content and R2 are not rolled back (see "Restore only D1 to an earlier point" and
"Protections that come back" in [`backup.md`](backup.md)).

Use this order (so new code never runs on a D1 with the old schema):

1. Turn on the write freeze (`WRITE_FREEZE` set to `"1"`, section 7 of [`self-host.md`](self-host.md)).
2. Export the list from "Protections that come back" in [`backup.md`](backup.md).
3. **Roll the code back first** (`--rollback` above; the previous version's code works on the newer D1 by rule).
   The write freeze stays on (`--rollback` keeps hand-added settings too; see "Settings you added by hand" above). Check that it prints
   "書き込み止め（WRITE_FREEZE）は入ったまま置く" (the write freeze stays on). **If it does not** (rolling back to an older version
   that does not keep hand-added settings), the freeze has been lifted. Right away, set `WRITE_FREEZE` back to `"1"` in
   `packages/api/wrangler.deploy.jsonc` and redeploy with `bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc` (put back other
   hand-added settings such as e-mail too).
4. Restore D1:
   ```sh
   bunx wrangler d1 time-travel restore <name>-db --bookmark <bookmark>
   # or: bunx wrangler d1 time-travel restore <name>-db --timestamp <time (Unix seconds or RFC3339)>
   ```
   The restore command prints a bookmark that undoes it; keep it.
5. Redo the revocations from step 2 (in the order in [`backup.md`](backup.md): keys and grants during the freeze; after lifting it, first
   turn public links off in the organization rules, then fix shares, members, invitations and rules). The write freeze does not stop reads,
   so revived shares and public links can be opened from the moment D1 is restored. Keep this window short.

### Undoing 0007 itself (drops the column; not recommended)

Sheets and slides lose their kind (they become `page`). No table is rebuilt:

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "DROP TRIGGER IF EXISTS artifacts_kind_fixed; DROP TRIGGER IF EXISTS artifacts_kind_pair_insert; DROP TRIGGER IF EXISTS artifacts_kind_from_legacy; DROP TRIGGER IF EXISTS artifacts_kind_pair_update; ALTER TABLE artifacts DROP COLUMN kind_v2; DELETE FROM d1_migrations WHERE name = '0007_kinds.sql'"
```

Checked on a local D1: rows and foreign keys come back as before, and the migration can be applied again.

**Never run SQL that rebuilds a table (`DROP TABLE` and `RENAME`) on D1.** Foreign-key cascades delete versions, shares, comments and
other rows.
