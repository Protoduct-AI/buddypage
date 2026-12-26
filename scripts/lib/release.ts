// 版と移行の決まり（TO-5。SPEC v08 の 8.3「更新」）。`scripts/check-release.ts`（lint の段）、`scripts/upgrade.ts`、
// `scripts/check-upgrade.ts` が使う。
//
// 決まり:
//   1. 版は `major.minor.patch`（根の package.json の version）。直し → patch、足し → minor、壊す変更 → major。
//      1.0.0 までは 0.x: 壊す変更 → 0.■.0（minor 以上）、足しと直し → 0.x.■。2026-12-20 に旧 1.0.0〜3.0.0 を 0.1.0〜0.3.0 に
//      付け直した（下の LEGACY_VERSIONS）。
//      版の記録は CHANGELOG.md。新しい版が上。壊す変更は、その版の節の頭（`### 壊す変更`）に書く。
//   2. 移行（packages/api/drizzle/NNNN_名前.sql）は、前へだけ進む。番号は 0000 から抜けも重なりもなく続く。
//      drizzle の記録（meta/_journal.json）と、ファイルの一覧が合う。
//   3. **1つ前の版のコードでも動く形で書く**（戻すときは、コードだけを前の版に戻す。移行は戻さない）。そのため、
//      表を作り直す・消す・名前を変える・列を消す、行を消す、索引・引き金を消す、既定の無い NOT NULL の列を足す、を断る。
//      （D1 では親の表を落とすと、子の行が CASCADE で消える。SPEC v07 3b 章 V1。前の版のコードは、新しい列を書かない）
//   4. 基準の版（packages/api/drizzle/released.json）に入った移行は、1字も変えない（SHA-256 で見る）。

import { createHash } from 'node:crypto'
import { type MessageKey, t } from './messages'

// ---------------------------------------------------------------------------------------------
// 見つけたこと（印と値）。文は scripts/lib/messages の表から出す（SPEC i18n 4.6。日本語と英語）。
// `*Issues` の関数は印と値を返し、同じ名前の文の関数（`checkMigrations` など）は今の言語の文にして返す。
// ---------------------------------------------------------------------------------------------

export interface Issue {
  key: MessageKey
  /** 文の {印} に入れる値。値が Issue なら、その文を入れる。 */
  vars?: Readonly<Record<string, string | number | Issue>>
}

const issue = (key: MessageKey, vars?: Issue['vars']): Issue => (vars ? { key, vars } : { key })

/** 見つけたことを、今の言語の文にする。 */
export function issueText(i: Issue): string {
  const vars: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(i.vars ?? {})) vars[k] = typeof v === 'object' ? issueText(v) : v
  return t(i.key, vars)
}
const texts = (issues: readonly Issue[]) => issues.map(issueText)

// ---------------------------------------------------------------------------------------------
// 版
// ---------------------------------------------------------------------------------------------

export interface Version {
  major: number
  minor: number
  patch: number
  /** `-rc.1` などの後ろの部分。無ければ空。 */
  pre: string
}

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/

export function parseVersion(text: string): Version | null {
  const m = VERSION_RE.exec(text.trim())
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? '' }
}

/** a < b なら負、同じなら 0、a > b なら正。後ろの部分のある版は、無い版より前（1.0.0-rc.1 < 1.0.0）。 */
export function compareVersions(a: Version, b: Version): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] - b[k]
  if (a.pre === b.pre) return 0
  if (a.pre === '') return 1
  if (b.pre === '') return -1
  return a.pre < b.pre ? -1 : 1
}

export const formatVersion = (v: Version) => `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ''}`

// ---------------------------------------------------------------------------------------------
// 旧番号（2026-12-20 に付け直した。SPEC_roadmap_v01 6.1・6.4）
// ---------------------------------------------------------------------------------------------

/**
 * 2026-12-20 より前の版の番号（旧番号）と、付け直した番号（新番号）。1.0.0 までは 0.x で上げる。
 * 表は増やさない（これより後の版は、初めから新番号）。
 */
export const LEGACY_VERSIONS: Readonly<Record<string, string>> = Object.freeze({
  '1.0.0': '0.1.0',
  '1.0.1': '0.1.1',
  '1.0.2': '0.1.2',
  '1.1.0': '0.1.3',
  '1.1.1': '0.1.4',
  '2.0.0': '0.2.0',
  '3.0.0': '0.3.0',
})

/** 新番号で書いた、の印の値（状態のファイルの `versionScheme.scheme`）。 */
export const VERSION_SCHEME = 2

/**
 * 新番号の印。印の付いた版（`version`）と、状態の版が同じときだけ効く（印の後に、印を知らない古いコードが版を書き替えたら、
 * 印は効かず、旧番号として読む）。いつか出す本当の 1.0.0 は旧 1.0.0 と同じ字なので、印で見分ける。
 */
export interface VersionSchemeMark {
  scheme: number
  version: string
}

export const versionSchemeMark = (version: string): VersionSchemeMark => ({ scheme: VERSION_SCHEME, version })

export interface DeployedVersion {
  /** 新番号の版（読めなければ、書いてある字のまま。無ければ null）。 */
  version: string | null
  /** 旧番号から読み替えたときの、旧番号（読み替えなければ null）。 */
  legacy: string | null
  /** 新番号の印が効いているか。 */
  marked: boolean
}

/** 置いた状態の版を、新番号で読む。印が無いときだけ、旧番号の表で読み替える。 */
export function readDeployedVersion(
  version: string | null | undefined,
  mark: VersionSchemeMark | null | undefined,
): DeployedVersion {
  if (!version) return { version: null, legacy: null, marked: false }
  const marked = mark?.scheme === VERSION_SCHEME && mark.version === version
  if (marked) return { version, legacy: null, marked: true }
  const mapped = LEGACY_VERSIONS[version]
  return mapped ? { version: mapped, legacy: version, marked: false } : { version, legacy: null, marked: false }
}

/** 2つの版の差の種類。 */
export function bumpKind(from: Version, to: Version): 'same' | 'older' | 'major' | 'minor' | 'patch' {
  const c = compareVersions(to, from)
  if (c === 0) return 'same'
  if (c < 0) return 'older'
  if (to.major !== from.major) return 'major'
  if (to.minor !== from.minor) return 'minor'
  return 'patch'
}

// ---------------------------------------------------------------------------------------------
// 版の記録（CHANGELOG.md）
// ---------------------------------------------------------------------------------------------

export const BREAKING_HEADING = '壊す変更'
/** まだ出していない版の見出しの言葉（`## 1.2.3 — 未公開`）。ファイルの形の一部なので訳さない。 */
export const UNRELEASED_WORD = '未公開'

export interface ChangelogEntry {
  version: string
  /** `YYYY-MM-DD`。まだ出していない版は null（見出しに「未公開」）。 */
  date: string | null
  /** 節の中の `### 見出し` の順。 */
  headings: string[]
  /** `### 壊す変更` の項目（`- ` の行）。 */
  breaking: string[]
  /** 節の本文（見出しの次の行から、次の版の見出しの前まで）。 */
  body: string
}

const ENTRY_RE = /^## (\S+) — (\d{4}-\d{2}-\d{2}|未公開)\s*$/

export function parseChangelog(text: string): { entries: ChangelogEntry[]; problems: string[] } {
  const { entries, issues } = parseChangelogIssues(text)
  return { entries, problems: texts(issues) }
}

export function parseChangelogIssues(text: string): { entries: ChangelogEntry[]; issues: Issue[] } {
  const entries: ChangelogEntry[] = []
  const problems: Issue[] = []
  let cur: ChangelogEntry | null = null
  let section = ''
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      const m = ENTRY_RE.exec(line)
      if (!m) {
        problems.push(issue('release.changelog.heading', { line, unreleased: UNRELEASED_WORD }))
        cur = null
        continue
      }
      cur = { version: m[1], date: m[2] === UNRELEASED_WORD ? null : m[2], headings: [], breaking: [], body: '' }
      entries.push(cur)
      section = ''
      continue
    }
    if (!cur) continue
    cur.body += `${line}\n`
    if (line.startsWith('### ')) {
      section = line.slice(4).trim()
      cur.headings.push(section)
    } else if (section === BREAKING_HEADING && /^- \S/.test(line)) cur.breaking.push(line.slice(2).trim())
  }
  return { entries, issues: problems }
}

/** 版の記録の決まりを確かめる（`packageVersion` は根の package.json の version）。 */
export function checkChangelog(text: string, packageVersion: string): string[] {
  return texts(checkChangelogIssues(text, packageVersion))
}

export function checkChangelogIssues(text: string, packageVersion: string): Issue[] {
  const { entries, issues: problems } = parseChangelogIssues(text)
  const heading = BREAKING_HEADING
  const pv = parseVersion(packageVersion)
  if (!pv) problems.push(issue('release.changelog.packageVersion', { version: packageVersion }))
  if (entries.length === 0) problems.push(issue('release.changelog.noEntries'))
  else if (entries[0].version !== packageVersion)
    problems.push(issue('release.changelog.topMismatch', { top: entries[0].version, version: packageVersion }))
  const seen = new Set<string>()
  entries.forEach((e, i) => {
    const v = parseVersion(e.version)
    if (!v) {
      problems.push(issue('release.changelog.badVersion', { version: e.version }))
      return
    }
    if (seen.has(e.version)) problems.push(issue('release.changelog.duplicate', { version: e.version }))
    seen.add(e.version)
    if (i > 0 && e.date === null)
      problems.push(issue('release.changelog.unreleasedNotTop', { version: e.version, unreleased: UNRELEASED_WORD }))
    const bi = e.headings.indexOf(BREAKING_HEADING)
    if (bi > 0) problems.push(issue('release.changelog.breakingNotFirst', { version: e.version, heading }))
    if (bi >= 0 && e.breaking.length === 0)
      problems.push(issue('release.changelog.breakingEmpty', { version: e.version, heading }))
    const older = entries[i + 1]
    const ov = older ? parseVersion(older.version) : null
    if (ov) {
      const kind = bumpKind(ov, v)
      if (kind === 'older' || kind === 'same')
        problems.push(issue('release.changelog.notNewer', { version: e.version, older: older.version }))
      // 0.x から 1.0.0 へは、壊す変更が無くても major（1.0.0 は「そろった」印。SPEC_roadmap_v01 5.1）。0.x から 2.0.0 などへの飛び越しは除かない。
      if (kind === 'major' && e.breaking.length === 0 && !(ov.major === 0 && v.major === 1))
        problems.push(issue('release.changelog.majorWithoutBreaking', { version: e.version, heading }))
      if (kind !== 'major' && e.breaking.length > 0 && v.major >= 1)
        problems.push(
          issue('release.changelog.breakingWithoutMajor', { version: e.version, older: older.version, heading }),
        )
      // 1.0.0 までは、壊す変更は 0.■.0（minor 以上）。
      if (kind === 'patch' && e.breaking.length > 0 && v.major === 0)
        problems.push(
          issue('release.changelog.breakingWithoutMinor', { version: e.version, older: older.version, heading }),
        )
    }
  })
  return problems
}

/** `from` より新しく `to` まで（含む）の節。新しい順。 */
export function entriesBetween(entries: ChangelogEntry[], from: string | null, to: string): ChangelogEntry[] {
  const f = from ? parseVersion(from) : null
  const t = parseVersion(to)
  if (!t) return []
  return entries.filter((e) => {
    const v = parseVersion(e.version)
    return v !== null && compareVersions(v, t) <= 0 && (f === null || compareVersions(v, f) > 0)
  })
}

// ---------------------------------------------------------------------------------------------
// 移行
// ---------------------------------------------------------------------------------------------

export const MIGRATION_NAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/

/** 基準の版（packages/api/drizzle/released.json）。 */
export interface Released {
  baseline: {
    /** 基準の版の番号。1.0.0 を出す前は null（そのときの main を基準にする）。 */
    version: string | null
    /** 基準の版の git のコミット（`bun run check:upgrade` が、この木を1つ持って、前の版のテストを回す）。 */
    commit: string
    /** 基準の版に入っている最後の移行。 */
    lastMigration: string
    note?: string
  }
  /** 基準の版に入っている移行と、その SHA-256（1字も変えない）。 */
  migrations: Record<string, string>
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

// SQL の注釈（スラッシュと星で囲んだものと、`--` から行末まで）を空白に替える（間に注釈をはさんだ DROP TABLE も DROP TABLE に読む）。
// 文字の中の注釈の印は、移行には無い前提。
export function stripSqlComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')
}

/** 文に分ける（注釈を除いた後。`;` で区切る）。 */
const statementsOf = (body: string) => {
  // CREATE TRIGGER の BEGIN … END の中の `;` では切らない（引き金は1つの文として見る）。
  const out: string[] = []
  let cur = ''
  for (const part of body.split(';')) {
    cur = cur ? `${cur};${part}` : part
    const t = cur.trim()
    if (/^CREATE\s+(?:TEMP\w*\s+)?TRIGGER\b/i.test(t) && !/\bEND\s*$/i.test(t)) continue
    if (t) out.push(t)
    cur = ''
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** 1つの移行の中の、前の版のコードを壊す文。見つけたものの名前の一覧（無ければ空）。 */
export function unsafeStatements(sqlText: string): string[] {
  return texts(unsafeStatementIssues(sqlText))
}

export function unsafeStatementIssues(sqlText: string): Issue[] {
  const body = stripSqlComments(sqlText)
  const found: Issue[] = []
  const rules: [RegExp, MessageKey][] = [
    [/\bDROP\s+TABLE\b/i, 'release.unsafe.dropTable'],
    [/\bRENAME\b/i, 'release.unsafe.rename'],
    // SQLite は `ALTER TABLE t DROP c`（COLUMN を省く）も受ける。ALTER TABLE の中の DROP は全部断る。
    [/\bALTER\s+TABLE\b[^;]*\bDROP\b/i, 'release.unsafe.alterDrop'],
    [/\bDROP\s+(?:INDEX|TRIGGER|VIEW)\b/i, 'release.unsafe.dropIndex'],
    [/\bPRAGMA\s+(?:foreign_keys|defer_foreign_keys|legacy_alter_table|writable_schema)\b/i, 'release.unsafe.pragma'],
    [/\bDELETE\s+FROM\b/i, 'release.unsafe.deleteFrom'],
    [/\bREPLACE\s+INTO\b|\bINSERT\s+OR\s+REPLACE\b/i, 'release.unsafe.replace'],
  ]
  for (const [re, key] of rules) if (re.test(body)) found.push(issue(key))
  // 既定の無い NOT NULL の列を足す（前の版のコードの INSERT は、その列を書かないので断られる）。
  for (const stmt of statementsOf(body)) {
    if (!/\bALTER\s+TABLE\b[\s\S]*\bADD\b/i.test(stmt)) continue
    if (/\bNOT\s+NULL\b/i.test(stmt) && !/\bDEFAULT\b/i.test(stmt)) {
      found.push(issue('release.unsafe.notNullWithoutDefault'))
      break
    }
  }
  // 表を作るときの名前が `__new_` で始まる（drizzle-kit の作り直しの形）。
  if (/\bCREATE\s+TABLE\s+[`"]?__new_/i.test(body)) found.push(issue('release.unsafe.newTable'))
  return found
}

/**
 * 断りはしないが、前の版のコードの書き込みを断りうる文（「要確認」。`bun run check:upgrade` の前の版のテストに当たる形か、
 * 手で確かめる）。前からある表への一意の索引、RAISE で断る引き金、WHERE の無い UPDATE。
 */
export function cautionStatements(sqlText: string): string[] {
  return texts(cautionStatementIssues(sqlText))
}

export function cautionStatementIssues(sqlText: string): Issue[] {
  const stmts = statementsOf(stripSqlComments(sqlText))
  const created = new Set(
    stmts
      .map((s) => /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?(\w+)/i.exec(s)?.[1]?.toLowerCase())
      .filter((t): t is string => Boolean(t)),
  )
  const found: Issue[] = []
  for (const s of stmts) {
    const uniq = /^CREATE\s+UNIQUE\s+INDEX\b[\s\S]*?\bON\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)/i.exec(s)
    if (uniq && !created.has(uniq[1].toLowerCase()))
      found.push(issue('release.caution.uniqueIndex', { table: uniq[1] }))
    const trig = /^CREATE\s+(?:TEMP\w*\s+)?TRIGGER\b[\s\S]*?\bON\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)/i.exec(s)
    if (trig && /\bRAISE\s*\(/i.test(s) && !created.has(trig[1].toLowerCase()))
      found.push(issue('release.caution.trigger', { table: trig[1] }))
    if (/^UPDATE\b/i.test(s) && !/\bWHERE\b/i.test(s)) found.push(issue('release.caution.updateWithoutWhere'))
  }
  return found
}

export interface MigrationSet {
  /** ファイルの名前（.sql）と中身。 */
  files: { name: string; text: string }[]
  /** meta/_journal.json の中身（読めなければ null）。 */
  journal: { entries: { idx: number; tag: string }[] } | null
  released: Released | null
}

/** 移行の一覧の決まり（番号・記録・基準の版から変えていない・1つ前の版で動く）。 */
export function checkMigrations(set: MigrationSet): string[] {
  return texts(checkMigrationIssues(set))
}

export function checkMigrationIssues(set: MigrationSet): Issue[] {
  const problems: Issue[] = []
  const names = set.files.map((f) => f.name).sort()
  names.forEach((name, i) => {
    const m = MIGRATION_NAME_RE.exec(name)
    if (!m) {
      problems.push(issue('release.migration.badName', { name }))
      return
    }
    if (Number(m[1]) !== i)
      problems.push(issue('release.migration.badNumber', { name, number: String(i).padStart(4, '0') }))
  })
  if (!set.journal) problems.push(issue('release.migration.journalUnreadable'))
  else {
    const tags = set.journal.entries.map((e) => `${e.tag}.sql`)
    if (JSON.stringify(tags) !== JSON.stringify(names))
      problems.push(issue('release.migration.journalMismatch', { journal: tags.length, files: names.length }))
    set.journal.entries.forEach((e, i) => {
      if (e.idx !== i) problems.push(issue('release.migration.journalIdx', { tag: e.tag, idx: i }))
    })
  }
  for (const f of set.files)
    for (const u of unsafeStatementIssues(f.text))
      problems.push(issue('release.migration.unsafe', { name: f.name, rule: u }))
  if (!set.released) problems.push(issue('release.migration.releasedUnreadable'))
  else {
    const r = set.released
    const listed = Object.keys(r.migrations).sort()
    const byName = new Map(set.files.map((f) => [f.name, f.text]))
    for (const name of listed) {
      const text = byName.get(name)
      if (text === undefined) problems.push(issue('release.migration.releasedMissing', { name }))
      else if (sha256(text) !== r.migrations[name]) problems.push(issue('release.migration.releasedChanged', { name }))
    }
    if (JSON.stringify(listed) !== JSON.stringify(names.slice(0, listed.length)))
      problems.push(issue('release.migration.releasedOrder'))
    if (listed[listed.length - 1] !== r.baseline.lastMigration)
      problems.push(issue('release.migration.releasedLast', { last: r.baseline.lastMigration }))
    if (!/^[0-9a-f]{40}$/.test(r.baseline.commit)) problems.push(issue('release.migration.releasedCommit'))
    if (r.baseline.version !== null && !parseVersion(r.baseline.version))
      problems.push(issue('release.migration.releasedVersion'))
  }
  return problems
}

/** 基準の版より後の移行の「要確認」（断らない。check-release と upgrade --dry-run が出す）。 */
export function migrationCautions(set: MigrationSet): string[] {
  return texts(migrationCautionIssues(set))
}

export function migrationCautionIssues(set: MigrationSet): Issue[] {
  if (!set.released) return []
  const released = set.released
  return set.files
    .filter((f) => !(f.name in released.migrations))
    .flatMap((f) =>
      cautionStatementIssues(f.text).map((c) => issue('release.migration.caution', { name: f.name, caution: c })),
    )
}

/** 基準の版より後の移行（`bun run check:upgrade` が、前の版の木に写すもの）。 */
export function newerThanBaseline(names: readonly string[], released: Released): string[] {
  return [...names].sort().filter((n) => !(n in released.migrations))
}

/** 移行の一覧を、ある名前より後のものだけにする（状態のファイルが覚えている「当てた移行」との差）。 */
export function pendingAfter(all: readonly string[], applied: readonly string[]): string[] {
  const done = new Set(applied)
  return [...all].sort().filter((n) => !done.has(n))
}
