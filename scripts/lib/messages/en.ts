// Messages of the setup and upgrade CLI (English). Keys and {placeholders} match ja.ts (checked by scripts/messages.test.ts).
// Links to guides point to the English guides (docs/en/*.md).

import type { ja } from './ja'

export const en: Record<keyof typeof ja, string> = {
  // common
  'common.listSep': ', ',
  'common.unknown': 'unknown',
  'common.none': '(none)',
  'common.aborted': 'Stopped (nothing was done).',
  'common.stopped': 'Stopped: {message}',
  'common.langInvalid': '--lang must be ja or en',

  // setup: inputs
  'setup.input.name':
    '--name: 3 to 40 lower-case letters, digits or - (starts with a letter, does not end with -). It prefixes the Worker and resource names',
  'setup.input.nameShort':
    '--name: 3 to 40 lower-case letters, digits or - (starts with a letter, does not end with -)',
  'setup.input.publicOrigin': '--public-origin: https://host only (no path, no trailing /)',
  'setup.input.publicOriginWorkersDev':
    '--public-origin: on workers.dev it must be https://{worker}.<subdomain>.workers.dev (the first label is the Worker name)',
  'setup.input.team': '--access-team-domain: must look like <team>.cloudflareaccess.com',
  'setup.input.email': '--owner-email: not an e-mail address',
  'setup.input.aud': '--access-aud: the AUD of the Access application (64 hex characters)',
  'setup.input.contentOrigin':
    '--content-origin: https://host only, a different origin from the main Worker (use --no-content to skip it)',
  'setup.input.contentOriginWorkersDev':
    '--content-origin: on workers.dev it must be https://{worker}.<subdomain>.workers.dev (the first label is the Worker name)',
  'setup.input.ratelimit': '--ratelimit-base: a positive integer',

  // setup: config files
  'setup.pendingId': '(filled in after it is created)',
  'setup.template.d1': 'the template does not have exactly one D1',
  'setup.template.r2': 'the template does not have exactly one R2',
  'setup.template.kv': 'the template has an unknown KV ({binding}). Add it to scripts/setup.ts',
  'setup.template.noContent': 'the content Worker is not deployed',
  'setup.worker.api': 'main',
  'setup.worker.content': 'content',
  'setup.worker.calc': 'calc',
  'setup.rendered.leftover': 'the {what} config still has a placeholder value: {path}',
  'setup.rendered.content': 'content config: {problem}',
  'setup.rendered.contentLogs': 'content config: keep observability and logpush off',
  'setup.rendered.contentOrigin': 'CONTENT_ORIGIN differs between the main and the content config',
  'setup.file.header':
    '// Deployment config written by bun run setup from {example}. Keep it out of git (it contains your account resource IDs).\n// The template and wrangler.jsonc explain the fields. Values you add or change by hand are kept by the next bun run setup or upgrade\n// (values setup manages, such as names, origins, resources and rate limits, are rewritten from your inputs; see MANAGED in scripts/setup.ts).',
  'setup.current.jsonc': 'it cannot be read as JSONC',
  'setup.current.notObject': 'its top level is not an object',
  'setup.current.varsNotObject': 'vars is not an object',
  'setup.versionMismatch':
    'The deployed version ({deployed}) differs from this code ({code}). To change versions use `bun run upgrade` (to go back, `bun run upgrade --rollback`)',
  'setup.redacted': '[redacted]',
  'setup.listUnreadable': 'could not read the {what} list',
  'setup.missingFile': '{path} is missing',

  // setup: carrying over hand-made settings
  'setup.carry.unreadable':
    'Cannot carry over hand-added settings because {file}: {problem}. Fix it, or back it up, delete it and run again (deleting loses the hand-added settings)',
  'setup.carry.foreign':
    '{file} is the config of another deployment (Worker {worker}). Stopped so as not to carry it over. Back it up elsewhere, delete it and run again',
  'setup.carry.conflict':
    '{paths} in {file} cannot be carried over: {why}. Set them back to the template (wrangler.example.jsonc) values and run, then change them by hand again and run (from then on they are carried over)',
  'setup.carry.whyBoth': 'both your hand edit and the template changed them',
  'setup.carry.whyUnknown': 'cannot tell whether you or the template changed them (no record of the previous render)',
  'setup.carry.carried': 'carry over (added or changed by hand): {paths} in {file}',
  'setup.carry.unsure':
    'no record of the previous render, so it cannot tell a template change from a hand edit; keeping the current file value (edit it by hand to take the new version value): {paths} in {file}',
  'setup.carry.overwritten':
    'rewritten from your inputs (setup manages these; change them with setup flags): {paths} in {file}',
  'setup.carry.limit':
    '{key} in {file} is neither a string nor an integer of 0 or more. It is deployed as is, but the main Worker treats it as unreadable and closes (0 / off). Fix the config',
  'setup.carry.freeze':
    'The write freeze (WRITE_FREEZE) stays on. To lift it, set it to "0" in the config file and run again',
  'setup.carry.projectsKeptOff':
    'This deployment was set up by an earlier version, so the projects switch (PROJECTS_MODE) is not added to {file} (it stays off). To use projects, add "PROJECTS_MODE": "on" to vars and run again (docs/en/upgrade.md, "The projects switch")',
  'setup.carry.projectsReusedD1':
    'The D1 database already exists, but neither the saved record (.setup/) nor {file} is here (.setup/ was lost, or this is another machine). So that a running deployment does not change without notice, the projects switch (PROJECTS_MODE) is not added (it stays off). To use projects, add "PROJECTS_MODE": "on" to vars and run again (docs/en/upgrade.md, "The projects switch")',

  // setup: plan
  'setup.warn.sameSiteWorkersDev':
    'The content Worker and the main Worker are both under {site} (the same registrable domain). To separate them, put the main Worker on your own domain, or the content Worker on the workers.dev of another account (packages/content/README.md)',
  'setup.warn.sameSite':
    'The content Worker seems to share a registrable domain with the main Worker. Put it on another registrable domain (if the main Worker is on your own domain, a workers.dev hostname is fine for content; packages/content/README.md)',
  'setup.warn.noAud':
    'No ACCESS_AUD yet. After deploying, create the Access application and run again with --access-aud (until then sign-in answers 503)',
  'setup.warn.customDomain':
    '{host} is a custom domain. Its zone must be in the same account (deploying creates the DNS record)',
  'setup.res.d1Note': 'runs the migrations in packages/api/drizzle',
  'setup.res.doNote': 'with SQLite. Cloudflare creates them when the main Worker is deployed',
  'setup.res.cron': 'Cron triggers',
  'setup.res.cfCreates': 'Cloudflare creates them when the main Worker is deployed',
  'setup.res.ratelimit': 'Rate limits',
  'setup.res.ratelimitNote': 'namespace_id. Cloudflare creates them when the main Worker is deployed',
  'setup.res.range': '{from}-{to}',
  'setup.workers.noUrl': '(no public route)',
  'setup.workers.calcNote': 'calc. Only the main Worker binding CALC calls it',
  'setup.workers.contentNote': 'content (the page frame). Do not put it behind Access',
  'setup.workers.apiNote': 'main (app, API, MCP, rooms). Protected by Access',
  'setup.plan.name': 'Deployment name: {name}',
  'setup.plan.resources': 'Resources to create (an existing one with the same name is reused):',
  'setup.plan.binding': ' (binding {binding})',
  'setup.plan.workers': 'Workers to deploy (in this order):',
  'setup.plan.workerConfig': ' (config {config})',
  'setup.plan.secrets':
    'Secrets to set (values are 32 random bytes, never printed, logged or written to a file; existing names are not replaced):',
  'setup.plan.files': 'Files to write (kept out of git):',
  'setup.plan.carry': 'From the current config files (values not shown):',
  'setup.plan.projects': 'Projects (PROJECTS_MODE): {mode}',
  'setup.plan.projectsOn': 'on (the default for new deployments; to turn it off, see docs/en/self-host.md section 7e)',
  'setup.plan.projectsOff':
    'off (to use projects, add "PROJECTS_MODE": "on" to vars in the config file and run again; docs/en/self-host.md section 7e)',
  'setup.plan.warnings': 'Notes:',
  'setup.plan.problems': 'To fix (cannot deploy as is):',

  // setup: Access steps
  'setup.access.title':
    'Cloudflare Access setup (by hand, in Zero Trust → Access → Applications; docs/en/self-host.md section 3):',
  'setup.access.protect':
    '1. "protect" application (Self-hosted): destination {host} (no path = everything). The policy allows only the e-mails you want (include {email}).',
  'setup.access.protectCookie':
    'In the cookie settings, turn HTTP Only on. Do not connect an identity provider that does not verify e-mail.',
  'setup.access.bypass': '2. "pass-through" application (Bypass, Everyone): only these paths on {host}:',
  'setup.access.bypassNot': 'Do not add /oauth/authorize or /api.',
  'setup.access.content': '3. Do not put the content Worker ({host}) behind Access.',
  'setup.access.audThen': 'Then pass the AUD (Application Audience (AUD) Tag) of application 1 and run again:',
  'setup.access.check': 'Check (without signing in):',
  'setup.access.toAccess': '302 (to Access)',
  'setup.access.firstOwner':
    'First, the person with {email} opens {origin} and signs in (that person becomes the owner).',

  // setup: deploying
  'setup.failed': '{what} failed (wrangler {cmd})',
  'setup.what.d1List': 'listing D1',
  'setup.what.d1Create': 'creating D1 {name}',
  'setup.what.kvList': 'listing KV',
  'setup.what.kvCreate': 'creating KV {name}',
  'setup.what.r2List': 'listing R2',
  'setup.what.r2Create': 'creating R2 {name}',
  'setup.what.migrations': 'D1 migrations',
  'setup.what.deployContent': 'deploying the content Worker ({name})',
  'setup.what.deployApi': 'deploying the main Worker ({name})',
  'setup.what.secretList': 'listing secrets',
  'setup.what.secrets': 'secret',
  'setup.log.create': 'create: {what}',
  'setup.log.exists': 'exists: {what}',
  'setup.idUnreadable': 'could not read the ID of {what}',
  'setup.fixInputs': 'Fix the inputs:',
  'setup.fixRendered': 'Fix the generated config:',
  'setup.step.login': '1. Check the login',
  'setup.notLoggedIn': 'wrangler is not logged in. Run `bunx wrangler login`, then run again',
  'setup.step.resources': '2. Resources',
  'setup.step.config': '3. Config files',
  'setup.log.wrote': 'wrote: {file}',
  'setup.log.same': 'unchanged: {file}',
  'setup.step.migrationsSkip': '4. D1 migrations (skipped; only the code goes back to the earlier version)',
  'setup.step.migrations': '4. D1 migrations',
  'setup.step.deploy': '5. Deploy',
  'setup.log.done': 'already done: {name}',
  'setup.calcFailed': 'could not deploy the calc Worker ({name})',
  'setup.contentBuildFailed': 'could not build the content Worker bundle',
  'setup.webBuildFailed': 'could not build the app',
  'setup.step.secrets': '6. Secrets',
  'setup.log.secretExists': 'exists (not replaced): {name}',
  'setup.secretShape': 'the generated secret has the wrong shape',
  'setup.secretFailed': 'could not set secret {name}',
  'setup.log.secretPut': 'set: {name}',
  'setup.step.next': '7. What to do next by hand',

  // setup: command line
  'setup.ask.name': 'Deployment name (lower-case letters, digits, -; e.g. pages)',
  'setup.ask.publicOrigin': 'App URL (e.g. https://pages.example.com)',
  'setup.ask.team': 'Access team domain (<team>.cloudflareaccess.com)',
  'setup.ask.owner': 'E-mail of the first owner',
  'setup.ask.content':
    'Content Worker URL (e.g. https://<name>-content.<subdomain>.workers.dev; leave empty to skip it)',
  'setup.missing.content': '--content-origin or --no-content',
  'setup.missing': 'Missing values: {list}',
  'setup.nameMismatch': 'the name differs from the state file',
  'setup.dryRunDone': '--dry-run: nothing was created in Cloudflare and no files were written.',
  'setup.confirm': 'Deploy like this? (yes/no)',
  'setup.retry': 'Fix it and run `bun run setup` again (finished steps are skipped).',

  // upgrade: plan
  'upgrade.codeVersionUnreadable': 'cannot read the version of this code (version in package.json)',
  'upgrade.noVersion':
    'The state file has no deployed version (setup from before TO-5). All changelog entries are shown',
  'upgrade.older':
    'This code ({to}) is older than the deployed version ({from}). To go back, add --rollback (migrations are not run; docs/en/self-host.md section 2b)',
  'upgrade.olderLegacy':
    'The deployed version {from} may use the numbering from before 2026-12-20. Versions 1.0.0 to 3.0.0 were renumbered 0.1.0 to 0.3.0 (docs/en/upgrade.md, "Renumbering")',
  'upgrade.legacyVersion': '{legacy} (old number; {version} in the new numbering)',
  'upgrade.rollbackNotOlder':
    '--rollback is only for code older than the deployed version ({from}) (this code is {to})',
  'upgrade.noChangelog': 'CHANGELOG.md is missing',
  'upgrade.breaking':
    'There are breaking changes ({what}). Read "### {heading}" (breaking changes) in CHANGELOG.md, do the manual steps, then add --allow-major',
  'upgrade.breakingChangelog': 'changelog',
  'upgrade.rollbackBreaking':
    'There are breaking changes in the versions you roll back over ({versions}). The earlier code may not work. To roll back D1 too, use time-travel restore with the saved bookmark',
  'upgrade.migrationRule': 'migration rules: {problem}',
  'upgrade.noMigrations':
    'The state file has no applied migrations. The real run asks D1 which to apply (wrangler skips applied ones)',
  'upgrade.kind.same': 'same version; run again',
  'upgrade.kind.older': 'back to an older version (code only)',
  'upgrade.kind.major': 'major (breaking changes)',
  'upgrade.kind.minor': 'minor (additions)',
  'upgrade.kind.minorBreaking': 'minor (0.x, with breaking changes)',
  'upgrade.kind.patch': 'patch (fixes)',
  'upgrade.kind.unknown': 'deployed version unknown',
  'upgrade.plan.versions': 'Deployed version: {from} → this code: {to} ({kind})',
  'upgrade.plan.breaking': 'Breaking changes ("### {heading}" in CHANGELOG.md, read first):',
  'upgrade.plan.lost': 'Versions removed by rolling back (CHANGELOG.md):',
  'upgrade.plan.between': 'Versions in between (CHANGELOG.md):',
  'upgrade.plan.change': '{version} ({date})',
  'upgrade.plan.unreleased': 'unreleased',
  'upgrade.plan.pendingRollback': 'Migrations to apply: none (not run when rolling back; D1 stays as is)',
  'upgrade.plan.pending': 'Migrations to apply (difference from the state file record):',
  'upgrade.plan.order': 'Steps:',
  'upgrade.plan.step1':
    '1. Check the login → resources (create only what the new version adds) → rewrite the config files (values added or changed by hand are carried over)',
  'upgrade.plan.step2': '2. Take the current D1 {d1} bookmark (Time Travel) and save it in {file}',
  'upgrade.plan.step3Rollback': '3. Do not run migrations',
  'upgrade.plan.step3': '3. Run migrations not yet applied (forward only)',
  'upgrade.plan.step4': '4. Deploy: {order}',
  'upgrade.plan.step5': '5. Set only secrets the new version adds (existing secrets are not replaced)',
  'upgrade.plan.problems': 'To fix (will not upgrade as is):',

  // upgrade: real run
  'upgrade.refuse': 'Not upgrading:',
  'upgrade.log.timeTravel': 'D1 restore point (Time Travel): {d1}',
  'upgrade.bookmarkFailed':
    'could not get the current bookmark of D1 {d1} (migrations are not run without saving a restore point)',
  'upgrade.log.bookmark': 'bookmark: {bookmark} ({at})',
  'upgrade.log.savedAt': 'saved in: upgrades in {file}',
  'upgrade.log.restore': 'to roll back D1 too: {cmd}',
  'upgrade.log.restoreNote': '(all writes after it are lost; available for 30 days on Workers Paid, 7 days on Free)',
  'upgrade.ask.bookmark': 'Did you save this bookmark? (yes/no)',
  'upgrade.abortedBeforeMigrations': 'Stopped (before migrations; what is deployed is unchanged)',
  'upgrade.appliedUnreadable': 'could not read the migrations applied to D1',
  'upgrade.ahead':
    'D1 has migrations applied that this code does not have: {list} (D1 is newer; to go back, use --rollback)',
  'upgrade.log.ahead': 'migrations in D1 but not in this code (left as is while rolling back): {list}',
  'upgrade.unappliedUnreadable': 'could not read the migrations not yet applied',
  'upgrade.log.pending': 'migrations to apply: {list}',
  'upgrade.none': 'none',
  'upgrade.log.finished': 'upgraded: {from} → {to}',
  'upgrade.log.finishedRollback': 'rolled back: {from} → {to}',

  // upgrade: command line
  'upgrade.needName': '--name is required (it can be omitted when .setup/ has exactly one state file)',
  'upgrade.noState': '{file} is missing. Start with `bun run setup`',
  'upgrade.caution': 'migration to review (not refused): {caution}',
  'upgrade.fixConfig': 'Fix the config (cannot deploy as is):',
  'upgrade.dryRunDone': '--dry-run: nothing was created or changed in Cloudflare and no files were written.',
  'upgrade.confirm': 'Upgrade? (yes/no)',
  'upgrade.confirmRollback': 'Roll back? (yes/no)',
  'upgrade.retry': 'Fix it and run `bun run upgrade` again (finished steps are skipped).',

  // migrations to review (cautionStatements in scripts/lib/release.ts)
  'release.caution.uniqueIndex':
    'a unique index on the existing table {table} (INSERT and UPDATE from the previous version code may be refused)',
  'release.caution.trigger':
    'a refusing trigger on the existing table {table} (writes from the previous version code may be refused)',
  'release.caution.updateWithoutWhere': 'an UPDATE without WHERE (changes the value in every row)',

  // version and migration rules (scripts/lib/release.ts) and check-release
  'release.changelog.heading':
    'heading has the wrong form: "{line}" (use "## 1.2.3 — 2026-12-01" or "## 1.2.3 — {unreleased}"; "{unreleased}" means unreleased)',
  'release.changelog.packageVersion': 'version in package.json is not a version number: "{version}"',
  'release.changelog.noEntries': 'there are no version entries',
  'release.changelog.topMismatch': 'the top entry ({top}) differs from version in package.json ({version})',
  'release.changelog.badVersion': '{version}: not a version number',
  'release.changelog.duplicate': '{version}: there are two entries',
  'release.changelog.unreleasedNotTop': '{version}: "{unreleased}" (unreleased) is only allowed on the top entry',
  'release.changelog.breakingNotFirst': '{version}: "### {heading}" (breaking changes) must come first in the entry',
  'release.changelog.breakingEmpty': '{version}: "### {heading}" (breaking changes) has no items',
  'release.changelog.notNewer': '{version}: not newer than the entry below ({older})',
  'release.changelog.majorWithoutBreaking':
    '{version}: major was raised but there is no "### {heading}" (breaking changes)',
  'release.changelog.breakingWithoutMajor':
    '{version}: there are breaking changes but major was not raised (from {older})',
  'release.changelog.breakingWithoutMinor':
    '{version}: there are breaking changes but the 0.x minor was not raised (from {older}; before 1.0.0, breaking changes go in 0.N.0)',
  'release.unsafe.dropTable': 'DROP TABLE (drops or rebuilds a table)',
  'release.unsafe.rename': 'RENAME (renames a table or column; a sign of a rebuild)',
  'release.unsafe.alterDrop': 'ALTER TABLE … DROP (drops a column the previous version code reads)',
  'release.unsafe.dropIndex':
    'DROP INDEX / TRIGGER / VIEW (removes uniqueness or guards the previous version relies on)',
  'release.unsafe.pragma': 'PRAGMA (turns off foreign keys or schema checks)',
  'release.unsafe.deleteFrom': 'DELETE FROM (deletes rows)',
  'release.unsafe.replace': 'REPLACE (deletes and reinserts rows; CASCADE runs)',
  'release.unsafe.notNullWithoutDefault':
    'adds a NOT NULL column without DEFAULT (INSERT from the previous version code is refused)',
  'release.unsafe.newTable': 'a __new_ table (the drizzle-kit rebuild pattern)',
  'release.migration.badName': '{name}: wrong name form (NNNN_lowercase.sql)',
  'release.migration.badNumber':
    '{name}: the number is not {number} (a gap or a duplicate; when parallel work collides, whoever merges later renumbers)',
  'release.migration.journalUnreadable': 'cannot read meta/_journal.json',
  'release.migration.journalMismatch': 'meta/_journal.json does not match the files (journal {journal}, files {files})',
  'release.migration.journalIdx': 'meta/_journal.json: the idx of {tag} is not {idx}',
  'release.migration.unsafe': '{name}: {rule}. See the rules in packages/api/drizzle/README.md',
  'release.migration.releasedUnreadable': 'cannot read released.json',
  'release.migration.releasedMissing': '{name}: a migration in the baseline release is missing (do not delete it)',
  'release.migration.releasedChanged':
    '{name}: a migration in the baseline release was changed (it will not run where it is already applied; add it under a new number)',
  'release.migration.releasedOrder': 'the migrations in released.json are not the first files in order',
  'release.migration.releasedLast': 'released.json: lastMigration ({last}) is not the last one in the list',
  'release.migration.releasedCommit': 'released.json: commit is not 40 hex characters',
  'release.migration.releasedVersion': 'released.json: version is not a version number',
  'release.migration.caution': '{name}: {caution}',
  'checkRelease.recordUsage':
    '--record needs --commit <40 hex characters>, and --version <x.y.z> for a released version',
  'checkRelease.recorded': 'wrote released.json ({count} migrations, baseline {commit})',
  'checkRelease.failed':
    'The version and migration rules are broken (packages/api/drizzle/README.md, scripts/lib/release.ts):',
  'checkRelease.caution':
    'check-release: to review (not refused; check it with bun run check:upgrade, which runs the previous version tests): {caution}',
  'checkRelease.ok': 'check-release: {count} migrations, version {version}, rules followed',

  // deploying the calc Worker (packages/calc/scripts/deploy.ts)
  'calc.unknownKey': 'the calc Worker config has "{key}" (it must not have bindings, storage, vars or routes)',
  'calc.workersDev': '"workers_dev": false is missing (it would get a workers.dev route)',
  'calc.previewUrls': '"preview_urls": false is missing (it would get per-version routes)',
  'calc.noName': '"name" is missing',
  'calc.cpu': '"limits.cpu_ms" is missing or above {max}',
  'calc.noBinding':
    'the main config has no CALC binding (sheet calculations would return no results; if you do not deploy calc, you do not need this step)',
  'calc.twoBindings': 'the main config has two CALC bindings',
  'calc.bindingMismatch': 'the main CALC binding points to {service}, not to the calc Worker name ({name})',
  'calc.usage':
    'Usage: bun packages/calc/scripts/deploy.ts --config <calc Worker config> --main-config <main config> [--dry-run] [--lang=ja|en]',
  'calc.refused': 'Stopped without deploying:',
  'calc.dryRunDone': 'Bundled and checked (not deployed).',
  'calc.deployed':
    'Deployed: {name}. Next, deploy the main Worker (docs/en/self-host.md section 2). Check that it has no public route: "Domains & Routes" in the Cloudflare dashboard is empty.',
}
