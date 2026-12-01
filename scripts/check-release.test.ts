import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageVersion, readMigrationSet } from './check-release'
import { ROOT } from './lib/files'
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
} from './lib/release'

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
    expect(packageVersion()).toBe('1.0.0')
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
