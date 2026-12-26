import { beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageVersion, readMigrationSet } from './check-release'
import { ROOT } from './lib/files'
import { setLang, TABLES } from './lib/messages'
import {
  bumpKind,
  cautionStatements,
  migrationCautions,
  checkChangelog,
  checkMigrations,
  compareVersions,
  entriesBetween,
  type MigrationSet,
  newerThanBaseline,
  parseChangelog,
  parseVersion,
  sha256,
  unsafeStatements,
  BREAKING_HEADING,
  checkChangelogIssues,
  checkMigrationIssues,
  type Issue,
  issueText,
  migrationCautionIssues,
  UNRELEASED_WORD,
  LEGACY_VERSIONS,
  readDeployedVersion,
  VERSION_SCHEME,
  versionSchemeMark,
} from './lib/release'

// 要確認の文は日本語で見る（英語は下の回で見る）。
beforeEach(() => setLang('ja'))

const v = (t: string) => parseVersion(t) as NonNullable<ReturnType<typeof parseVersion>>

describe('版の付け方', () => {
  test('読める形と読めない形', () => {
    expect(v('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: '' })
    expect(v('1.0.0-rc.1').pre).toBe('rc.1')
    for (const bad of ['1.2', '01.2.3', 'v1.2.3', '1.2.3.4', '', '1.2.x']) expect(parseVersion(bad)).toBeNull()
  })
  test('比べ方: 後ろの部分のある版は前。major・minor・patch の差', () => {
    expect(compareVersions(v('1.0.0-rc.1'), v('1.0.0'))).toBeLessThan(0)
    expect(compareVersions(v('1.10.0'), v('1.9.9'))).toBeGreaterThan(0)
    expect(bumpKind(v('1.0.0'), v('2.0.0'))).toBe('major')
    expect(bumpKind(v('1.0.0'), v('1.1.0'))).toBe('minor')
    expect(bumpKind(v('1.0.0'), v('1.0.1'))).toBe('patch')
    expect(bumpKind(v('1.1.0'), v('1.0.9'))).toBe('older')
    expect(bumpKind(v('1.1.0'), v('1.1.0'))).toBe('same')
  })
})

const LOG = (body: string) => `# 版の記録\n\n前書き\n\n${body}`

describe('版の記録（CHANGELOG.md）', () => {
  test('今のリポジトリの CHANGELOG.md と package.json は決まりどおり', () => {
    expect(checkChangelog(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), packageVersion())).toEqual([])
    expect(packageVersion()).toBe('0.3.0')
  })

  test('壊す変更は節の頭。major を上げたら壊す変更が要り、壊す変更があれば major を上げる', () => {
    const ok = LOG(
      '## 2.0.0 — 未公開\n\n### 壊す変更\n\n- 設定の名前を替えた\n\n### 足したもの\n\n- x\n\n## 1.1.0 — 2026-12-10\n\n### 足したもの\n\n- y\n\n## 1.0.0 — 2026-12-01\n\n- 最初\n',
    )
    expect(checkChangelog(ok, '2.0.0')).toEqual([])
    const parsed = parseChangelog(ok).entries
    expect(parsed.map((e) => e.version)).toEqual(['2.0.0', '1.1.0', '1.0.0'])
    expect(parsed[0].breaking).toEqual(['設定の名前を替えた'])

    const notFirst = LOG('## 2.0.0 — 未公開\n\n### 足したもの\n\n- x\n\n### 壊す変更\n\n- y\n\n## 1.0.0 — 2026-12-01\n')
    expect(checkChangelog(notFirst, '2.0.0')).toContain('2.0.0: 「### 壊す変更」は節の頭に書く')
    const majorNoBreak = LOG('## 2.0.0 — 未公開\n\n### 足したもの\n\n- x\n\n## 1.0.0 — 2026-12-01\n')
    expect(checkChangelog(majorNoBreak, '2.0.0')).toContain('2.0.0: major を上げたのに「### 壊す変更」が無い')
    const breakInMinor = LOG('## 1.1.0 — 未公開\n\n### 壊す変更\n\n- x\n\n## 1.0.0 — 2026-12-01\n')
    expect(checkChangelog(breakInMinor, '1.1.0')).toContain(
      '1.1.0: 壊す変更があるのに major を上げていない（1.0.0 から）',
    )
  })

  test('いちばん上が package.json の版。新しい順。未公開は頭だけ。見出しの形', () => {
    const body = '## 1.0.0 — 未公開\n\n- x\n'
    expect(checkChangelog(LOG(body), '1.0.1')).toContain(
      'いちばん上の節（1.0.0）が package.json の version（1.0.1）と違う',
    )
    expect(checkChangelog(LOG('## 1.0.0 — 2026-12-01\n\n## 1.1.0 — 2026-11-01\n'), '1.0.0')).toContain(
      '1.0.0: 下の節（1.1.0）より新しくない',
    )
    expect(checkChangelog(LOG('## 1.1.0 — 未公開\n\n## 1.0.0 — 未公開\n'), '1.1.0')).toContain(
      '1.0.0: 未公開は、いちばん上の節だけ',
    )
    expect(checkChangelog(LOG('## v1.0.0\n'), '1.0.0')[0]).toMatch(/見出しの形が違う/)
  })

  test('1.0.0 までは 0.x: 壊す変更は 0.■.0（patch では止める）。0.x から 1.0.0 へは壊す変更が無くてよい', () => {
    const minorBreak = LOG('## 0.4.0 — 未公開\n\n### 壊す変更\n\n- x\n\n## 0.3.0 — 2026-12-20\n')
    expect(checkChangelog(minorBreak, '0.4.0')).toEqual([])
    const patchBreak = LOG('## 0.3.1 — 未公開\n\n### 壊す変更\n\n- x\n\n## 0.3.0 — 2026-12-20\n')
    expect(checkChangelog(patchBreak, '0.3.1')).toEqual([
      '0.3.1: 壊す変更があるのに、0.x の minor を上げていない（0.3.0 から。1.0.0 までは、壊す変更は 0.■.0）',
    ])
    const patchFix = LOG('## 0.3.1 — 未公開\n\n### 直したもの\n\n- x\n\n## 0.3.0 — 2026-12-20\n')
    expect(checkChangelog(patchFix, '0.3.1')).toEqual([])
    const one = LOG('## 1.0.0 — 未公開\n\n### 変えたもの\n\n- 正式版\n\n## 0.6.0 — 2026-12-20\n')
    expect(checkChangelog(one, '1.0.0')).toEqual([])
    // 0.x から 2.0.0 への飛び越しは、除かない（壊す変更が要る）。
    const jump = LOG('## 2.0.0 — 未公開\n\n### 変えたもの\n\n- x\n\n## 0.6.0 — 2026-12-20\n')
    expect(checkChangelog(jump, '2.0.0')).toContain('2.0.0: major を上げたのに「### 壊す変更」が無い')
    // 1.0.0 の後は、今までどおり major に壊す変更が要る。
    const two = LOG('## 2.0.0 — 未公開\n\n### 変えたもの\n\n- x\n\n## 1.0.0 — 2026-12-20\n')
    expect(checkChangelog(two, '2.0.0')).toContain('2.0.0: major を上げたのに「### 壊す変更」が無い')
  })

  test('旧番号の対応表は、全部 CHANGELOG.md の見出しにあり、並びも同じ（表と記録がずれない）', () => {
    const { entries } = parseChangelog(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'))
    const headings = entries.map((e) => e.version)
    const mapped = Object.values(LEGACY_VERSIONS)
    for (const n of mapped) expect(headings).toContain(n)
    // 旧番号の順と新番号の順が同じ（古いほうが小さい）。
    const olds = Object.keys(LEGACY_VERSIONS)
    for (let i = 1; i < olds.length; i++) {
      expect(compareVersions(v(olds[i - 1]), v(olds[i]))).toBeLessThan(0)
      expect(compareVersions(v(mapped[i - 1]), v(mapped[i]))).toBeLessThan(0)
    }
    // 旧番号の見出しは残っていない。各節の次の行に「旧番号 x」。
    for (const old of olds) {
      expect(headings).not.toContain(old)
      const e = entries.find((x) => x.version === LEGACY_VERSIONS[old])
      expect(e?.body.trimStart().startsWith(`旧番号 ${old}`)).toBe(true)
    }
    expect(LEGACY_VERSIONS).toEqual({
      '1.0.0': '0.1.0',
      '1.0.1': '0.1.1',
      '1.0.2': '0.1.2',
      '1.1.0': '0.1.3',
      '1.1.1': '0.1.4',
      '2.0.0': '0.2.0',
      '3.0.0': '0.3.0',
    })
  })

  test('置いた版を新番号で読む: 印が無いときだけ表で読み替える。印は同じ版のときだけ効く', () => {
    expect(readDeployedVersion('1.0.1', undefined)).toEqual({ version: '0.1.1', legacy: '1.0.1', marked: false })
    expect(readDeployedVersion('3.0.0', null)).toEqual({ version: '0.3.0', legacy: '3.0.0', marked: false })
    // 先の本当の 1.0.0（印つき）は読み替えない。
    expect(readDeployedVersion('1.0.0', versionSchemeMark('1.0.0'))).toEqual({
      version: '1.0.0',
      legacy: null,
      marked: true,
    })
    // 印の後に、印を知らない古いコードが版を書き替えた: 印は効かず、旧番号として読む。
    expect(readDeployedVersion('1.0.1', versionSchemeMark('0.3.0'))).toEqual({
      version: '0.1.1',
      legacy: '1.0.1',
      marked: false,
    })
    expect(readDeployedVersion('1.0.1', { scheme: VERSION_SCHEME + 1, version: '1.0.1' }).legacy).toBe('1.0.1')
    // 表に無い版と、無い版。
    expect(readDeployedVersion('0.3.0', undefined)).toEqual({ version: '0.3.0', legacy: null, marked: false })
    expect(readDeployedVersion(undefined, undefined)).toEqual({ version: null, legacy: null, marked: false })
  })

  test('間の版の節（上げるときに出すもの）', () => {
    const { entries } = parseChangelog(
      LOG('## 1.2.0 — 未公開\n\n## 1.1.0 — 2026-12-10\n\n## 1.0.1 — 2026-12-05\n\n## 1.0.0 — 2026-12-01\n'),
    )
    expect(entriesBetween(entries, '1.0.0', '1.2.0').map((e) => e.version)).toEqual(['1.2.0', '1.1.0', '1.0.1'])
    expect(entriesBetween(entries, null, '1.0.1').map((e) => e.version)).toEqual(['1.0.1', '1.0.0'])
  })
})

describe('移行の決まり（1つ前の版のコードでも動く）', () => {
  test('今のリポジトリの移行は決まりどおり（番号・記録・基準の版の SHA-256・壊す文なし）', () => {
    expect(checkMigrations(readMigrationSet())).toEqual([])
  })

  test('壊す文を見つける（注釈の中は数えない）', () => {
    const cases: [string, RegExp][] = [
      ['DROP TABLE `artifacts`', /DROP TABLE/],
      ['ALTER TABLE `__new_artifacts` RENAME TO `artifacts`', /RENAME/],
      ['ALTER TABLE `shares` RENAME COLUMN `role` TO `r`', /RENAME/],
      ['ALTER TABLE `artifacts` DROP COLUMN `page_width`', /ALTER TABLE … DROP/],
      // レビュー1往復め: COLUMN を省く形、引用符、注釈をはさむ形、小文字、改行。
      ['ALTER TABLE x DROP y;', /ALTER TABLE … DROP/],
      ['ALTER TABLE `x` DROP `y`;', /ALTER TABLE … DROP/],
      ['alter table x\n  drop\n  y;', /ALTER TABLE … DROP/],
      ['DROP /* hi */ TABLE foo;', /DROP TABLE/],
      ['DELETE/**/FROM foo;', /DELETE FROM/],
      ['drop -- c\n table foo;', /DROP TABLE/],
      ['DROP INDEX `invitations_live_unq`', /DROP INDEX/],
      ['DROP TRIGGER `versions_no_update`', /DROP INDEX・TRIGGER/],
      ['PRAGMA foreign_keys=OFF', /PRAGMA/],
      ['PRAGMA defer_foreign_keys = on', /PRAGMA/],
      ['DELETE FROM `shares` WHERE 1', /DELETE FROM/],
      ["INSERT OR REPLACE INTO `orgs` (id) VALUES ('x')", /REPLACE/],
      ['ALTER TABLE `orgs` ADD `plan` text NOT NULL', /NOT NULL/],
      ['CREATE TABLE `__new_orgs` (`id` text)', /__new_/],
    ]
    for (const [sql, re] of cases)
      expect({ sql, found: unsafeStatements(sql).join(' / ') }).toEqual({ sql, found: expect.stringMatching(re) })
  })

  test('足すだけの移行は通る（既定つきの NOT NULL、表、索引、引き金、絞った UPDATE）', () => {
    const ok = [
      "ALTER TABLE `orgs` ADD `plan` text DEFAULT 'free' NOT NULL;--> statement-breakpoint",
      'CREATE TABLE `things` (`id` text PRIMARY KEY NOT NULL);--> statement-breakpoint',
      'CREATE INDEX `things_id` ON `things` (`id`);--> statement-breakpoint',
      "UPDATE `orgs` SET `plan` = 'free' WHERE `plan` IS NULL;",
      '-- DROP TABLE は使わない（注釈）',
    ].join('\n')
    expect(unsafeStatements(ok)).toEqual([])
  })

  test('要確認（断らない）: 前からある表への一意の索引・断る引き金、WHERE の無い UPDATE。新しい表へのものは出ない', () => {
    expect(cautionStatements('CREATE UNIQUE INDEX u ON t (email);')).toEqual([
      '前からある表 t に一意の索引（前の版のコードの INSERT・UPDATE が断られうる）',
    ])
    expect(
      cautionStatements("CREATE TRIGGER g BEFORE INSERT ON `shares` BEGIN SELECT RAISE(ABORT, 'no'); END;").join(''),
    ).toMatch(/shares に断る引き金/)
    expect(cautionStatements('UPDATE t SET a = NULL;')).toEqual(['WHERE の無い UPDATE（全部の行の値を変える）'])
    // レビュー2往復め: 引き金の中の2つめ以降の文の RAISE、"main"."t" の形。引き金の中の UPDATE は数えない。
    expect(
      cautionStatements(
        "CREATE TRIGGER g BEFORE INSERT ON z BEGIN UPDATE z SET q = 1 WHERE id = NEW.id; SELECT RAISE(ABORT, 'no'); END;",
      ),
    ).toEqual(['前からある表 z に断る引き金（前の版のコードの書き込みが断られうる）'])
    expect(cautionStatements('CREATE UNIQUE INDEX u ON "main"."a" (x);')).toEqual([
      '前からある表 a に一意の索引（前の版のコードの INSERT・UPDATE が断られうる）',
    ])
    expect(
      cautionStatements(
        'CREATE TABLE `n` (`id` text);--> statement-breakpoint\nCREATE UNIQUE INDEX `n_id` ON `n` (`id`);--> statement-breakpoint\nCREATE INDEX i ON t (a);--> statement-breakpoint\nUPDATE t SET a = 1 WHERE a IS NULL;',
      ),
    ).toEqual([])
    // 基準の版に入った移行（0006 の一意の索引など）は出さない。今は基準より後の移行が無いので空。
    expect(migrationCautions(readMigrationSet())).toEqual([])
  })

  const set = (): MigrationSet => {
    const files = [
      { name: '0000_a.sql', text: 'CREATE TABLE a (id text);' },
      { name: '0001_b.sql', text: 'ALTER TABLE a ADD b text;' },
    ]
    return {
      files,
      journal: {
        entries: [
          { idx: 0, tag: '0000_a' },
          { idx: 1, tag: '0001_b' },
        ],
      },
      released: {
        baseline: { version: null, commit: 'a'.repeat(40), lastMigration: '0000_a.sql' },
        migrations: { '0000_a.sql': sha256(files[0].text) },
      },
    }
  }

  test('基準の版に入った移行を変える・消すと落ちる。後の移行は直してよい', () => {
    expect(checkMigrations(set())).toEqual([])
    const edited = set()
    edited.files[0].text += '\n'
    expect(checkMigrations(edited)).toContain(
      '0000_a.sql: 基準の版に入っている移行を変えた（もう当てた所では流れない。新しい番号で足す）',
    )
    const later = set()
    later.files[1].text = 'ALTER TABLE a ADD c text;'
    expect(checkMigrations(later)).toEqual([])
    expect(
      newerThanBaseline(['0001_b.sql', '0000_a.sql'], set().released as NonNullable<MigrationSet['released']>),
    ).toEqual(['0001_b.sql'])
  })

  test('1.0.0 と 1.0.1 で出した移行 0014〜0016 を1字でも変える・消すと落ちる（今のリポジトリの木で）', () => {
    for (const name of ['0014_email_checked.sql', '0015_team_orgs.sql', '0016_account_deletion.sql']) {
      const edited = readMigrationSet()
      const f = edited.files.find((x) => x.name === name)
      expect(f).toBeDefined()
      if (f) f.text = f.text.replace(/integer/, 'INTEGER')
      expect(checkMigrations(edited)).toContain(
        `${name}: 基準の版に入っている移行を変えた（もう当てた所では流れない。新しい番号で足す）`,
      )
      const spaced = readMigrationSet()
      const g = spaced.files.find((x) => x.name === name)
      if (g) g.text += '\n'
      expect(checkMigrations(spaced)).toContain(
        `${name}: 基準の版に入っている移行を変えた（もう当てた所では流れない。新しい番号で足す）`,
      )
      const gone = readMigrationSet()
      gone.files = gone.files.filter((x) => x.name !== name)
      expect(checkMigrations(gone)).toContain(`${name}: 基準の版に入っている移行が無い（消してはいけない）`)
    }
  })

  test('番号の重なり・抜けと、記録（journal）とのずれで落ちる（並んだ作業が同じ番号を使ったとき）', () => {
    const dup = set()
    dup.files.push({ name: '0001_c.sql', text: 'ALTER TABLE a ADD c text;' })
    expect(checkMigrations(dup).join('\n')).toMatch(/0001_c\.sql: 番号が 0002 でない/)
    expect(checkMigrations(dup).join('\n')).toMatch(/_journal\.json の一覧がファイルと合わない/)
    const gap = set()
    gap.files[1].name = '0002_b.sql'
    expect(checkMigrations(gap).join('\n')).toMatch(/0002_b\.sql: 番号が 0001 でない/)
  })
})

describe('cautions in English (bun run upgrade --lang=en)', () => {
  beforeEach(() => setLang('en'))
  test('the unique index, refusing trigger and UPDATE-without-WHERE cautions are English', () => {
    expect(cautionStatements('UPDATE t SET a = NULL;')).toEqual([
      'an UPDATE without WHERE (changes the value in every row)',
    ])
    expect(cautionStatements('CREATE UNIQUE INDEX u ON t (email);')).toEqual([
      'a unique index on the existing table t (INSERT and UPDATE from the previous version code may be refused)',
    ])
    expect(
      cautionStatements("CREATE TRIGGER g BEFORE INSERT ON `shares` BEGIN SELECT RAISE(ABORT, 'no'); END;"),
    ).toEqual([
      'a refusing trigger on the existing table shares (writes from the previous version code may be refused)',
    ])
  })
})

// ---------------------------------------------------------------------------------------------
// 全部の断りと要確認を実際に出させて、英語の文に日本語が無いことを見る（SPEC i18n 4.6、TI-10 の終わりの条件）。
// 訳さないのは CHANGELOG.md の見出しの言葉（壊す変更・未公開）だけ。英語の文では、その字のまま出して英語を添える。
// ---------------------------------------------------------------------------------------------

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff\uff01-\uff60\u3000-\u303f]/

/** release.ts が出すものを全部の種類で出させる（どの印も1回は出る）。 */
function everyIssue(): Issue[] {
  const changelogs: [string, string][] = [
    ['', 'x'],
    [LOG('## v1\n\n## 1.x — 2026-01-01\n'), '1.0.0'],
    [LOG(`## 2.0.0 — 2026-02-01\n\n## 1.0.0 — ${UNRELEASED_WORD}\n\n## 1.0.0 — 2026-01-01\n`), '2.0.0'],
    [LOG(`## 1.1.0 — 2026-02-01\n\n### Added\n\n- x\n\n### ${BREAKING_HEADING}\n\n## 1.0.0 — 2026-01-01\n`), '1.1.0'],
    [LOG(`## 1.1.0 — 2026-02-01\n\n### ${BREAKING_HEADING}\n\n- y\n\n## 1.0.0 — 2026-01-01\n`), '1.1.0'],
    [LOG(`## 0.3.1 — 2026-02-01\n\n### ${BREAKING_HEADING}\n\n- y\n\n## 0.3.0 — 2026-01-01\n`), '0.3.1'],
  ]
  const unsafe = [
    'DROP TABLE a;',
    'ALTER TABLE x RENAME TO y;',
    'ALTER TABLE a DROP c;',
    'DROP INDEX i;',
    'PRAGMA foreign_keys=OFF;',
    'DELETE FROM a;',
    'REPLACE INTO a VALUES (1);',
    'ALTER TABLE a ADD b text NOT NULL;',
    'CREATE TABLE __new_a (id text);',
  ].join('\n')
  const broken: MigrationSet = {
    files: [
      { name: '0000_a.sql', text: unsafe },
      { name: 'bad.sql', text: '' },
      { name: '0005_c.sql', text: '' },
    ],
    journal: null,
    released: null,
  }
  const drifted: MigrationSet = {
    files: [{ name: '0000_a.sql', text: 'CREATE TABLE a (id text);' }],
    journal: { entries: [{ idx: 1, tag: '0000_b' }] },
    released: {
      baseline: { version: 'v1', commit: 'x', lastMigration: 'nope' },
      migrations: { '0000_a.sql': 'changed', '0009_z.sql': 'gone' },
    },
  }
  const cautions: MigrationSet = {
    files: [
      {
        name: '0001_b.sql',
        text: "CREATE UNIQUE INDEX u ON t (e);\nCREATE TRIGGER g BEFORE INSERT ON t BEGIN SELECT RAISE(ABORT, 'no'); END;\nUPDATE t SET a = 1;",
      },
    ],
    journal: null,
    released: { baseline: { version: null, commit: 'a'.repeat(40), lastMigration: '0000_a.sql' }, migrations: {} },
  }
  return [
    ...changelogs.flatMap(([text, pv]) => checkChangelogIssues(text, pv)),
    ...checkMigrationIssues(broken),
    ...checkMigrationIssues(drifted),
    ...migrationCautionIssues(cautions),
  ]
}

const keysOf = (i: Issue): string[] => [
  i.key,
  ...Object.values(i.vars ?? {}).flatMap((v) => (typeof v === 'object' ? keysOf(v) : [])),
]

describe('release.ts: codes and values; the sentences come from the tables', () => {
  test('every release.* message is produced by some rule (the trigger set covers them all)', () => {
    const produced = new Set(everyIssue().flatMap(keysOf))
    const all = Object.keys(TABLES.en).filter((k) => k.startsWith('release.'))
    expect(all.filter((k) => !produced.has(k))).toEqual([])
  })
  test('in English, refusals and cautions have no Japanese except the CHANGELOG heading words', () => {
    setLang('en')
    const lines = everyIssue().map(issueText)
    expect(lines.length).toBeGreaterThan(30)
    const leaks = lines.filter((l) => JAPANESE.test(l.split(BREAKING_HEADING).join('').split(UNRELEASED_WORD).join('')))
    expect(leaks).toEqual([])
    // 見出しの言葉は、その字のまま、英語を添えて出す。
    expect(lines.join('\n')).toContain(`"### ${BREAKING_HEADING}" (breaking changes)`)
    expect(lines.join('\n')).toContain(`"${UNRELEASED_WORD}" (unreleased)`)
  })
  test('in Japanese, the same refusals keep their old wording', () => {
    setLang('ja')
    const text = everyIssue().map(issueText).join('\n')
    expect(text).toContain('0000_a.sql: DROP TABLE（表を消す・作り直す）。packages/api/drizzle/README.md の決まり')
    expect(text).toContain('1.0.0: 未公開は、いちばん上の節だけ')
    expect(text).toContain('1.1.0: 「### 壊す変更」は節の頭に書く')
  })
  test.each(['ja', 'en'] as const)('bun scripts/check-release.ts --lang=%s on this repository', (lang) => {
    const p = Bun.spawnSync(['bun', 'scripts/check-release.ts', `--lang=${lang}`], { cwd: ROOT })
    expect(p.exitCode).toBe(0)
    const out = p.stdout.toString()
    if (lang === 'ja') expect(out).toContain('決まりどおり')
    else {
      expect(out).toContain('rules followed')
      expect(out).not.toMatch(JAPANESE)
    }
  })
})
