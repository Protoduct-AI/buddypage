import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseJsonc } from '../packages/calc/scripts/deploy'
import { ROOT } from './lib/files'
import { FakeCloud } from './lib/fake-cloud'
import {
  DEPLOY,
  EXAMPLE,
  type Inputs,
  ratelimitBaseFor,
  runSetup,
  SetupError,
  type State,
  setupVersionProblem,
} from './setup'
import {
  formatUpgradePlan,
  makeUpgradePlan,
  parseApplied,
  parseBookmark,
  parseUnapplied,
  runUpgrade,
  type UpgradeDeps,
  type UpgradeFlags,
} from './upgrade'
import { setLang } from './lib/messages'
import { BREAKING_HEADING, checkMigrations, versionSchemeMark } from './lib/release'

// 文を見るテストは、日本語で書いてある（英語は下の「English output」で見る）。
beforeEach(() => setLang('ja'))

// `bun run upgrade`（TO-5）を、Cloudflare のまね（scripts/lib/fake-cloud.ts）で確かめる。本物の Cloudflare には触らない。

const INPUTS: Inputs = {
  name: 'pages',
  publicOrigin: 'https://pages.example.com',
  accessTeamDomain: 'myteam.cloudflareaccess.com',
  ownerEmail: 'owner@example.com',
  contentOrigin: 'https://pages-content.sub.workers.dev',
  calc: true,
  ratelimitBase: ratelimitBaseFor('pages'),
}
const FLAGS: UpgradeFlags = { dryRun: false, allowMajor: false, rollback: false }
const BOOKMARK = '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683'

const CHANGELOG = `# 版の記録

## 2.0.0 — 未公開

### 壊す変更

- 設定の名前 X を Y に替えた。上げる前に Y を入れる

## 1.1.0 — 2026-12-10

### 足したもの

- 表 things（0014）

## 1.0.0 — 2026-12-01

- 最初
`

const journal = (names: string[]) =>
  JSON.stringify({ entries: names.map((n, idx) => ({ idx, tag: n.replace(/\.sql$/, '') })) })
const M13 = Array.from({ length: 14 }, (_, i) => `${String(i).padStart(4, '0')}_m${i}.sql`)
const M14 = [...M13, '0014_things.sql']

/** 版 `version`・移行 `migrations` のコードを、まねの中に置く。 */
function code(cloud: FakeCloud, version: string, migrations: string[], git: string) {
  cloud.files.set('package.json', JSON.stringify({ name: 'app-root', version }))
  cloud.files.set('packages/api/drizzle/meta/_journal.json', journal(migrations))
  cloud.version = git
}

function upgradeDeps(cloud: FakeCloud, answer: string | null = null): UpgradeDeps {
  return { ...cloud.deps(), ask: () => answer, now: () => new Date('2026-12-10T01:02:03.000Z') }
}

const saver = (cloud: FakeCloud) => (s: State) => cloud.files.set('.setup/pages.json', JSON.stringify(s))
const saved = (cloud: FakeCloud) => JSON.parse(cloud.files.get('.setup/pages.json') as string) as State

/** 1.0.0（移行 0000〜0013）を setup で置いた状態。 */
async function installed(): Promise<{ cloud: FakeCloud; state: State }> {
  const cloud = new FakeCloud()
  code(cloud, '1.0.0', M13, 'g1')
  const state: State = { inputs: INPUTS, ids: {}, done: {} }
  await runSetup(INPUTS, cloud.deps(), state, saver(cloud))
  cloud.calls = []
  cloud.deployed = []
  cloud.migrations = 0
  cloud.applied = [...M13]
  return { cloud, state: saved(cloud) }
}

/** 状態の版を、新番号の印つきで替える（印の無い版は旧番号として読み替わる）。 */
const at = (state: State, version: string, more: Partial<State> = {}): State => ({
  ...state,
  version,
  versionScheme: versionSchemeMark(version),
  ...more,
})

function planFor(cloud: FakeCloud, state: State, flags = FLAGS, problems: string[] = []) {
  const deps = cloud.deps()
  const pv = JSON.parse(deps.readFile('package.json') as string).version
  const names = (
    JSON.parse(deps.readFile('packages/api/drizzle/meta/_journal.json') as string).entries as { tag: string }[]
  ).map((e) => `${e.tag}.sql`)
  return makeUpgradePlan(state, pv, CHANGELOG, names, problems, flags)
}

describe('setup が置いた版を覚える', () => {
  test('setup の後、状態のファイルに版と移行の一覧がある', async () => {
    const { state } = await installed()
    expect(state.version).toBe('1.0.0')
    expect(state.migrations).toEqual(M13)
  })
  test('置いた版とコードの版が違えば、setup は止まって upgrade を勧める', () => {
    const st: State = { inputs: INPUTS, ids: {}, done: {}, version: '1.0.0', versionScheme: versionSchemeMark('1.0.0') }
    expect(setupVersionProblem(st, '1.1.0')).toMatch(/bun run upgrade/)
    expect(setupVersionProblem(st, '1.0.0')).toBeNull()
    expect(setupVersionProblem({ ...st, version: undefined }, '1.1.0')).toBeNull()
    expect(setupVersionProblem(null, '1.1.0')).toBeNull()
  })
})

describe('計画（--dry-run。Cloudflare に触らない）', () => {
  test('minor: 間の版の節と、当てる移行（状態の記録との差）を出す', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    const plan = planFor(cloud, state)
    expect(plan).toMatchObject({
      from: '1.0.0',
      to: '1.1.0',
      kind: 'minor',
      pending: ['0014_things.sql'],
      problems: [],
    })
    expect(plan.changes.map((c) => c.version)).toEqual(['1.1.0'])
    const text = formatUpgradePlan(plan, INPUTS, FLAGS).join('\n')
    expect(text).toContain('置いた版: 1.0.0 → このコードの版: 1.1.0（minor（足し））')
    expect(text).toContain('  - 0014_things.sql')
    expect(text).toContain('D1 pages-db の今の時点の印（Time Travel）')
    expect(text).toContain('pages-calc → pages-content → pages')
    expect(cloud.calls).toEqual([])
  })

  test('major（壊す変更）は --allow-major が要り、壊す変更を先に出す', async () => {
    const { cloud, state } = await installed()
    code(cloud, '2.0.0', M14, 'g2')
    const plan = planFor(cloud, state)
    expect(plan.problems.join('\n')).toMatch(/--allow-major/)
    const text = formatUpgradePlan(plan, INPUTS, FLAGS).join('\n')
    expect(text.indexOf('壊す変更（先に読む）')).toBeLessThan(text.indexOf('間の版'))
    expect(text).toContain('2.0.0: 設定の名前 X を Y に替えた')
    expect(planFor(cloud, state, { ...FLAGS, allowMajor: true }).problems).toEqual([])
  })

  test('古い版へは --rollback だけ。--rollback は古い版でだけ。戻すときは移行を当てない', async () => {
    const { cloud, state } = await installed()
    const newer = at(state, '1.1.0', { migrations: M14 })
    code(cloud, '1.0.0', M13, 'g1')
    expect(planFor(cloud, newer).problems.join('\n')).toMatch(/--rollback を付ける/)
    const back = planFor(cloud, newer, { ...FLAGS, rollback: true })
    expect(back).toMatchObject({ kind: 'older', pending: [], problems: [] })
    expect(back.changes.map((c) => c.version)).toEqual(['1.1.0'])
    code(cloud, '1.1.0', M14, 'g2')
    expect(planFor(cloud, state, { ...FLAGS, rollback: true }).problems.join('\n')).toMatch(/古いコードでだけ使う/)
  })

  test('移行の決まりに外れていれば、上げない', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    const plan = planFor(cloud, state, FLAGS, ['0014_things.sql: DROP TABLE（表を消す・作り直す）'])
    expect(plan.problems).toEqual(['移行の決まり: 0014_things.sql: DROP TABLE（表を消す・作り直す）'])
  })

  test('TO-5 より前の setup（版の記録なし）: 警告を出して、上げてよい', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.0.0', M13, 'g2')
    const plan = planFor(cloud, { ...state, version: undefined, migrations: undefined })
    expect(plan.problems).toEqual([])
    expect(plan.warnings.join('\n')).toMatch(/TO-5 より前の setup/)
  })
})

describe('上げる（まね）', () => {
  test('印を取って控え → 移行 → 計算・中身・本体の順に置き、版を書く。秘密は出ない', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.unapplied = ['0014_things.sql']
    const plan = planFor(cloud, state)
    await runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), plan, FLAGS)
    const at = (prefix: string) => cloud.calls.findIndex((c) => c.startsWith(prefix))
    expect(at('d1 time-travel info pages-db --json')).toBeGreaterThanOrEqual(0)
    expect(at('d1 time-travel info')).toBeLessThan(at('d1 migrations list DB --remote'))
    expect(at('d1 migrations list')).toBeLessThan(at('d1 migrations apply DB --remote'))
    expect(at('d1 migrations apply')).toBeLessThan(at('deploy '))
    expect(cloud.deployed).toEqual(['calc', 'content', 'api'])
    const st = saved(cloud)
    expect(st.version).toBe('1.1.0')
    expect(st.migrations).toEqual(M14)
    expect(st.upgrades).toEqual([
      {
        from: '1.0.0',
        to: '1.1.0',
        kind: 'upgrade',
        at: '2026-12-10T01:02:03.000Z',
        bookmark: BOOKMARK,
        finished: true,
      },
    ])
    expect(cloud.log.join('\n')).toContain(`time-travel restore pages-db --bookmark=${BOOKMARK}`)
    expect(cloud.log.join('\n')).toContain('当てる移行: 0014_things.sql')
    cloud.expectNoLeak()
  })

  test('印を取れなければ、移行も置き直しもせずに止まる（版は前のまま）', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.bookmark = null
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(/今の時点の印を取れなかった/)
    expect(cloud.calls.some((c) => c.startsWith('d1 migrations apply'))).toBe(false)
    expect(cloud.deployed).toEqual([])
    expect(saved(cloud).version).toBe('1.0.0')
    expect(saved(cloud).upgrades?.[0]).toMatchObject({ bookmark: null, finished: false })
  })

  test('端末で「控えた？」に yes でなければ、移行の前に止まる', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud, 'no'), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(SetupError)
    expect(cloud.migrations).toBe(0)
    expect(saved(cloud).upgrades?.[0].bookmark).toBe(BOOKMARK)
  })

  test('D1 のほうが新しい（このコードに無い移行が当たっている）なら、移行の前に止まる', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.applied = [...M14, '0015_elsewhere.sql']
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(/このコードに無い移行が当たっている: 0015_elsewhere\.sql/)
    expect(cloud.migrations).toBe(0)
    expect(cloud.deployed).toEqual([])
  })

  test('D1 の当たった移行・当たっていない移行を読めなければ、移行の前に止まる（閉じる側）', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.applied = null
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(/当たった移行を読めなかった/)
    expect(cloud.migrations).toBe(0)
    const c2 = (await installed()).cloud
    code(c2, '1.1.0', M14, 'g2')
    c2.failAt = (args) => args[1] === 'migrations' && args[2] === 'list'
    const st2 = saved(c2)
    await expect(runUpgrade(INPUTS, upgradeDeps(c2), st2, saver(c2), planFor(c2, st2), FLAGS)).rejects.toThrow(
      /当たっていない移行を読めなかった/,
    )
    expect(c2.migrations).toBe(0)
  })

  test('途中（本体を置く所）で止まっても、もう一度流せば続きから終わる', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.failAt = (args) => args[0] === 'deploy' && !args[2].includes('content')
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(SetupError)
    expect(saved(cloud).version).toBe('1.0.0')
    cloud.failAt = null
    cloud.deployed = []
    const again = saved(cloud)
    await runUpgrade(INPUTS, upgradeDeps(cloud), again, saver(cloud), planFor(cloud, again), FLAGS)
    expect(cloud.deployed).toEqual(['api'])
    const st = saved(cloud)
    expect(st.version).toBe('1.1.0')
    expect(st.upgrades?.map((u) => u.finished)).toEqual([false, true])
  })

  test('--rollback: 印は取り、移行は流さず、前の版のコードを置いて版を戻す', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.unapplied = ['0014_things.sql']
    await runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS)
    expect(cloud.applied).toEqual(M14)
    cloud.calls = []
    cloud.deployed = []
    code(cloud, '1.0.0', M13, 'g1')
    const st = saved(cloud)
    const flags = { ...FLAGS, rollback: true }
    await runUpgrade(INPUTS, upgradeDeps(cloud), st, saver(cloud), planFor(cloud, st, flags), flags)
    expect(cloud.calls.some((c) => c.startsWith('d1 time-travel info'))).toBe(true)
    expect(cloud.calls.some((c) => c.startsWith('d1 migrations'))).toBe(false)
    expect(cloud.log.join('\n')).toContain('D1 にあって、このコードに無い移行（戻す間もそのまま）: 0014_things.sql')
    expect(cloud.deployed).toEqual(['calc', 'content', 'api'])
    const after = saved(cloud)
    expect(after.version).toBe('1.0.0')
    expect(after.migrations).toEqual(M14)
    expect(after.upgrades?.map((u) => u.kind)).toEqual(['upgrade', 'rollback'])
  })
})

// 手で足した設定（書き込み止め・メール・上限）が、上げても戻しても消えない（TO-3b）。
// 2026-12-20 の番号の付け直し（SPEC_roadmap_v01 6.4）。印の無い状態の旧番号は、新番号に読み替える。
const RENUMBERED = `# 版の記録

## 0.3.0 — 未公開

旧番号 3.0.0

### 壊す変更

- 文書の決まりを版 4 に

## 0.2.0 — 2026-12-08

旧番号 2.0.0

### 壊す変更

- 文書の決まりを版 3 に

## 0.1.4 — 2026-12-07

## 0.1.3 — 2026-12-07

## 0.1.2 — 2026-12-07

## 0.1.1 — 2026-12-03

## 0.1.0 — 2026-12-01
`
const M16 = Array.from({ length: 17 }, (_, i) => `${String(i).padStart(4, '0')}_m${i}.sql`)
const M22 = Array.from({ length: 23 }, (_, i) => `${String(i).padStart(4, '0')}_m${i}.sql`)

/** 旧番号の版（印なし）を、移行 `migrations` で置いた状態（0.3.0 より前のコードが書いた形）。 */
async function installedLegacy(version: string, migrations: string[]): Promise<{ cloud: FakeCloud; state: State }> {
  const cloud = new FakeCloud()
  code(cloud, version, migrations, 'g1')
  const state: State = { inputs: INPUTS, ids: {}, done: {} }
  await runSetup(INPUTS, cloud.deps(), state, saver(cloud))
  const st = saved(cloud)
  delete st.versionScheme
  cloud.files.set('.setup/pages.json', JSON.stringify(st))
  cloud.calls = []
  cloud.deployed = []
  cloud.migrations = 0
  cloud.applied = [...migrations]
  return { cloud, state: st }
}

const renumberedPlan = (state: State, flags = FLAGS) => makeUpgradePlan(state, '0.3.0', RENUMBERED, M22, [], flags)

describe('番号の付け直し（旧番号の状態を読む）', () => {
  test('印の無い 1.0.1 → 0.3.0: 0.1.1 と読み、--allow-major が無いと止まり、移行 0017〜0022 が残りに出る', async () => {
    const { state } = await installedLegacy('1.0.1', M16)
    expect(state.version).toBe('1.0.1')
    expect(state.versionScheme).toBeUndefined()
    const plan = renumberedPlan(state)
    expect(plan).toMatchObject({ from: '0.1.1', fromLegacy: '1.0.1', to: '0.3.0', kind: 'minor' })
    expect(plan.problems.join('\n')).toMatch(/--allow-major/)
    expect(plan.pending).toEqual(M22.slice(17))
    expect(plan.pending[0]).toBe('0017_m17.sql')
    expect(plan.changes.map((c) => c.version)).toEqual(['0.3.0', '0.2.0', '0.1.4', '0.1.3', '0.1.2'])
    const text = formatUpgradePlan(plan, INPUTS, FLAGS).join('\n')
    expect(text).toContain(
      '置いた版: 1.0.1（旧番号。新番号の 0.1.1） → このコードの版: 0.3.0（minor（0.x の壊す変更あり））',
    )
    expect(text).toContain('  - 0.3.0: 文書の決まりを版 4 に')
    expect(text).toContain('  - 0.2.0: 文書の決まりを版 3 に')
    expect(renumberedPlan(state, { ...FLAGS, allowMajor: true }).problems).toEqual([])
  })

  test('印の無い 3.0.0 → 0.3.0: 同じ版（流し直す）。setup も止めない', async () => {
    const { state } = await installedLegacy('3.0.0', M22)
    const plan = renumberedPlan(state)
    expect(plan).toMatchObject({ from: '0.3.0', fromLegacy: '3.0.0', kind: 'same', problems: [], pending: [] })
    expect(setupVersionProblem(state, '0.3.0')).toBeNull()
    expect(setupVersionProblem({ ...state, version: '1.0.1' }, '0.3.0')).toContain('1.0.1（旧番号。新番号の 0.1.1）')
  })

  test('印のある 1.0.0（先の本当の 1.0.0）→ 0.3.0: 古い版へ下げる、で止まる', async () => {
    const { state } = await installedLegacy('1.0.0', M16)
    const marked = at(state, '1.0.0')
    const plan = renumberedPlan(marked)
    expect(plan).toMatchObject({ from: '1.0.0', fromLegacy: null, kind: 'older' })
    expect(plan.problems.join('\n')).toMatch(/--rollback を付ける/)
    expect(plan.problems.join('\n')).not.toMatch(/旧番号/)
  })

  test('印が無く、表にも無い版で古い版へ下げるときは、番号の付け直しを案内する', async () => {
    const { state } = await installedLegacy('3.1.0', M22)
    const plan = renumberedPlan(state)
    expect(plan.kind).toBe('older')
    expect(plan.problems.join('\n')).toContain('docs/upgrade.md の「番号の付け直し」')
  })

  test('上げた後の状態に 0.3.0 と新番号の印がある。もう一度の計画は「同じ版」', async () => {
    const { cloud, state } = await installedLegacy('1.0.1', M16)
    code(cloud, '0.3.0', M22, 'g2')
    cloud.unapplied = M22.slice(17)
    const flags = { ...FLAGS, allowMajor: true }
    await runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), renumberedPlan(state, flags), flags)
    const st = saved(cloud)
    expect(st.version).toBe('0.3.0')
    expect(st.versionScheme).toEqual({ scheme: 2, version: '0.3.0' })
    expect(st.migrations).toEqual(M22)
    expect(st.upgrades?.at(-1)).toMatchObject({ from: '0.1.1', to: '0.3.0', finished: true })
    expect(cloud.log.join('\n')).toContain('1.0.1（旧番号。新番号の 0.1.1）')
    expect(renumberedPlan(st)).toMatchObject({ from: '0.3.0', fromLegacy: null, kind: 'same', problems: [] })
  })

  test('新しく置く: setup の後の状態に 0.3.0 と印がある', async () => {
    const cloud = new FakeCloud()
    code(cloud, '0.3.0', M22, 'g1')
    await runSetup(INPUTS, cloud.deps(), { inputs: INPUTS, ids: {}, done: {} }, saver(cloud))
    expect(saved(cloud)).toMatchObject({ version: '0.3.0', versionScheme: { scheme: 2, version: '0.3.0' } })
  })

  test('English: the old number is explained in the plan', async () => {
    setLang('en')
    const { state } = await installedLegacy('1.0.1', M16)
    const text = formatUpgradePlan(renumberedPlan(state), INPUTS, FLAGS).join('\n')
    expect(text).toContain(
      'Deployed version: 1.0.1 (old number; 0.1.1 in the new numbering) → this code: 0.3.0 (minor (0.x, with breaking changes))',
    )
    const { state: odd } = await installedLegacy('3.1.0', M22)
    expect(renumberedPlan(odd).problems.join('\n')).toContain('docs/en/upgrade.md, "Renumbering"')
  })
})

describe('手で足した設定を引き継ぐ（TO-3b）', () => {
  type Cfg = Record<string, unknown>
  const apiOf = (cloud: FakeCloud) => parseJsonc(cloud.files.get(DEPLOY.api) as string)
  const varsOf = (cloud: FakeCloud) => apiOf(cloud).vars as Cfg
  const handEdit = (cloud: FakeCloud) => {
    const cfg = apiOf(cloud)
    const vars = cfg.vars as Cfg
    vars.WRITE_FREEZE = '1'
    vars.MAIL_PROVIDER = 'cloudflare'
    vars.MAIL_FROM = 'pages-mail@mail.example.com'
    vars.LIMIT_ARTIFACTS = '500'
    vars.LIMIT_MEMBERS = 20
    cfg.send_email = [{ name: 'MAIL' }]
    cloud.files.set(DEPLOY.api, JSON.stringify(cfg, null, 2))
  }
  const expectKept = (cloud: FakeCloud) => {
    const vars = varsOf(cloud)
    expect(vars.WRITE_FREEZE).toBe('1')
    expect(vars.MAIL_PROVIDER).toBe('cloudflare')
    expect(vars.MAIL_FROM).toBe('pages-mail@mail.example.com')
    expect(vars.LIMIT_ARTIFACTS).toBe('500')
    expect(vars.LIMIT_MEMBERS).toBe(20)
    expect(apiOf(cloud).send_email).toEqual([{ name: 'MAIL' }])
    expect(cloud.log.join('\n')).toContain('書き込み止め（WRITE_FREEZE）は入ったまま')
    expect(cloud.log.join('\n')).not.toContain('pages-mail@mail.example.com')
  }
  /** 新しい版のひな形（日付を上げた）。 */
  const newerExample = () => {
    const ex = parseJsonc(readFileSync(join(ROOT, EXAMPLE.api), 'utf8'))
    ex.compatibility_date = '2027-01-01'
    return JSON.stringify(ex)
  }

  test('上げる → 戻す（--rollback）を通しても、書き込み止め・メール・LIMIT_* が残る。ひな形の変更は版に合わせる', async () => {
    expect(existsSync(join(ROOT, EXAMPLE.api))).toBe(true)
    const { cloud, state } = await installed()
    handEdit(cloud)
    // 上げる（新しい版のひな形）。
    code(cloud, '1.1.0', M14, 'g2')
    cloud.files.set(EXAMPLE.api, newerExample())
    cloud.unapplied = ['0014_things.sql']
    cloud.log = []
    await runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS)
    expectKept(cloud)
    expect(apiOf(cloud).compatibility_date).toBe('2027-01-01')
    // 戻す（前の版のコードとひな形）。書き込み止めは外れない。
    code(cloud, '1.0.0', M13, 'g1')
    cloud.files.delete(EXAMPLE.api)
    cloud.log = []
    cloud.deployed = []
    const st = saved(cloud)
    const flags = { ...FLAGS, rollback: true }
    await runUpgrade(INPUTS, upgradeDeps(cloud), st, saver(cloud), planFor(cloud, st, flags), flags)
    expectKept(cloud)
    expect(apiOf(cloud).compatibility_date).toBe(
      parseJsonc(readFileSync(join(ROOT, EXAMPLE.api), 'utf8')).compatibility_date,
    )
    expect(cloud.deployed).toContain('api')
    // もう一度上げても残る。
    code(cloud, '1.1.0', M14, 'g2')
    cloud.files.set(EXAMPLE.api, newerExample())
    cloud.log = []
    const st2 = saved(cloud)
    await runUpgrade(INPUTS, upgradeDeps(cloud), st2, saver(cloud), planFor(cloud, st2), FLAGS)
    expectKept(cloud)
    cloud.expectNoLeak()
  })

  test('手で変えた所と新しいひな形が同じ所を変えていれば、移行の前に止まる（版は前のまま）', async () => {
    const { cloud, state } = await installed()
    const cfg = apiOf(cloud)
    cfg.compatibility_date = '2026-12-24'
    cloud.files.set(DEPLOY.api, JSON.stringify(cfg))
    code(cloud, '1.1.0', M14, 'g2')
    cloud.files.set(EXAMPLE.api, newerExample())
    cloud.unapplied = ['0014_things.sql']
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(/compatibility_date/)
    expect(cloud.migrations).toBe(0)
    expect(cloud.deployed).toEqual([])
    expect(saved(cloud).version).toBe('1.0.0')
  })
})

describe('wrangler の出力を読む', () => {
  test('Time Travel の印: JSON の bookmark か、文の中の印の形', () => {
    expect(parseBookmark(JSON.stringify({ bookmark: BOOKMARK, timestamp: 'x' }))).toBe(BOOKMARK)
    expect(parseBookmark(`🚧 The current bookmark is '${BOOKMARK}'\n⚡️ To restore …`)).toBe(BOOKMARK)
    expect(parseBookmark('[{"bookmark":""}]')).toBeNull()
    expect(parseBookmark('error')).toBeNull()
  })
  test('当たっていない移行の一覧（読めない形は null＝止める）', () => {
    expect(parseUnapplied('✅ No migrations to apply!')).toEqual([])
    expect(parseUnapplied('\x1b[33mupdate available\x1b[0m\n✅ No migrations to apply!')).toEqual([])
    expect(
      parseUnapplied('Migrations to be applied:\n│ 0015_b.sql │\n│ 0014_a.sql │\n│ 0014_Add_X.sql │\n│ 0014_a.sql │'),
    ).toEqual(['0014_Add_X.sql', '0014_a.sql', '0015_b.sql'])
    expect(parseUnapplied('Migrations to be applied:\n(table drawn differently)')).toBeNull()
    expect(parseUnapplied('something else entirely')).toBeNull()
    expect(parseUnapplied('')).toBeNull()
  })
  test('当たった移行の一覧（d1 execute --json。読めない形は null）', () => {
    expect(parseApplied('[{"results":[{"name":"0000_a.sql"},{"name":"0001_b.sql"}],"success":true}]')).toEqual([
      '0000_a.sql',
      '0001_b.sql',
    ])
    expect(parseApplied('notice line\n[{"results":[],"success":true}]')).toEqual([])
    expect(parseApplied('[{"results":[{"name":1}],"success":true}]')).toBeNull()
    expect(parseApplied('[{"results":[],"success":false}]')).toBeNull()
    expect(parseApplied('[{"results":[{"name":"0000_a.sql"}]}]')).toBeNull()
    expect(parseApplied('[{}]')).toBeNull()
    expect(parseApplied('error')).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// 英語の出力（SPEC i18n 4.6）。上のテストは日本語で見る。
// ---------------------------------------------------------------------------------------------

describe('English output', () => {
  beforeEach(() => setLang('en'))

  test('the plan is in English and links to the English guide', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    const text = formatUpgradePlan(planFor(cloud, state), INPUTS, FLAGS).join('\n')
    expect(text).toContain('Deployed version: 1.0.0 → this code: 1.1.0 (minor (additions))')
    expect(text).toContain('  - 0014_things.sql')
    expect(text).toContain('Take the current D1 pages-db bookmark (Time Travel)')
    expect(text).toContain('4. Deploy: pages-calc → pages-content → pages')
    expect(text).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/)
    const older = at(state, '2.0.0')
    const problems = planFor(cloud, older).problems.join('\n')
    expect(problems).toContain('add --rollback')
    expect(problems).toContain('docs/en/self-host.md section 2b')
    // 壊す変更の見出しは、CHANGELOG.md の見出しのまま（版の記録は訳さない）。
    code(cloud, '2.0.0', M14, 'g3')
    const major = planFor(cloud, state)
    expect(major.problems.join('\n')).toContain('There are breaking changes (major 1.0.0 → 2.0.0)')
    expect(formatUpgradePlan(major, INPUTS, FLAGS).join('\n')).toContain('read first):')
  })

  test('the real run logs in English', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.unapplied = ['0014_things.sql']
    await runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS)
    const log = cloud.log.join('\n')
    expect(log).toContain('D1 restore point (Time Travel): pages-db')
    expect(log).toContain(`to roll back D1 too: bunx wrangler d1 time-travel restore pages-db --bookmark=${BOOKMARK}`)
    expect(log).toContain('migrations to apply: 0014_things.sql')
    expect(log).toContain('upgraded: 1.0.0 → 1.1.0')
    cloud.expectNoLeak()
  })

  test('migration rule refusals and cautions reach the plan in English (no Japanese except the heading word)', async () => {
    const { cloud, state } = await installed()
    code(cloud, '2.0.0', M14, 'g3')
    const bad = checkMigrations({
      files: [{ name: '0000_a.sql', text: 'DROP TABLE a;' }],
      journal: null,
      released: null,
    })
    const plan = planFor(cloud, state, FLAGS, bad)
    const said = [...plan.problems, ...plan.warnings].join('\n')
    expect(said).toContain('migration rules: 0000_a.sql: DROP TABLE (drops or rebuilds a table)')
    expect(said).toContain(`"### ${BREAKING_HEADING}" (breaking changes)`)
    expect(said.split(BREAKING_HEADING).join('')).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/)
  })

  test('refusals are in English', async () => {
    const { cloud, state } = await installed()
    code(cloud, '1.1.0', M14, 'g2')
    cloud.bookmark = null
    await expect(
      runUpgrade(INPUTS, upgradeDeps(cloud), state, saver(cloud), planFor(cloud, state), FLAGS),
    ).rejects.toThrow(/could not get the current bookmark of D1 pages-db/)
  })
})
