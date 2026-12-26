// 新しい版に上げる（セルフホスト。TO-5。SPEC v08 の 8.3「更新」）。`bun run setup` を流し直す形で、前に版の確かめと、
// D1 の戻せる時点（Time Travel）の控えを足したもの。状態は setup と同じ `.setup/<名前>.json`。
//
//   bun run upgrade --dry-run [--name …]     今の版・新しい版・版の記録・当てる移行・する順を出すだけ（Cloudflare に触らない。
//                                            ログインも要らない。ファイルも書かない）
//   bun run upgrade [--name …] [--yes]       上げる（`wrangler login` の後。端末なら、控えたかを聞く）
//   bun run upgrade --allow-major            major を上げる（壊す変更。CHANGELOG.md の「### 壊す変更」を読んでから）
//   bun run upgrade --rollback               コードだけを前の版に戻して置く（移行は流さない。D1 はそのまま）
//
// 出力の言語は setup と同じ（--lang=ja|en → LC_ALL・LANG → 英語。scripts/lib/messages）。
//
// 順（どこで止まっても、もう一度流せば続きから。setup と同じく、今あるものを先に見る）:
//   1. 今の版（状態のファイル）と、このコードの版（根の package.json）を比べる。古い版へは --rollback だけ。major は --allow-major
//   2. 版の記録（CHANGELOG.md）の、間の版の節を出す（壊す変更を先に）
//   3. 移行の決まり（scripts/lib/release.ts）を確かめる。外れていれば、何もせずに止まる
//   4. ログイン → 置き場（新しい版で足したものだけ作る）→ 設定のファイル
//   5. **D1 の今の時点の印（Time Travel）を出して、状態のファイルに控える**（端末なら、控えたかを聞く）。取れなければ止まる
//   6. 当たっていない移行を出して、流す（前へだけ。--rollback では流さない）
//   7. 計算 → 中身 → 本体の順に置く → 足りない秘密だけ入れる
//   8. 置き終えた版を、状態のファイルに書く
//
// 戻すとき（docs/self-host.md の 2b）: 前の版のコードを取り出して `bun run upgrade --rollback`。移行は、1つ前の版のコードでも
// 動く形で書く決まり（`bun run check:upgrade` が見張る）なので、D1 はそのままでよい。D1 ごと戻すのは、5 で控えた印で
// `wrangler d1 time-travel restore`（その後の書き込みは全部消える）。

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'
import { type MessageKey, resolveLang, setLang, t } from './lib/messages'
import {
  BREAKING_HEADING,
  bumpKind,
  checkMigrations,
  migrationCautions,
  entriesBetween,
  parseChangelog,
  parseVersion,
  pendingAfter,
  readDeployedVersion,
  versionSchemeMark,
} from './lib/release'
import {
  arg,
  type Deps,
  DEPLOY,
  formatCarry,
  type Inputs,
  loadState,
  makePlan,
  names,
  readExamples,
  readMigrationNames,
  readCurrent,
  readPackageVersion,
  realDeps,
  resolveInputs,
  runSetup,
  SetupError,
  STATE_DIR,
  type State,
  statePath,
  type UpgradeRecord,
} from './setup'
import { readMigrationSet } from './check-release'

export interface UpgradeFlags {
  dryRun: boolean
  allowMajor: boolean
  rollback: boolean
}

export interface UpgradePlan {
  /** 置いた版（新番号。印の無い状態の旧番号は読み替えた値）。 */
  from: string | null
  /** 旧番号から読み替えたときの、状態のファイルの字（読み替えなければ null）。 */
  fromLegacy: string | null
  to: string
  kind: ReturnType<typeof bumpKind> | 'unknown'
  /** 間の版の節（新しい順）。戻すときは、戻す前の版までの節（戻すと無くなるもの）。 */
  changes: { version: string; date: string | null; breaking: string[]; body: string }[]
  /** 当てる移行（状態のファイルの記録との差。本当の回では D1 に聞く）。 */
  pending: string[]
  problems: string[]
  warnings: string[]
}

/** 上げる計画（Cloudflare に触らない）。 */
export function makeUpgradePlan(
  state: State,
  to: string | null,
  changelog: string | null,
  migrationNames: string[] | null,
  migrationProblems: string[],
  flags: UpgradeFlags,
): UpgradePlan {
  const problems: string[] = []
  const warnings: string[] = []
  const deployed = readDeployedVersion(state.version, state.versionScheme)
  const from = deployed.version
  const fromLegacy = deployed.legacy
  if (to === null || !parseVersion(to)) {
    problems.push(t('upgrade.codeVersionUnreadable'))
    return { from, fromLegacy, to: to ?? '?', kind: 'unknown', changes: [], pending: [], problems, warnings }
  }
  const fv = from ? parseVersion(from) : null
  const kind = fv ? bumpKind(fv, parseVersion(to) as NonNullable<ReturnType<typeof parseVersion>>) : 'unknown'
  if (from === null) warnings.push(t('upgrade.noVersion'))
  if (kind === 'older' && !flags.rollback) {
    problems.push(t('upgrade.older', { to, from: from ?? t('common.unknown') }))
    // 印の無い状態で、表に無い版（旧番号の版を手で書いた、など）。番号の付け直しを案内する。
    if (from !== null && !deployed.marked && fromLegacy === null) problems.push(t('upgrade.olderLegacy', { from }))
  }
  if (flags.rollback && kind !== 'older')
    problems.push(t('upgrade.rollbackNotOlder', { from: from ?? t('common.unknown'), to }))
  const entries = changelog === null ? [] : parseChangelog(changelog).entries
  if (changelog === null) warnings.push(t('upgrade.noChangelog'))
  const changes = (flags.rollback ? entriesBetween(entries, to, from ?? to) : entriesBetween(entries, from, to)).map(
    (e) => ({ version: e.version, date: e.date, breaking: e.breaking, body: e.body }),
  )
  const breaking = changes.flatMap((c) => c.breaking)
  if (!flags.rollback && (kind === 'major' || breaking.length > 0) && !flags.allowMajor)
    problems.push(
      t('upgrade.breaking', {
        what: kind === 'major' ? `major ${from} → ${to}` : t('upgrade.breakingChangelog'),
        heading: BREAKING_HEADING,
      }),
    )
  if (flags.rollback && breaking.length > 0)
    warnings.push(
      t('upgrade.rollbackBreaking', {
        versions: changes
          .filter((c) => c.breaking.length)
          .map((c) => c.version)
          .join(', '),
      }),
    )
  for (const p of migrationProblems) problems.push(t('upgrade.migrationRule', { problem: p }))
  const pending = flags.rollback || migrationNames === null ? [] : pendingAfter(migrationNames, state.migrations ?? [])
  if (!flags.rollback && state.migrations === undefined) warnings.push(t('upgrade.noMigrations'))
  return { from, fromLegacy, to, kind, changes, pending, problems, warnings }
}

/** 計画の文に出す、置いた版（旧番号なら「1.0.1（旧番号。新番号の 0.1.1）」）。 */
export function fromText(plan: Pick<UpgradePlan, 'from' | 'fromLegacy'>): string {
  if (plan.from === null) return t('common.unknown')
  return plan.fromLegacy ? t('upgrade.legacyVersion', { legacy: plan.fromLegacy, version: plan.from }) : plan.from
}

export function formatUpgradePlan(plan: UpgradePlan, inp: Inputs, flags: UpgradeFlags): string[] {
  const out: string[] = []
  out.push(t('setup.plan.name', { name: inp.name }))
  const breaking = plan.changes.filter((c) => c.breaking.length)
  // 1.0.0 までは、壊す変更も minor で入る（0.■.0）。「足し」とだけ出して、下の壊す変更と食い違わせない。
  const kindKey =
    plan.kind === 'minor' && breaking.length > 0 ? 'upgrade.kind.minorBreaking' : `upgrade.kind.${plan.kind}`
  out.push(
    t('upgrade.plan.versions', {
      from: fromText(plan),
      to: plan.to,
      kind: t(kindKey as MessageKey),
    }),
  )
  if (breaking.length) {
    out.push('', t('upgrade.plan.breaking', { heading: BREAKING_HEADING }))
    for (const c of breaking) for (const b of c.breaking) out.push(`  - ${c.version}: ${b}`)
  }
  out.push('', t(flags.rollback ? 'upgrade.plan.lost' : 'upgrade.plan.between'))
  if (plan.changes.length === 0) out.push(`  ${t('common.none')}`)
  for (const c of plan.changes)
    out.push(`  - ${t('upgrade.plan.change', { version: c.version, date: c.date ?? t('upgrade.plan.unreleased') })}`)
  out.push('', t(flags.rollback ? 'upgrade.plan.pendingRollback' : 'upgrade.plan.pending'))
  if (!flags.rollback) {
    if (plan.pending.length === 0) out.push(`  ${t('common.none')}`)
    for (const m of plan.pending) out.push(`  - ${m}`)
  }
  const n = names(inp.name)
  out.push(
    '',
    t('upgrade.plan.order'),
    `  ${t('upgrade.plan.step1')}`,
    `  ${t('upgrade.plan.step2', { d1: n.d1, file: `${STATE_DIR}/${inp.name}.json` })}`,
    `  ${t(flags.rollback ? 'upgrade.plan.step3Rollback' : 'upgrade.plan.step3')}`,
    `  ${t('upgrade.plan.step4', { order: `${inp.calc ? `${n.calc} → ` : ''}${inp.contentOrigin !== null ? `${n.content} → ` : ''}${n.api}` })}`,
    `  ${t('upgrade.plan.step5')}`,
  )
  if (plan.warnings.length) {
    out.push('', t('setup.plan.warnings'))
    for (const w of plan.warnings) out.push(`  - ${w}`)
  }
  if (plan.problems.length) {
    out.push('', t('upgrade.plan.problems'))
    for (const p of plan.problems) out.push(`  - ${p}`)
  }
  return out
}

/** `wrangler d1 time-travel info --json` の出力から、印を読む（形が変わっても読めるよう、JSON の bookmark か、印の形の字）。 */
export function parseBookmark(text: string): string | null {
  const re = /\b[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}\b/
  const start = text.indexOf('{')
  if (start >= 0) {
    try {
      const v = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) as { bookmark?: unknown }
      if (typeof v.bookmark === 'string' && v.bookmark.trim() !== '') return v.bookmark.trim()
    } catch {}
  }
  return re.exec(text)?.[0] ?? null
}

/** 端末の色の印（ESC [ … m）。 */
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

/**
 * `wrangler d1 migrations list --remote` の出力から、当たっていない移行の名前を読む。wrangler 4.167 は
 * 「✅ No migrations to apply!」か、「Migrations to be applied:」の後に表を出す。**どちらとも読めなければ null**（止める側）。
 */
export function parseUnapplied(text: string): string[] | null {
  const plain = text.replace(ANSI_COLOR, '')
  if (/No migrations to apply/i.test(plain)) return []
  const names = [...new Set([...plain.matchAll(/\b(\d{4}_[A-Za-z0-9_-]+\.sql)\b/g)].map((m) => m[1]))].sort()
  return /Migrations to be applied/i.test(plain) && names.length > 0 ? names : null
}

/** D1 の当たった移行の一覧を読む問い（`wrangler d1 execute DB --remote --json --command`。読むだけ）。 */
export const APPLIED_SQL = 'SELECT name FROM d1_migrations ORDER BY id'

/** `d1 execute --json` の出力から、当たった移行の名前を読む。読めなければ null（止める側）。 */
export function parseApplied(text: string): string[] | null {
  const start = text.indexOf('[')
  if (start < 0) return null
  try {
    const v = JSON.parse(text.slice(start, text.lastIndexOf(']') + 1)) as {
      results?: { name?: unknown }[]
      success?: unknown
    }[]
    if (v[0]?.success !== true) return null
    const rows = v[0]?.results
    if (!Array.isArray(rows) || rows.some((r) => typeof r.name !== 'string')) return null
    return rows.map((r) => r.name as string)
  } catch {
    return null
  }
}

export interface UpgradeDeps extends Deps {
  /** 端末で聞く（端末でなければ null を返す）。 */
  ask(question: string): string | null
  now(): Date
}

/** 上げる（本当の回）。`plan` は makeUpgradePlan の結果（problems が空のもの）。 */
export async function runUpgrade(
  inp: Inputs,
  deps: UpgradeDeps,
  state: State,
  save: (s: State) => void,
  plan: UpgradePlan,
  flags: UpgradeFlags,
): Promise<void> {
  if (plan.problems.length) throw new SetupError(`${t('upgrade.refuse')}\n- ${plan.problems.join('\n- ')}`)
  const n = names(inp.name)
  const record: UpgradeRecord = {
    from: plan.from,
    to: plan.to,
    kind: flags.rollback ? 'rollback' : 'upgrade',
    at: deps.now().toISOString(),
    bookmark: null,
    finished: false,
  }
  state.upgrades = [...(state.upgrades ?? []), record]
  save(state)

  const beforeMigrations = async () => {
    deps.log(t('upgrade.log.timeTravel', { d1: n.d1 }))
    const r = await deps.wrangler(['d1', 'time-travel', 'info', n.d1, '--json', '--config', DEPLOY.api])
    const bookmark = r.code === 0 ? parseBookmark(r.stdout) : null
    if (bookmark === null)
      throw new SetupError(`${t('upgrade.bookmarkFailed', { d1: n.d1 })}\n${(r.stderr || r.stdout).slice(-1000)}`)
    record.bookmark = bookmark
    save(state)
    deps.log(`  ${t('upgrade.log.bookmark', { bookmark, at: record.at })}`)
    deps.log(`  ${t('upgrade.log.savedAt', { file: `${STATE_DIR}/${inp.name}.json` })}`)
    deps.log(
      `  ${t('upgrade.log.restore', { cmd: `bunx wrangler d1 time-travel restore ${n.d1} --bookmark=${bookmark} --config ${DEPLOY.api}` })}`,
    )
    deps.log(`  ${t('upgrade.log.restoreNote')}`)
    const ok = deps.ask(t('upgrade.ask.bookmark'))
    if (ok !== null && ok.trim() !== 'yes') throw new SetupError(t('upgrade.abortedBeforeMigrations'))
    // D1 に当たっている移行と、このコードの移行を比べる（新しい D1 に古いコードを上げる、などを止める）。
    const local = new Set(readMigrationNames(deps) ?? [])
    const appliedOut = await deps.wrangler([
      'd1',
      'execute',
      'DB',
      '--remote',
      '--json',
      '--command',
      APPLIED_SQL,
      '--config',
      DEPLOY.api,
    ])
    const applied = appliedOut.code === 0 ? parseApplied(appliedOut.stdout) : null
    if (applied === null)
      throw new SetupError(
        `${t('upgrade.appliedUnreadable')}\n${(appliedOut.stderr || appliedOut.stdout).slice(-1000)}`,
      )
    const ahead = applied.filter((m) => !local.has(m))
    if (ahead.length && !flags.rollback) throw new SetupError(t('upgrade.ahead', { list: ahead.join(', ') }))
    if (ahead.length) deps.log(t('upgrade.log.ahead', { list: ahead.join(', ') }))
    if (!flags.rollback) {
      const listed = await deps.wrangler(['d1', 'migrations', 'list', 'DB', '--remote', '--config', DEPLOY.api])
      const unapplied = listed.code === 0 ? parseUnapplied(listed.stdout) : null
      if (unapplied === null)
        throw new SetupError(`${t('upgrade.unappliedUnreadable')}\n${(listed.stderr || listed.stdout).slice(-1000)}`)
      deps.log(t('upgrade.log.pending', { list: unapplied.length ? unapplied.join(', ') : t('upgrade.none') }))
    }
  }

  await runSetup(inp, deps, state, save, { beforeMigrations, skipMigrations: flags.rollback, quiet: true })
  record.finished = true
  state.version = plan.to
  state.versionScheme = versionSchemeMark(plan.to)
  save(state)
  deps.log(
    t(flags.rollback ? 'upgrade.log.finishedRollback' : 'upgrade.log.finished', {
      from: fromText(plan),
      to: plan.to,
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// 命令の口
// ---------------------------------------------------------------------------------------------

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const lang = resolveLang(argv, process.env)
  setLang(lang.lang)
  if (!lang.ok) {
    console.error(t('common.langInvalid'))
    process.exit(2)
  }
  const flags: UpgradeFlags = {
    dryRun: argv.includes('--dry-run'),
    allowMajor: argv.includes('--allow-major'),
    rollback: argv.includes('--rollback'),
  }
  const base = realDeps(arg(argv, '--account-id'))
  const tty = process.stdin.isTTY === true && !argv.includes('--yes')
  const deps: UpgradeDeps = { ...base, ask: (q) => (tty ? prompt(`${q}:`) : null), now: () => new Date() }
  try {
    let name = arg(argv, '--name')
    if (!name && existsSync(join(ROOT, STATE_DIR))) {
      const saved = readdirSync(join(ROOT, STATE_DIR)).filter((f) => f.endsWith('.json'))
      if (saved.length === 1) name = saved[0].slice(0, -'.json'.length)
    }
    if (!name) throw new SetupError(t('upgrade.needName'))
    const state = loadState(deps, name)
    if (!state) throw new SetupError(t('upgrade.noState', { file: `${STATE_DIR}/${name}.json` }))
    const inp = resolveInputs(argv, state.inputs, null)
    const set = readMigrationSet()
    const changelogPath = join(ROOT, 'CHANGELOG.md')
    const plan = makeUpgradePlan(
      state,
      readPackageVersion(deps),
      existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : null,
      readMigrationNames(deps),
      checkMigrations(set),
      flags,
    )
    const setupPlan = makePlan(inp, state.ids, readExamples(deps), readCurrent(deps, state))
    for (const c of migrationCautions(set)) plan.warnings.push(t('upgrade.caution', { caution: c }))
    for (const line of formatUpgradePlan(plan, inp, flags)) console.log(line)
    // 手で足した設定（書き込み止め・メール・上限など）は、作り直しても引き継ぐ（TO-3b。値は出さない）。
    const carry = formatCarry(setupPlan)
    if (carry.length) for (const line of ['', t('setup.plan.carry'), ...carry]) console.log(line)
    if (setupPlan.problems.length) {
      console.log('', t('upgrade.fixConfig'))
      for (const p of setupPlan.problems) console.log(`  - ${p}`)
    }
    if (flags.dryRun) {
      console.log('')
      console.log(t('upgrade.dryRunDone'))
      process.exit(plan.problems.length || setupPlan.problems.length ? 1 : 0)
    }
    if (plan.problems.length || setupPlan.problems.length) process.exit(1)
    if (tty) {
      const ok = prompt(`${t(flags.rollback ? 'upgrade.confirmRollback' : 'upgrade.confirm')}:`)
      if (ok?.trim() !== 'yes') {
        console.log(t('common.aborted'))
        process.exit(1)
      }
    }
    state.inputs = inp
    const save = (s: State) => deps.writeFile(statePath(inp.name), `${JSON.stringify(s, null, 2)}\n`)
    console.log('')
    await runUpgrade(inp, deps, state, save, plan, flags)
  } catch (e) {
    if (e instanceof SetupError) {
      console.error(t('common.stopped', { message: e.message }))
      console.error(t('upgrade.retry'))
      process.exit(1)
    }
    throw e
  }
}
