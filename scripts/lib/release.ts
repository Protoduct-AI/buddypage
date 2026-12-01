// 版と移行の決まり（TO-5。SPEC v08 の 8.3「更新」）。`scripts/check-release.ts`（lint の段）、`scripts/upgrade.ts`、
// `scripts/check-upgrade.ts` が使う。
//
// 決まり:
//   1. 版は `major.minor.patch`（根の package.json の version）。直し → patch、足し → minor、壊す変更 → major。
//      版の記録は CHANGELOG.md。新しい版が上。壊す変更は、その版の節の頭（`### 壊す変更`）に書く。
//   2. 移行（packages/api/drizzle/NNNN_名前.sql）は、前へだけ進む。番号は 0000 から抜けも重なりもなく続く。
//      drizzle の記録（meta/_journal.json）と、ファイルの一覧が合う。
//   3. **1つ前の版のコードでも動く形で書く**（戻すときは、コードだけを前の版に戻す。移行は戻さない）。そのため、
//      表を作り直す・消す・名前を変える・列を消す、行を消す、索引・引き金を消す、既定の無い NOT NULL の列を足す、を断る。
//      （D1 では親の表を落とすと、子の行が CASCADE で消える。SPEC v07 3b 章 V1。前の版のコードは、新しい列を書かない）
//   4. 基準の版（packages/api/drizzle/released.json）に入った移行は、1字も変えない（SHA-256 で見る）。

import { createHash } from 'node:crypto'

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
  const entries: ChangelogEntry[] = []
  const problems: string[] = []
  let cur: ChangelogEntry | null = null
  let section = ''
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      const m = ENTRY_RE.exec(line)
      if (!m) {
        problems.push(`見出しの形が違う: "${line}"（"## 1.2.3 — 2026-12-01" か "## 1.2.3 — 未公開"）`)
        cur = null
        continue
      }
      cur = { version: m[1], date: m[2] === '未公開' ? null : m[2], headings: [], breaking: [], body: '' }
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
  return { entries, problems }
}

/** 版の記録の決まりを確かめる（`packageVersion` は根の package.json の version）。 */
export function checkChangelog(text: string, packageVersion: string): string[] {
  const { entries, problems } = parseChangelog(text)
  const pv = parseVersion(packageVersion)
  if (!pv) problems.push(`package.json の version が版の形でない: "${packageVersion}"`)
  if (entries.length === 0) problems.push('版の節が1つも無い')
  else if (entries[0].version !== packageVersion)
    problems.push(`いちばん上の節（${entries[0].version}）が package.json の version（${packageVersion}）と違う`)
  const seen = new Set<string>()
  entries.forEach((e, i) => {
    const v = parseVersion(e.version)
    if (!v) {
      problems.push(`${e.version}: 版の形でない`)
      return
    }
    if (seen.has(e.version)) problems.push(`${e.version}: 節が2つある`)
    seen.add(e.version)
    if (i > 0 && e.date === null) problems.push(`${e.version}: 未公開は、いちばん上の節だけ`)
    const bi = e.headings.indexOf(BREAKING_HEADING)
    if (bi > 0) problems.push(`${e.version}: 「### ${BREAKING_HEADING}」は節の頭に書く`)
    if (bi >= 0 && e.breaking.length === 0) problems.push(`${e.version}: 「### ${BREAKING_HEADING}」に項目が無い`)
    const older = entries[i + 1]
    const ov = older ? parseVersion(older.version) : null
    if (ov) {
      const kind = bumpKind(ov, v)
      if (kind === 'older' || kind === 'same') problems.push(`${e.version}: 下の節（${older.version}）より新しくない`)
      if (kind === 'major' && e.breaking.length === 0)
        problems.push(`${e.version}: major を上げたのに「### ${BREAKING_HEADING}」が無い`)
      if (kind !== 'major' && e.breaking.length > 0 && v.major >= 1)
        problems.push(`${e.version}: 壊す変更があるのに major を上げていない（${older.version} から）`)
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
  const body = stripSqlComments(sqlText)
  const found: string[] = []
  const rules: [RegExp, string][] = [
    [/\bDROP\s+TABLE\b/i, 'DROP TABLE（表を消す・作り直す）'],
    [/\bRENAME\b/i, 'RENAME（表・列の名前を変える。作り直しの印）'],
    // SQLite は `ALTER TABLE t DROP c`（COLUMN を省く）も受ける。ALTER TABLE の中の DROP は全部断る。
    [/\bALTER\s+TABLE\b[^;]*\bDROP\b/i, 'ALTER TABLE … DROP（前の版のコードが読む列を消す）'],
    [/\bDROP\s+(?:INDEX|TRIGGER|VIEW)\b/i, 'DROP INDEX・TRIGGER・VIEW（前の版が頼る一意・守りを消す）'],
    [
      /\bPRAGMA\s+(?:foreign_keys|defer_foreign_keys|legacy_alter_table|writable_schema)\b/i,
      'PRAGMA（外部キー・表の形を切る）',
    ],
    [/\bDELETE\s+FROM\b/i, 'DELETE FROM（行を消す）'],
    [/\bREPLACE\s+INTO\b|\bINSERT\s+OR\s+REPLACE\b/i, 'REPLACE（行を消して入れ直す。CASCADE が走る）'],
  ]
  for (const [re, name] of rules) if (re.test(body)) found.push(name)
  // 既定の無い NOT NULL の列を足す（前の版のコードの INSERT は、その列を書かないので断られる）。
  for (const stmt of statementsOf(body)) {
    if (!/\bALTER\s+TABLE\b[\s\S]*\bADD\b/i.test(stmt)) continue
    if (/\bNOT\s+NULL\b/i.test(stmt) && !/\bDEFAULT\b/i.test(stmt)) {
      found.push('既定（DEFAULT）の無い NOT NULL の列を足す（前の版のコードの INSERT が断られる）')
      break
    }
  }
  // 表を作るときの名前が `__new_` で始まる（drizzle-kit の作り直しの形）。
  if (/\bCREATE\s+TABLE\s+[`"]?__new_/i.test(body)) found.push('__new_ の表（drizzle-kit の作り直しの形）')
  return found
}

/**
 * 断りはしないが、前の版のコードの書き込みを断りうる文（「要確認」。`bun run check:upgrade` の前の版のテストに当たる形か、
 * 手で確かめる）。前からある表への一意の索引、RAISE で断る引き金、WHERE の無い UPDATE。
 */
export function cautionStatements(sqlText: string): string[] {
  const stmts = statementsOf(stripSqlComments(sqlText))
  const created = new Set(
    stmts
      .map((s) => /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?(\w+)/i.exec(s)?.[1]?.toLowerCase())
      .filter((t): t is string => Boolean(t)),
  )
  const found: string[] = []
  for (const s of stmts) {
    const uniq = /^CREATE\s+UNIQUE\s+INDEX\b[\s\S]*?\bON\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)/i.exec(s)
    if (uniq && !created.has(uniq[1].toLowerCase()))
      found.push(`前からある表 ${uniq[1]} に一意の索引（前の版のコードの INSERT・UPDATE が断られうる）`)
    const trig = /^CREATE\s+(?:TEMP\w*\s+)?TRIGGER\b[\s\S]*?\bON\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)/i.exec(s)
    if (trig && /\bRAISE\s*\(/i.test(s) && !created.has(trig[1].toLowerCase()))
      found.push(`前からある表 ${trig[1]} に断る引き金（前の版のコードの書き込みが断られうる）`)
    if (/^UPDATE\b/i.test(s) && !/\bWHERE\b/i.test(s)) found.push('WHERE の無い UPDATE（全部の行の値を変える）')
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
  const problems: string[] = []
  const names = set.files.map((f) => f.name).sort()
  names.forEach((name, i) => {
    const m = MIGRATION_NAME_RE.exec(name)
    if (!m) {
      problems.push(`${name}: 名前の形が違う（NNNN_英小文字.sql）`)
      return
    }
    if (Number(m[1]) !== i)
      problems.push(
        `${name}: 番号が ${String(i).padStart(4, '0')} でない（抜けか重なり。並んだ作業と番号がぶつかったら、後から入れる方が付け直す）`,
      )
  })
  if (!set.journal) problems.push('meta/_journal.json を読めない')
  else {
    const tags = set.journal.entries.map((e) => `${e.tag}.sql`)
    if (JSON.stringify(tags) !== JSON.stringify(names))
      problems.push(`meta/_journal.json の一覧がファイルと合わない（記録 ${tags.length}、ファイル ${names.length}）`)
    set.journal.entries.forEach((e, i) => {
      if (e.idx !== i) problems.push(`meta/_journal.json: ${e.tag} の idx が ${i} でない`)
    })
  }
  for (const f of set.files)
    for (const u of unsafeStatements(f.text)) problems.push(`${f.name}: ${u}。packages/api/drizzle/README.md の決まり`)
  if (!set.released) problems.push('released.json を読めない')
  else {
    const r = set.released
    const listed = Object.keys(r.migrations).sort()
    const byName = new Map(set.files.map((f) => [f.name, f.text]))
    for (const name of listed) {
      const text = byName.get(name)
      if (text === undefined) problems.push(`${name}: 基準の版に入っている移行が無い（消してはいけない）`)
      else if (sha256(text) !== r.migrations[name])
        problems.push(`${name}: 基準の版に入っている移行を変えた（もう当てた所では流れない。新しい番号で足す）`)
    }
    if (JSON.stringify(listed) !== JSON.stringify(names.slice(0, listed.length)))
      problems.push('released.json の移行が、ファイルの頭からの並びでない')
    if (listed[listed.length - 1] !== r.baseline.lastMigration)
      problems.push(`released.json: lastMigration（${r.baseline.lastMigration}）が、一覧の最後と違う`)
    if (!/^[0-9a-f]{40}$/.test(r.baseline.commit)) problems.push('released.json: commit が 40 字の16進でない')
    if (r.baseline.version !== null && !parseVersion(r.baseline.version))
      problems.push('released.json: version が版の形でない')
  }
  return problems
}

/** 基準の版より後の移行の「要確認」（断らない。check-release と upgrade --dry-run が出す）。 */
export function migrationCautions(set: MigrationSet): string[] {
  if (!set.released) return []
  const released = set.released
  return set.files
    .filter((f) => !(f.name in released.migrations))
    .flatMap((f) => cautionStatements(f.text).map((c) => `${f.name}: ${c}`))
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
