import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseJsonc } from '../packages/calc/scripts/deploy'
import { ROOT } from './lib/files'
import {
  limitProblemsOf,
  BYPASS_PATHS,
  PROJECTS_PATH,
  keepsProjectsOff,
  projectsModeOf,
  MANAGED,
  carryOver,
  fingerprintsOf,
  formatCarry,
  readCurrent,
  renderedIsStale,
  toFileText,
  DEPLOY,
  EXAMPLE,
  type Inputs,
  SECRET_NAMES,
  SetupError,
  type State,
  accessSteps,
  checkInputs,
  formatPlan,
  generateSecret,
  leftoverPlaceholders,
  loadState,
  makePlan,
  parseR2Names,
  ratelimitBaseFor,
  readExamples,
  redact,
  registrableDomain,
  renderApi,
  resolveInputs,
  runSetup,
  sameSiteGuess,
} from './setup'
import { FakeCloud } from './lib/fake-cloud'
import { type Lang, setLang } from './lib/messages'

// 文を見るテストは、日本語で書いてある（英語は下の「英語の出力」と --dry-run の両方の言語の回で見る）。
beforeEach(() => setLang('ja'))

const read = (rel: string) => parseJsonc(readFileSync(join(ROOT, rel), 'utf8'))
const fsDeps = {
  readFile: (rel: string) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : null),
}

const INPUTS: Inputs = {
  name: 'pages',
  publicOrigin: 'https://pages.example.com',
  accessTeamDomain: 'myteam.cloudflareaccess.com',
  ownerEmail: 'owner@example.com',
  contentOrigin: 'https://pages-content.sub.workers.dev',
  calc: true,
  ratelimitBase: ratelimitBaseFor('pages'),
}

// ---------------------------------------------------------------------------------------------
// ひな形と、手元の設定の形が、ずれていない
// ---------------------------------------------------------------------------------------------

type Cfg = Record<string, unknown>
/** 束ねの形（名前・種類・決まった値）だけを抜く。ID・名前・オリジンなど、配置ごとの値は落とす。 */
function shape(cfg: Cfg) {
  const pick = (k: string) => cfg[k]
  // PROJECTS_MODE は、新しく置く配置にだけ書く値（R2）。手元の wrangler.jsonc は、コードの既定（off）のまま。
  const vars = Object.keys((cfg.vars as Cfg | undefined) ?? {})
    .filter((k) => k !== 'CONTENT_ORIGIN' && k !== 'PROJECTS_MODE')
    .sort()
  return {
    main: pick('main'),
    compatibility_date: pick('compatibility_date'),
    compatibility_flags: pick('compatibility_flags'),
    observability: pick('observability'),
    logpush: pick('logpush'),
    preview_urls: pick('preview_urls'),
    limits: pick('limits'),
    build: pick('build'),
    assets: pick('assets'),
    vars,
    d1: ((cfg.d1_databases as Cfg[] | undefined) ?? []).map((d) => [d.binding, d.migrations_dir]),
    r2: ((cfg.r2_buckets as Cfg[] | undefined) ?? []).map((d) => d.binding),
    kv: ((cfg.kv_namespaces as Cfg[] | undefined) ?? []).map((d) => d.binding),
    durable_objects: pick('durable_objects'),
    migrations: pick('migrations'),
    services: ((cfg.services as Cfg[] | undefined) ?? []).map((s) => s.binding),
    ratelimits: ((cfg.ratelimits as Cfg[] | undefined) ?? []).map((r) => [r.name, r.simple]),
    triggers: pick('triggers'),
    send_email: pick('send_email'),
    keys: Object.keys(cfg)
      .filter((k) => !['$schema', 'routes', 'account_id'].includes(k))
      .sort(),
  }
}

describe('ひな形（wrangler.example.jsonc）', () => {
  for (const pkg of ['api', 'content', 'calc'] as const) {
    test(`${pkg}: 束ねの形が wrangler.jsonc と同じ（束ねを足したら、両方に足す）`, () => {
      expect(shape(read(EXAMPLE[pkg]))).toEqual(shape(read(`packages/${pkg}/wrangler.jsonc`)))
    })
    test(`${pkg}: 配置ごとの値は、全部 REPLACE_WITH_ の印（手元の値・ID が残っていない）`, () => {
      const text = readFileSync(join(ROOT, EXAMPLE[pkg]), 'utf8')
      expect(text).not.toMatch(/localhost|127\.0\.0\.1|00000000|app-(db|files|calc|content)/)
      expect(read(EXAMPLE[pkg]).name).toMatch(/^REPLACE_WITH_/)
    })
  }
  test('本体のひな形は、CONTENT_ORIGIN の行を持つ（中身の Worker を置くときに入れる）', () => {
    expect((read(EXAMPLE.api).vars as Cfg).CONTENT_ORIGIN).toBe('REPLACE_WITH_CONTENT_ORIGIN')
  })
  test('作った設定のファイルと状態は、git に入らない', () => {
    const gi = readFileSync(join(ROOT, '.gitignore'), 'utf8')
    expect(gi).toContain('packages/*/wrangler.deploy.jsonc')
    expect(gi).toContain('.setup/')
  })
})

// ---------------------------------------------------------------------------------------------
// 秘密
// ---------------------------------------------------------------------------------------------

describe('秘密', () => {
  test('32 バイトの乱数（64 字の 16 進）で、本体の下限より長く、毎回違う', () => {
    // 本体の下限（packages/api/src/auth/config.ts の MIN_SECRET_LENGTH）を、ソースから読む。
    const src = readFileSync(join(ROOT, 'packages/api/src/auth/config.ts'), 'utf8')
    const min = Number(/const MIN_SECRET_LENGTH = (\d+)/.exec(src)?.[1])
    expect(min).toBeGreaterThan(0)
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const s = generateSecret()
      expect(s).toMatch(/^[0-9a-f]{64}$/)
      expect(s.length).toBeGreaterThanOrEqual(min * 2)
      seen.add(s)
    }
    expect(seen.size).toBe(2000)
  })
  test('偏りが無い（16 進の各字の出方が、ほぼ同じ）', () => {
    const counts = new Map<string, number>()
    for (let i = 0; i < 2000; i++) for (const ch of generateSecret()) counts.set(ch, (counts.get(ch) ?? 0) + 1)
    expect(counts.size).toBe(16)
    const expected = (2000 * 64) / 16
    for (const n of counts.values()) expect(Math.abs(n - expected) / expected).toBeLessThan(0.05)
  })
  test('出力から秘密の値を消す', () => {
    expect(redact('a SECRETVALUE b SECRETVALUE', ['SECRETVALUE'])).toBe('a [伏せた] b [伏せた]')
  })
})

// ---------------------------------------------------------------------------------------------
// 入れる値と、作る設定
// ---------------------------------------------------------------------------------------------

describe('入れる値', () => {
  test('よい値は通る', () => {
    expect(checkInputs(INPUTS)).toEqual([])
  })
  const bad: [string, Partial<Inputs>][] = [
    ['名前に大文字', { name: 'Pages' }],
    ['名前が短い', { name: 'p' }],
    ['本体が http', { publicOrigin: 'http://pages.example.com' }],
    ['本体に道', { publicOrigin: 'https://pages.example.com/app' }],
    ['本体が置き換え前', { publicOrigin: 'REPLACE_WITH_PUBLIC_ORIGIN' }],
    ['本体の workers.dev の頭が名前と違う', { publicOrigin: 'https://other.sub.workers.dev' }],
    ['チームのドメインの形', { accessTeamDomain: 'myteam.example.com' }],
    ['メールの形', { ownerEmail: 'owner' }],
    ['AUD の形', { accessAud: 'abc' }],
    ['中身が本体と同じ', { contentOrigin: 'https://pages.example.com' }],
    ['中身が http', { contentOrigin: 'http://pages-content.sub.workers.dev' }],
    ['中身の workers.dev の頭が名前と違う', { contentOrigin: 'https://content.sub.workers.dev' }],
    ['頻度の制限の番号', { ratelimitBase: 0 }],
  ]
  for (const [what, patch] of bad)
    test(`断る: ${what}`, () => {
      expect(checkInputs({ ...INPUTS, ...patch }).length).toBeGreaterThan(0)
    })
  test('足りない値は、端末でなければ、名前を挙げて止まる', () => {
    expect(() => resolveInputs(['--name', 'pages'], null, null)).toThrow(SetupError)
    try {
      resolveInputs(['--name', 'pages'], null, null)
    } catch (e) {
      expect(String(e)).toContain('--public-origin')
      expect(String(e)).toContain('--owner-email')
      expect(String(e)).toContain('--content-origin か --no-content')
    }
  })
  test('流し直すときは、状態の値を使い、引数で上書きできる', () => {
    const inp = resolveInputs(['--access-aud', 'A'.repeat(64)], INPUTS, null)
    expect(inp).toEqual({ ...INPUTS, accessAud: 'a'.repeat(64) })
  })
})

describe('作る設定', () => {
  const ex = readExamples(fsDeps)
  const ids = { d1Id: 'd1-id', kvSessionsId: 'kv-s', kvOauthId: 'kv-o' }

  test('置き換え前の値は残らない（ACCESS_AUD だけは後から）。Worker が起きるときの確かめも通る', () => {
    const plan = makePlan(INPUTS, ids, ex)
    expect(plan.problems).toEqual([])
    expect(leftoverPlaceholders(plan.configs.api)).toEqual([])
    expect((plan.configs.api.vars as Cfg).ACCESS_AUD).toBe('REPLACE_WITH_ACCESS_AUD')
    const api = plan.configs.api
    expect(api.name).toBe('pages')
    expect((api.d1_databases as Cfg[])[0]).toMatchObject({ database_name: 'pages-db', database_id: 'd1-id' })
    expect((api.r2_buckets as Cfg[])[0].bucket_name).toBe('pages-files')
    expect((api.services as Cfg[])[0]).toEqual({ binding: 'CALC', service: 'pages-calc' })
    expect(plan.configs.content?.name).toBe('pages-content')
    expect(plan.configs.calc?.name).toBe('pages-calc')
  })
  test('自分のドメインは custom_domain、workers.dev は workers_dev', () => {
    const plan = makePlan(INPUTS, ids, ex)
    expect(plan.configs.api.workers_dev).toBe(false)
    expect(plan.configs.api.routes).toEqual([{ pattern: 'pages.example.com', custom_domain: true }])
    expect(plan.configs.content?.workers_dev).toBe(true)
    expect(plan.configs.content?.routes).toBeUndefined()
  })
  test('中身・計算を置かないときは、本体の CONTENT_ORIGIN と束ね CALC を消す', () => {
    const plan = makePlan({ ...INPUTS, contentOrigin: null, calc: false }, ids, ex)
    expect(plan.problems).toEqual([])
    expect((plan.configs.api.vars as Cfg).CONTENT_ORIGIN).toBeUndefined()
    expect(plan.configs.api.services).toBeUndefined()
    expect(plan.workers.map((w) => w.name)).toEqual(['pages'])
  })
  test('頻度の制限の番号は、名前で決まり、10 個が重ならない', () => {
    const a = renderApi(ex.api, INPUTS, ids).ratelimits as { namespace_id: string }[]
    const b = renderApi(ex.api, INPUTS, ids).ratelimits as { namespace_id: string }[]
    expect(a).toEqual(b)
    expect(new Set(a.map((r) => r.namespace_id)).size).toBe(a.length)
    expect(ratelimitBaseFor('pages')).not.toBe(ratelimitBaseFor('pages2'))
    // 手元の設定（4201〜）とは重ならない。
    for (const r of a) expect(Number(r.namespace_id)).toBeGreaterThanOrEqual(100000)
  })
  test('中身が本体と同じ登録ドメインらしいときは、気をつけることに出す（同じアカウントの workers.dev どうしも）', () => {
    const plan = makePlan({ ...INPUTS, contentOrigin: 'https://content.example.com' }, ids, ex)
    expect(plan.warnings.join('\n')).toContain('同じ登録ドメイン')
    const both = makePlan(
      {
        ...INPUTS,
        publicOrigin: 'https://pages.acct.workers.dev',
        contentOrigin: 'https://pages-content.acct.workers.dev',
      },
      ids,
      ex,
    )
    expect(both.warnings.join('\n')).toContain('同じ登録ドメイン')
    // workers.dev どうしでは「workers.dev に置け」とは言わず、別にする道（自分のドメイン・別のアカウント）を出す（TO-6）。
    expect(both.warnings.join('\n')).toContain('acct.workers.dev の下')
    expect(both.warnings.join('\n')).toContain('別のアカウントの workers.dev')
    expect(both.warnings.join('\n')).not.toContain('例 workers.dev')
    expect(plan.warnings.join('\n')).toContain('中身は workers.dev のホスト名でよい')
    // 別の登録ドメインなら出ない。
    expect(makePlan(INPUTS, ids, ex).warnings.join('\n')).not.toContain('同じ登録ドメイン')
  })
  test('登録ドメインの見方: workers.dev・co.jp は後ろの3つ', () => {
    expect(registrableDomain('pages.acct.workers.dev')).toBe('acct.workers.dev')
    expect(sameSiteGuess('https://pages.acct.workers.dev', 'https://pages-content.acct.workers.dev')).toBe(true)
    expect(sameSiteGuess('https://pages.acct.workers.dev', 'https://pages-content.other.workers.dev')).toBe(false)
    expect(sameSiteGuess('https://a.example.co.jp', 'https://b.other.co.jp')).toBe(false)
    expect(sameSiteGuess('https://a.example.co.jp', 'https://b.example.co.jp')).toBe(true)
  })
  test('状態のファイルは、名前を確かめてから読む（.setup の外を読ませない）', () => {
    const reads: string[] = []
    const deps = {
      readFile: (rel: string) => {
        reads.push(rel)
        return null
      },
    }
    expect(() => loadState(deps, '../../x')).toThrow(SetupError)
    expect(reads).toEqual([])
    expect(loadState(deps, 'pages')).toBeNull()
    expect(reads).toEqual(['.setup/pages.json'])
  })
  test('Access の手順: 通す道の一覧に /oauth/authorize と /api が無く、AUD が無ければ流し直しを出す', () => {
    expect(BYPASS_PATHS as readonly string[]).not.toContain('/oauth/authorize')
    expect((BYPASS_PATHS as readonly string[]).some((p) => p.startsWith('/api'))).toBe(false)
    const text = accessSteps(INPUTS).join('\n')
    expect(text).toContain('pages.example.com/mcp')
    expect(text).toContain('--access-aud')
    expect(accessSteps({ ...INPUTS, accessAud: 'a'.repeat(64) }).join('\n')).not.toContain('--access-aud <AUD>')
  })
  test('R2 の一覧を読む', () => {
    expect(parseR2Names('name:           a-files\ncreation_date:  x\n\nname:  b\ncreation_date: y\n')).toEqual([
      'a-files',
      'b',
    ])
  })
})

// ---------------------------------------------------------------------------------------------
// 本当に置く流れ（Cloudflare のまね）。止まっても、流し直せる。秘密は出ない。
// ---------------------------------------------------------------------------------------------

async function run(cloud: FakeCloud, state: State, inp: Inputs = INPUTS) {
  const saves: string[] = []
  await runSetup(inp, cloud.deps(), state, (s) => {
    const t = JSON.stringify(s)
    saves.push(t)
    cloud.files.set(`.setup/${inp.name}.json`, t)
  })
  return saves
}

const fresh = (): State => ({ inputs: INPUTS, ids: {}, done: {} })

describe('置く流れ（まね）', () => {
  test('1回で全部: 置き場を1つずつ作り、計算 → 中身 → 本体の順に置き、秘密を3つ入れる', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    expect(cloud.creates.sort()).toEqual(['d1:pages-db', 'kv:pages-oauth', 'kv:pages-sessions', 'r2:pages-files'])
    expect(cloud.deployed).toEqual(['calc', 'content', 'api'])
    expect([...cloud.secrets.keys()].sort()).toEqual([...SECRET_NAMES].sort())
    // 3つは別の値で、どれも 64 字の 16 進。
    expect(new Set(cloud.secrets.values()).size).toBe(3)
    for (const v of cloud.secrets.values()) expect(v).toMatch(/^[0-9a-f]{64}$/)
    // 作った設定に、作った ID が入る。
    const api = parseJsonc(cloud.files.get(DEPLOY.api) as string)
    expect((api.d1_databases as Cfg[])[0].database_id).toBe(cloud.d1[0].uuid)
    expect(leftoverPlaceholders(api)).toEqual([])
    cloud.expectNoLeak()
    expect(cloud.log.join('\n')).toContain('入れた: LINK_TOKEN_KEY')
  })

  test('ログインしていなければ、何も作らずに止まる', async () => {
    const cloud = new FakeCloud()
    cloud.loggedIn = false
    await expect(run(cloud, fresh())).rejects.toThrow('ログインしていない')
    expect(cloud.creates).toEqual([])
  })

  // どこで止まっても、もう一度流せば、作り直さず、二重に作らず、続きから終わる。
  const stops: [string, (args: string[]) => boolean][] = [
    ['KV を作るところ', (a) => a[0] === 'kv' && a[2] === 'create' && a[3] === 'pages-oauth'],
    ['移行', (a) => a[1] === 'migrations'],
    ['計算の Worker', (a) => a.includes('packages/calc/scripts/deploy.ts')],
    ['本体を置くところ', (a) => a[0] === 'deploy' && a[2] === DEPLOY.api],
    ['2つめの秘密', (a) => a[1] === 'put' && a[2] === 'ROOM_TICKET_SECRET'],
  ]
  for (const [where, fail] of stops)
    test(`止まっても続きから: ${where}`, async () => {
      const cloud = new FakeCloud()
      const state = fresh()
      cloud.failAt = fail
      await expect(run(cloud, state)).rejects.toThrow(SetupError)
      const secretsBefore = new Map(cloud.secrets)
      const deployedBefore = [...cloud.deployed]
      cloud.failAt = null
      // 状態のファイルから読み直す（別の回のまね）。
      const reread = JSON.parse(cloud.files.get('.setup/pages.json') as string) as State
      await run(cloud, reread)
      expect(cloud.creates.sort()).toEqual(['d1:pages-db', 'kv:pages-oauth', 'kv:pages-sessions', 'r2:pages-files'])
      expect([...cloud.secrets.keys()].sort()).toEqual([...SECRET_NAMES].sort())
      // 入っていた秘密は、作り直さない。
      for (const [k, v] of secretsBefore) expect(cloud.secrets.get(k)).toBe(v)
      expect(cloud.secretValues.length).toBe(3)
      // 置き済みの Worker は、同じ版・同じ設定なら、置き直さない。
      expect([...cloud.deployed].sort()).toEqual(['api', 'calc', 'content'])
      expect(cloud.deployed.slice(0, deployedBefore.length)).toEqual(deployedBefore)
      cloud.expectNoLeak()
    })

  test('全部済んだ後に流し直しても、何も作らず、置き直さず、秘密も替えない', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    await run(cloud, state)
    const secrets = new Map(cloud.secrets)
    await run(cloud, state)
    expect(cloud.creates.length).toBe(4)
    expect(cloud.deployed).toEqual(['calc', 'content', 'api'])
    expect(cloud.secrets).toEqual(secrets)
    expect(cloud.migrations).toBe(2) // 移行は毎回流す（流した分は wrangler が飛ばす）
  })

  test('AUD を足して流し直すと、本体だけを置き直す（計算・中身は同じ設定なので置かない）', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    await run(cloud, state)
    const withAud = { ...INPUTS, accessAud: 'a'.repeat(64) }
    await run(cloud, state, withAud)
    expect(cloud.deployed).toEqual(['calc', 'content', 'api', 'api'])
    const api = parseJsonc(cloud.files.get(DEPLOY.api) as string)
    expect((api.vars as Cfg).ACCESS_AUD).toBe('a'.repeat(64))
  })

  test('言語を替えて流し直しても（--lang=ja の後に --lang=en）、設定のファイルは書き直すが、置き直さない', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    setLang('ja')
    await run(cloud, state)
    const jaText = cloud.files.get(DEPLOY.api)
    cloud.deployed = []
    cloud.execs = []
    const deploys = cloud.calls.length
    setLang('en')
    await run(cloud, state)
    expect(cloud.deployed).toEqual([])
    expect(cloud.calls.slice(deploys).some((c) => c.startsWith('deploy '))).toBe(false)
    expect(cloud.execs).toEqual([])
    expect(cloud.files.get(DEPLOY.api)).not.toBe(jaText)
    expect(cloud.files.get(DEPLOY.api)).toContain('Deployment config written by bun run setup')
    expect(cloud.log.join('\n')).toContain(`wrote: ${DEPLOY.api}`)
  })

  test('済んだ印があっても、Cloudflare から消された Worker は置き直す', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    await run(cloud, state)
    cloud.workers.delete('pages-content')
    await run(cloud, state)
    expect(cloud.deployed).toEqual(['calc', 'content', 'api', 'content'])
  })

  test('手元に直しがある（版が決まらない）ときは、毎回置く', async () => {
    const cloud = new FakeCloud()
    cloud.version = null
    const state = fresh()
    await run(cloud, state)
    await run(cloud, state)
    expect(cloud.deployed).toEqual(['calc', 'content', 'api', 'calc', 'content', 'api'])
  })

  test('秘密を入れるのに失敗しても、エラーの文に値が出ない', async () => {
    const cloud = new FakeCloud()
    cloud.failAt = (a) => a[1] === 'put'
    const err = await run(cloud, fresh()).catch((e) => e)
    expect(err).toBeInstanceOf(SetupError)
    // まねは、標準入力の値をエラーに混ぜて返す。それが伏せられている。
    expect(String(err.message)).toContain('[伏せた]')
    expect(cloud.secrets.size).toBe(0)
  })
})

// ---------------------------------------------------------------------------------------------
// 命令として（--dry-run は Cloudflare に触らず、何も書かない）
// ---------------------------------------------------------------------------------------------

const DRY_TEXT: Record<Lang, { limits: string; cron: string; done: string; foreign: string }> = {
  ja: { limits: '頻度の制限', cron: '定期実行', done: 'Cloudflare には何も作っていない', foreign: '別の配置' },
  en: {
    limits: 'Rate limits',
    cron: 'Cron triggers',
    done: 'nothing was created in Cloudflare',
    foreign: 'another deployment',
  },
}

describe.each(['ja', 'en'] as const)('bun run setup --dry-run --lang=%s', (lang) => {
  const T = DRY_TEXT[lang]
  const args = [
    `--lang=${lang}`,
    '--dry-run',
    '--name',
    'drytest',
    '--public-origin',
    'https://drytest.sub.workers.dev',
    '--access-team-domain',
    'myteam.cloudflareaccess.com',
    '--owner-email',
    'owner@example.com',
    '--content-origin',
    'https://drytest-content.sub.workers.dev',
  ]
  test('作るもの・入れる秘密の名前を出し、ファイルを書かず、wrangler を呼ばない', () => {
    // 使えない Cloudflare のトークンで動かす（--dry-run が Cloudflare に聞けば、失敗が出る）。
    const p = Bun.spawnSync(['bun', 'scripts/setup.ts', ...args], {
      cwd: ROOT,
      env: { ...process.env, CLOUDFLARE_API_TOKEN: 'invalid', CLOUDFLARE_ACCOUNT_ID: 'invalid' },
    })
    const out = p.stdout.toString()
    // 手元に別の配置（setup を別の名前で流した）の設定ファイルがあれば、引き継がないよう止まる（TO-3b）。計画は出る。
    const local = fsDeps.readFile(DEPLOY.api)
    const foreignName = local === null ? null : (parseJsonc(local).name as string)
    const foreign = foreignName !== null && foreignName !== 'drytest' && !foreignName.startsWith('REPLACE_WITH_')
    expect(p.exitCode).toBe(foreign ? 1 : 0)
    if (foreign) expect(out).toContain(T.foreign)
    for (const s of [
      'D1: drytest-db',
      'R2: drytest-files',
      'KV: drytest-sessions',
      'KV: drytest-oauth',
      'Durable Objects: ArtifactRoom',
      T.limits,
      T.cron,
      ...SECRET_NAMES,
    ])
      expect(out).toContain(s)
    expect(out).toContain(T.done)
    // プロジェクトの切り替え（R2）。新しく置く配置は on（手元に前の版の設定ファイルがあれば off と出る）。
    expect(out).toMatch(
      lang === 'ja' ? /プロジェクト（PROJECTS_MODE）: (on|off)/ : /Projects \(PROJECTS_MODE\): (on|off)/,
    )
    if (local === null) expect(out).toMatch(/PROJECTS_MODE[)）]: on/)
    // 手引きへの案内は、その言語の手引き。
    expect(out).toContain(lang === 'ja' ? 'docs/self-host.md' : 'docs/en/self-host.md')
    if (lang === 'ja') expect(out).not.toContain('docs/en/')
    expect(existsSync(join(ROOT, '.setup/drytest.json'))).toBe(false)
    expect(out).not.toMatch(/[0-9a-f]{64}/) // 秘密は作りもしない
    expect(p.stderr.toString()).not.toMatch(/wrangler/i)
  })
  test('値がおかしければ、直すことを出して 1 で終わる', () => {
    const p = Bun.spawnSync(
      ['bun', 'scripts/setup.ts', ...args.map((a) => (a === 'owner@example.com' ? 'owner' : a))],
      {
        cwd: ROOT,
      },
    )
    expect(p.exitCode).toBe(1)
    expect(p.stdout.toString()).toContain('--owner-email')
  })
})

// ---------------------------------------------------------------------------------------------
// 手で足した・変えた設定を引き継ぐ（TO-3b）。書き込み止め・メール・上限が、流し直しで消えない。
// ---------------------------------------------------------------------------------------------

/** 作った本体の設定ファイルを、手で直すまね（コメントの頭は残さず、JSON で書く。JSONC として読める）。 */
function editDeploy(cloud: FakeCloud, which: keyof typeof DEPLOY, edit: (cfg: Cfg) => void) {
  const cfg = parseJsonc(cloud.files.get(DEPLOY[which]) as string)
  edit(cfg)
  cloud.files.set(DEPLOY[which], `// 手で直した\n${JSON.stringify(cfg, null, 2)}\n`)
}
const apiOf = (cloud: FakeCloud) => parseJsonc(cloud.files.get(DEPLOY.api) as string)
const varsOf = (cloud: FakeCloud) => apiOf(cloud).vars as Cfg
/** 手引き（docs/self-host.md）の、書き込み止め・メール・上限の足し方。 */
const MAIL_FROM = 'pages-mail@mail.example.com'
const handEdits = (cfg: Cfg) => {
  const vars = cfg.vars as Cfg
  vars.WRITE_FREEZE = '1'
  vars.MAIL_PROVIDER = 'cloudflare'
  vars.MAIL_FROM = MAIL_FROM
  vars.LIMIT_ARTIFACTS = '500'
  vars.LIMIT_PUBLIC_LINKS = 3
  cfg.send_email = [{ name: 'MAIL' }]
}

describe('手で足した設定を引き継ぐ（TO-3b）', () => {
  test('書き込み止め・メール・LIMIT_* は、setup を流し直しても残り、本体を置き直す。知らせは所の名前だけ', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    await run(cloud, state)
    editDeploy(cloud, 'api', handEdits)
    cloud.deployed = []
    cloud.log = []
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    const vars = varsOf(cloud)
    expect(vars.WRITE_FREEZE).toBe('1')
    expect(vars.MAIL_PROVIDER).toBe('cloudflare')
    expect(vars.MAIL_FROM).toBe(MAIL_FROM)
    expect(vars.LIMIT_ARTIFACTS).toBe('500')
    expect(vars.LIMIT_PUBLIC_LINKS).toBe(3)
    expect(apiOf(cloud).send_email).toEqual([{ name: 'MAIL' }])
    // setup が入れる値は、入れた値のまま。
    expect(vars.PUBLIC_ORIGIN).toBe(INPUTS.publicOrigin)
    // 設定が変わったので、本体は置き直す（計算・中身は同じなので置かない）。
    expect(cloud.deployed).toEqual(['api'])
    const log = cloud.log.join('\n')
    for (const p of [
      'vars.WRITE_FREEZE',
      'vars.MAIL_PROVIDER',
      'vars.MAIL_FROM',
      'vars.LIMIT_ARTIFACTS',
      'vars.LIMIT_PUBLIC_LINKS',
      'send_email',
    ])
      expect(log).toContain(p)
    expect(log).toContain('書き込み止め（WRITE_FREEZE）は入ったまま')
    // 値はログにも、状態のファイルにも出ない（状態には指紋だけ）。
    expect(log).not.toContain(MAIL_FROM)
    expect(cloud.files.get('.setup/pages.json')).not.toContain(MAIL_FROM)
    // 3回目も同じ（引き継いだ値を、次も引き継ぐ）。何も置き直さない。
    cloud.deployed = []
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    expect(varsOf(cloud).WRITE_FREEZE).toBe('1')
    expect(apiOf(cloud).send_email).toEqual([{ name: 'MAIL' }])
    expect(cloud.deployed).toEqual([])
    cloud.expectNoLeak()
  })

  test('vars に秘密めいた値を書いていても、ログと状態のファイルに値は出ない', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    const value = 'tok_0123456789abcdefSECRETVALUE'
    editDeploy(cloud, 'api', (cfg) => {
      ;(cfg.vars as Cfg).SOME_TOKEN = value
    })
    cloud.log = []
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    expect(varsOf(cloud).SOME_TOKEN).toBe(value)
    expect(cloud.log.join('\n')).toContain('vars.SOME_TOKEN')
    expect(cloud.log.join('\n')).not.toContain(value)
    expect(cloud.files.get('.setup/pages.json')).not.toContain(value)
  })

  test('新しいひな形の変更は入り、手で変えた所は残る。消した値も消したまま', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    editDeploy(cloud, 'api', (cfg) => {
      handEdits(cfg)
      cfg.observability = { enabled: false }
      delete (cfg.vars as Cfg).MAIL_PROVIDER
    })
    // 新しい版のひな形: 日付が上がり、vars と上の段に値が足された。
    const ex = parseJsonc(fsDeps.readFile(EXAMPLE.api) as string)
    ex.compatibility_date = '2027-01-01'
    ;(ex.vars as Cfg).NEW_KNOB = 'x'
    ex.placement = { mode: 'smart' }
    cloud.files.set(EXAMPLE.api, JSON.stringify(ex))
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    const api = apiOf(cloud)
    expect(api.compatibility_date).toBe('2027-01-01')
    expect((api.vars as Cfg).NEW_KNOB).toBe('x')
    expect(api.placement).toEqual({ mode: 'smart' })
    expect(api.observability).toEqual({ enabled: false })
    expect((api.vars as Cfg).WRITE_FREEZE).toBe('1')
    expect((api.vars as Cfg).MAIL_PROVIDER).toBeUndefined()
  })

  test('手で変えた所と、新しいひな形が同じ所を変えていれば、止めて所の名前を出す（ファイルは書き換えない）', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    editDeploy(cloud, 'api', (cfg) => {
      handEdits(cfg)
      cfg.compatibility_date = '2026-12-01'
    })
    const before = cloud.files.get(DEPLOY.api)
    const ex = parseJsonc(fsDeps.readFile(EXAMPLE.api) as string)
    ex.compatibility_date = '2027-01-01'
    cloud.files.set(EXAMPLE.api, JSON.stringify(ex))
    cloud.deployed = []
    await expect(run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)).rejects.toThrow(
      /compatibility_date.*引き継げない/,
    )
    expect(cloud.files.get(DEPLOY.api)).toBe(before)
    expect(cloud.deployed).toEqual([])
  })

  test('setup が決める所（オリジン・置き場・頻度の制限）を手で変えても、入れた値で書き直して知らせる', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    editDeploy(cloud, 'api', (cfg) => {
      ;(cfg.vars as Cfg).PUBLIC_ORIGIN = 'https://other.example.com'
      ;(cfg.ratelimits as Cfg[])[0].simple = { limit: 1, period: 60 }
    })
    cloud.log = []
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    expect(varsOf(cloud).PUBLIC_ORIGIN).toBe(INPUTS.publicOrigin)
    expect((apiOf(cloud).ratelimits as Cfg[])[0].simple).toEqual({ limit: 10, period: 60 })
    expect(cloud.log.join('\n')).toMatch(/入れた値で書き直す.*vars\.PUBLIC_ORIGIN、ratelimits/)
  })

  test('中身・計算の設定でも、手で足した値を引き継ぐ。計算に束ねを足したら、配置の決まりで止まる', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    editDeploy(cloud, 'content', (cfg) => {
      cfg.limits = { cpu_ms: 50 }
    })
    editDeploy(cloud, 'calc', (cfg) => {
      cfg.kv_namespaces = [{ binding: 'X', id: 'y' }]
    })
    await expect(run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)).rejects.toThrow(
      SetupError,
    )
    editDeploy(cloud, 'calc', (cfg) => {
      delete cfg.kv_namespaces
    })
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    expect(parseJsonc(cloud.files.get(DEPLOY.content) as string).limits).toEqual({ cpu_ms: 50 })
  })

  const broken: [string, string, RegExp][] = [
    ['JSONC として読めない', '{ "vars": { "WRITE_FREEZE": "1" ', /読めない/],
    ['上の段が並び', '[1, 2]', /オブジェクトでない/],
    ['vars が文字', '{ "name": "pages", "vars": "x" }', /vars がオブジェクトでない/],
    ['別の配置の設定', '{ "name": "other", "vars": { "WRITE_FREEZE": "1" } }', /別の配置（Worker other）/],
  ]
  for (const [what, text, re] of broken)
    test(`引き継げない形なら、止めて理由を出す（書き換えない）: ${what}`, async () => {
      const cloud = new FakeCloud()
      await run(cloud, fresh())
      cloud.files.set(DEPLOY.api, text)
      await expect(run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)).rejects.toThrow(re)
      expect(cloud.files.get(DEPLOY.api)).toBe(text)
    })

  test('組織の上限 LIMIT_*（TC-4）: 数で書いた値も文字の値も、流し直しで残る。形の違う値は残したまま名前だけを知らせる', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    const cfg = parseJsonc(cloud.files.get(DEPLOY.api) as string)
    Object.assign(cfg.vars as Cfg, {
      LIMIT_ARTIFACTS: 100,
      LIMIT_KINDS_OFF: 'page',
      LIMIT_MEMBERS: -1,
      LIMIT_PUBLIC_LINK_KINDS_OFF: ['page'],
    })
    cloud.files.set(DEPLOY.api, toFileText(cfg, EXAMPLE.api))
    cloud.log.length = 0
    await run(cloud, JSON.parse(cloud.files.get('.setup/pages.json') as string) as State)
    const vars = parseJsonc(cloud.files.get(DEPLOY.api) as string).vars as Cfg
    expect(vars.LIMIT_ARTIFACTS).toBe(100)
    expect(vars.LIMIT_KINDS_OFF).toBe('page')
    expect(vars.LIMIT_MEMBERS).toBe(-1)
    expect(vars.LIMIT_PUBLIC_LINK_KINDS_OFF).toEqual(['page'])
    const said = cloud.log.join('\n')
    expect(said).toMatch(/LIMIT_MEMBERS は文字か 0 以上の整数でない/)
    expect(said).toMatch(/LIMIT_PUBLIC_LINK_KINDS_OFF は文字か 0 以上の整数でない/)
    expect(said).not.toMatch(/LIMIT_ARTIFACTS は文字か/)
    // 値は出さない。
    expect(said).not.toContain('-1')
    expect(limitProblemsOf({ vars: { LIMIT_A: '5', LIMIT_B: 0, LIMIT_C: 1.5, OTHER: [] } })).toEqual(['LIMIT_C'])
    expect(limitProblemsOf(null)).toEqual([])
  })

  test('前に作った控えが無い（TO-3b より前の setup・手で写した設定）: vars とひな形に無い所は引き継ぎ、ひな形の所が違えば止める', () => {
    const ex = readExamples(fsDeps)
    const ids = { d1Id: 'd', kvSessionsId: 's', kvOauthId: 'o' }
    const plain = makePlan(INPUTS, ids, ex)
    const hand = structuredClone(plain.configs.api)
    handEdits(hand)
    const text = toFileText(hand, EXAMPLE.api)
    const current = { texts: { api: text, content: null, calc: null } }
    const plan = makePlan(INPUTS, ids, ex, current)
    expect(plan.problems).toEqual([])
    expect((plan.configs.api.vars as Cfg).WRITE_FREEZE).toBe('1')
    expect(plan.configs.api.send_email).toEqual([{ name: 'MAIL' }])
    // ひな形に無い所は引き継ぐ。ひな形にもあって違う vars は、今のファイルの値を残して「見分けられない」と出す。
    expect(plan.carry.api?.carried.sort()).toEqual(
      ['send_email', 'vars.LIMIT_ARTIFACTS', 'vars.LIMIT_PUBLIC_LINKS', 'vars.MAIL_FROM'].sort(),
    )
    expect(plan.carry.api?.unsure.sort()).toEqual(['vars.MAIL_PROVIDER', 'vars.WRITE_FREEZE'])
    expect(formatCarry(plan).join('\n')).toContain('見分けられないので、今のファイルの値を残す')
    expect((plan.configs.api.vars as Cfg).MAIL_PROVIDER).toBe('cloudflare')
    // 手で写したひな形（名前が REPLACE_WITH_ のまま）も、同じ配置として読む。
    const copied = parseJsonc(fsDeps.readFile(EXAMPLE.api) as string)
    ;(copied.vars as Cfg).WRITE_FREEZE = '1'
    const fromCopy = makePlan(INPUTS, ids, ex, { texts: { api: JSON.stringify(copied), content: null, calc: null } })
    expect((fromCopy.configs.api.vars as Cfg).WRITE_FREEZE).toBe('1')
    expect(fromCopy.problems.join('\n')).not.toContain('別の配置')
    // ひな形にある所が違う: 手で変えたのか、ひな形が変わったのか見分けられないので止める。
    hand.observability = { enabled: false }
    const unsure = makePlan(INPUTS, ids, ex, {
      texts: { api: toFileText(hand, EXAMPLE.api), content: null, calc: null },
    })
    expect(unsure.problems.join('\n')).toMatch(/observability.*見分けられない/)
  })

  test('控えが無くても、新しい版のひな形で足した vars・上の段のキーは消さない（レビュー1の1）', () => {
    const ex = readExamples(fsDeps)
    const ids = { d1Id: 'd', kvSessionsId: 's', kvOauthId: 'o' }
    const old = structuredClone(makePlan(INPUTS, ids, ex).configs.api)
    ;(old.vars as Cfg).WRITE_FREEZE = '1'
    const newer = structuredClone(ex)
    ;(newer.api.vars as Cfg).NEW_VAR = 'x'
    newer.api.placement = { mode: 'smart' }
    const plan = makePlan(INPUTS, ids, newer, { texts: { api: JSON.stringify(old), content: null, calc: null } })
    expect(plan.problems).toEqual([])
    const vars = plan.configs.api.vars as Cfg
    expect(vars.NEW_VAR).toBe('x')
    expect(plan.configs.api.placement).toEqual({ mode: 'smart' })
    expect(vars.WRITE_FREEZE).toBe('1')
    expect([...(plan.carry.api?.carried ?? []), ...(plan.carry.api?.unsure ?? [])]).not.toContain('vars.NEW_VAR')
  })

  test('控えの後に、控えを書かないコード（TO-3b より前の版）で上げ下げが済んでいれば、控えは古いとして使わない（レビュー1の2）', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    const st = JSON.parse(cloud.files.get('.setup/pages.json') as string) as State
    expect(renderedIsStale(st)).toBe(false)
    expect(readCurrent(cloud.deps(), st).base).toBe(st.rendered)
    // 前の版のコードが戻す（記録は済んだ、控えはそのまま）。
    const rolled: State = {
      ...st,
      upgrades: [{ from: '1.1.0', to: '1.0.0', kind: 'rollback', at: 'x', bookmark: null, finished: true }],
    }
    expect(renderedIsStale(rolled)).toBe(true)
    expect(readCurrent(cloud.deps(), rolled).base).toBeUndefined()
    // 同じコードの止まった回（済んでいない記録）は、古いとしない。
    const stopped: State = {
      ...st,
      upgrades: [{ ...(rolled.upgrades as NonNullable<State['upgrades']>)[0], finished: false }],
    }
    expect(renderedIsStale(stopped)).toBe(false)
    // 古い控えで流すと、控えは新しく書き直され、次からは使う。
    await run(cloud, rolled)
    const after = JSON.parse(cloud.files.get('.setup/pages.json') as string) as State
    expect(after.renderedAt).toEqual({ upgrades: 1 })
    expect(renderedIsStale(after)).toBe(false)
  })

  test('--dry-run の計画は、引き継ぐ所を名前だけで出す', () => {
    const ex = readExamples(fsDeps)
    const ids = { d1Id: 'd', kvSessionsId: 's', kvOauthId: 'o' }
    const plain = makePlan(INPUTS, ids, ex)
    const hand = structuredClone(plain.configs.api)
    handEdits(hand)
    const plan = makePlan(INPUTS, ids, ex, {
      texts: { api: toFileText(hand, EXAMPLE.api), content: null, calc: null },
      base: plain.base,
    })
    const out = formatPlan(plan, INPUTS).join('\n')
    expect(out).toContain('引き継ぐ（手で足した・変えた）: packages/api/wrangler.deploy.jsonc の')
    expect(out).toContain('vars.WRITE_FREEZE')
    expect(out).toContain('書き込み止め（WRITE_FREEZE）は入ったまま')
    expect(out).not.toContain(MAIL_FROM)
    expect(formatCarry(makePlan(INPUTS, ids, ex))).toEqual([])
  })

  test('3つを比べる決まり（純粋な関数）', () => {
    const base = { a: 1, vars: { X: '0', Y: 'y' } }
    const fps = fingerprintsOf(base)
    // ひな形だけ変わった → ひな形。利用者だけ変わった → 利用者。両方 → ぶつかり。
    expect(carryOver({ a: 2, vars: { X: '0', Y: 'y' } }, base, fps, []).cfg).toEqual({ a: 2, vars: { X: '0', Y: 'y' } })
    expect(carryOver(base, { a: 1, vars: { X: '1', Y: 'y' } }, fps, []).carried).toEqual(['vars.X'])
    expect(carryOver({ a: 2, vars: {} }, { a: 3, vars: {} }, fps, []).conflicts).toEqual(['a'])
    // 両方が同じ値に変えた → ぶつからない。
    expect(carryOver({ a: 3, vars: {} }, { a: 3, vars: {} }, fps, []).conflicts).toEqual([])
    // キーの並びが違うだけなら、同じ。
    expect(
      carryOver({ o: { p: 1, q: 2 } }, { o: { q: 2, p: 1 } }, fingerprintsOf({ o: { p: 1, q: 2 } }), []).carried,
    ).toEqual([])
    // setup が決める所は、いつも作ったもの。
    expect(carryOver({ name: 'a' }, { name: 'b' }, fingerprintsOf({ name: 'a' }), ['name'])).toMatchObject({
      cfg: { name: 'a' },
      overwritten: ['name'],
    })
    expect(MANAGED.api).toContain('vars.PUBLIC_ORIGIN')
    expect(MANAGED.api).not.toContain('vars.WRITE_FREEZE')
    expect(readCurrent({ readFile: () => null }, null)).toEqual({
      texts: { api: null, content: null, calc: null },
      base: undefined,
    })
  })
})

// ---------------------------------------------------------------------------------------------
// 英語の出力（SPEC i18n 4.6）。上のテストは日本語で見る。ここは同じ流れを英語で見る。
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// プロジェクトの切り替え（R2）。新しく置く配置は on。前の版で置いた配置は、上げても足さない（off のまま）。
// ---------------------------------------------------------------------------------------------

describe('プロジェクトの切り替え PROJECTS_MODE（R2）', () => {
  const ids = { d1Id: 'd', kvSessionsId: 's', kvOauthId: 'o' }
  /** 前の版（0.3.0 より前）のひな形で作った本体の設定（PROJECTS_MODE の行が無い）。 */
  const legacyApi = (ex: ReturnType<typeof readExamples>) => {
    const old = structuredClone(ex)
    delete (old.api.vars as Cfg).PROJECTS_MODE
    return makePlan(INPUTS, ids, old)
  }

  test('ひな形は on。コードの既定は off のまま（クラウド版・手元・上げただけの配置は off）', async () => {
    expect((read(EXAMPLE.api).vars as Cfg).PROJECTS_MODE).toBe('on')
    // 本体の型（Workers の型）を scripts の tsconfig に入れないよう、道は文字で渡して読む。
    const lib = '../packages/api/src/lib/projects'
    const { projectsMode } = (await import(lib)) as { projectsMode: (env: object) => string }
    expect(projectsMode({})).toBe('off')
    expect((read('packages/api/wrangler.jsonc').vars as Cfg).PROJECTS_MODE).toBeUndefined()
  })

  test('新しく置く配置は on。計画にも出る', async () => {
    const ex = readExamples(fsDeps)
    const plan = makePlan(INPUTS, ids, ex, { texts: { api: null, content: null, calc: null } })
    expect((plan.configs.api.vars as Cfg).PROJECTS_MODE).toBe('on')
    expect(plan.projectsKeptOff).toBe(false)
    expect(formatPlan(plan, INPUTS).join('\n')).toContain('プロジェクト（PROJECTS_MODE）: on')
    expect(formatCarry(plan)).toEqual([])
    // 本当に置く流れでも、書いた設定のファイルは on。
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    expect(varsOf(cloud).PROJECTS_MODE).toBe('on')
  })

  test('前の版で置いた配置（控えあり・控えなし・設定のファイルなし）は、上げても足さず off のまま。知らせを出す', () => {
    const ex = readExamples(fsDeps)
    const prev = legacyApi(ex)
    const text = toFileText(prev.configs.api, EXAMPLE.api)
    for (const current of [
      { texts: { api: text, content: null, calc: null }, base: prev.base },
      { texts: { api: text, content: null, calc: null } },
      { texts: { api: null, content: null, calc: null }, base: prev.base },
    ]) {
      const plan = makePlan(INPUTS, ids, ex, current)
      expect(plan.problems).toEqual([])
      expect((plan.configs.api.vars as Cfg).PROJECTS_MODE).toBeUndefined()
      expect(plan.projectsKeptOff).toBe(true)
      expect(formatPlan(plan, INPUTS).join('\n')).toContain('プロジェクト（PROJECTS_MODE）: off')
      expect(formatCarry(plan).join('\n')).toContain('前の版で置いた配置なので')
    }
    // 次に流したとき（この版の控えがある）も、off のまま。知らせは引き継ぎの名前だけ。
    const first = makePlan(INPUTS, ids, ex, { texts: { api: text, content: null, calc: null }, base: prev.base })
    const again = makePlan(INPUTS, ids, ex, {
      texts: { api: toFileText(first.configs.api, EXAMPLE.api), content: null, calc: null },
      base: first.base,
    })
    expect((again.configs.api.vars as Cfg).PROJECTS_MODE).toBeUndefined()
    expect(again.projectsKeptOff).toBe(false)
    expect(again.problems).toEqual([])
  })

  test('前の版の配置で、自分で on を足すと on。この版の配置で off にした・行を消したのも引き継ぐ', () => {
    const ex = readExamples(fsDeps)
    const prev = legacyApi(ex)
    const turnedOn = structuredClone(prev.configs.api)
    ;(turnedOn.vars as Cfg).PROJECTS_MODE = 'on'
    const on = makePlan(INPUTS, ids, ex, {
      texts: { api: toFileText(turnedOn, EXAMPLE.api), content: null, calc: null },
      base: prev.base,
    })
    expect((on.configs.api.vars as Cfg).PROJECTS_MODE).toBe('on')
    expect(on.projectsKeptOff).toBe(false)
    expect(on.problems).toEqual([])
    // この版で置いた配置（控えに on）で、手で off にした・行を消した。
    const now = makePlan(INPUTS, ids, ex)
    for (const value of ['off', undefined]) {
      const hand = structuredClone(now.configs.api)
      if (value === undefined) delete (hand.vars as Cfg).PROJECTS_MODE
      else (hand.vars as Cfg).PROJECTS_MODE = value
      const plan = makePlan(INPUTS, ids, ex, {
        texts: { api: toFileText(hand, EXAMPLE.api), content: null, calc: null },
        base: now.base,
      })
      expect(plan.problems).toEqual([])
      expect((plan.configs.api.vars as Cfg).PROJECTS_MODE).toBe(value)
      expect(plan.carry.api?.carried).toContain('vars.PROJECTS_MODE')
      expect(plan.projectsKeptOff).toBe(false)
      expect(formatPlan(plan, INPUTS).join('\n')).toContain('プロジェクト（PROJECTS_MODE）: off')
    }
  })

  test('前の版の配置で、手で off・on を書いた: 止まらず、その値を引き継ぐ（控えあり・控えなし。レビュー R2 の1）', () => {
    const ex = readExamples(fsDeps)
    const prev = legacyApi(ex)
    for (const value of ['off', 'on'])
      for (const base of [prev.base, undefined]) {
        const hand = structuredClone(prev.configs.api)
        ;(hand.vars as Cfg).PROJECTS_MODE = value
        const plan = makePlan(INPUTS, ids, ex, {
          texts: { api: toFileText(hand, EXAMPLE.api), content: null, calc: null },
          base,
        })
        expect(plan.problems).toEqual([])
        expect((plan.configs.api.vars as Cfg).PROJECTS_MODE).toBe(value)
        // ひな形と同じ on は、引き継ぎの知らせに出さない。
        if (value === 'off') expect(plan.carry.api?.carried).toContain('vars.PROJECTS_MODE')
        else expect(plan.carry.api?.carried ?? []).not.toContain('vars.PROJECTS_MODE')
        expect(plan.carry.api?.conflicts).toEqual([])
        expect(plan.projectsKeptOff).toBe(false)
        expect(formatPlan(plan, INPUTS).join('\n')).toContain(`プロジェクト（PROJECTS_MODE）: ${value}`)
        // 次に流したとき（この版の控えがある）も、その値のまま止まらない。
        const again = makePlan(INPUTS, ids, ex, {
          texts: { api: toFileText(plan.configs.api, EXAMPLE.api), content: null, calc: null },
          base: plan.base,
        })
        expect(again.problems).toEqual([])
        expect((again.configs.api.vars as Cfg).PROJECTS_MODE).toBe(value)
      }
  })

  test('.setup/ と設定のファイルを失くして（別の機械で）流すと、前からある D1 を使うので off のまま。知らせを出す（レビュー R2 の2）', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    expect(varsOf(cloud).PROJECTS_MODE).toBe('on')
    // 前の版で置いた配置のまね: 動いている配置はあるが、.setup/ と wrangler.deploy.jsonc は手元に無い。
    for (const f of [...cloud.files.keys()])
      if (f.startsWith('.setup/') || (Object.values(DEPLOY) as string[]).includes(f)) cloud.files.delete(f)
    const logs: string[] = []
    const deps = cloud.deps()
    await runSetup(INPUTS, { ...deps, log: (l) => logs.push(l) }, fresh(), () => {})
    expect(varsOf(cloud).PROJECTS_MODE).toBeUndefined()
    expect(logs.join('\n')).toContain('D1 は前からあるのに')
    // この setup が D1 を作った配置は、途中で止まって流し直しても on のまま（状態のファイルが作ったことを覚える）。
    const other = new FakeCloud()
    const st = fresh()
    await run(other, st)
    expect(st.createdD1).toBe(true)
    other.files.delete(DEPLOY.api)
    st.rendered = undefined
    await run(other, st)
    expect(varsOf(other).PROJECTS_MODE).toBe('on')
  })

  test('English: the plan line and the note for an earlier deployment', () => {
    setLang('en')
    const ex = readExamples(fsDeps)
    expect(formatPlan(makePlan(INPUTS, ids, ex), INPUTS).join('\n')).toContain('Projects (PROJECTS_MODE): on')
    const prev = legacyApi(ex)
    const plan = makePlan(INPUTS, ids, ex, {
      texts: { api: toFileText(prev.configs.api, EXAMPLE.api), content: null, calc: null },
      base: prev.base,
    })
    const out = formatPlan(plan, INPUTS).join('\n')
    expect(out).toContain('Projects (PROJECTS_MODE): off')
    expect(out).toContain('set up by an earlier version')
    expect(out).toContain('docs/en/upgrade.md')
  })

  test('keepsProjectsOff と projectsModeOf（純粋な関数）', () => {
    expect(keepsProjectsOff(null, undefined)).toBe(false)
    expect(keepsProjectsOff({ vars: {} }, undefined)).toBe(true)
    expect(keepsProjectsOff({ vars: { PROJECTS_MODE: 'off' } }, undefined)).toBe(false)
    expect(keepsProjectsOff(null, {})).toBe(true)
    expect(keepsProjectsOff({ vars: {} }, { [PROJECTS_PATH]: 'x' })).toBe(false)
    expect(projectsModeOf({ vars: { PROJECTS_MODE: ' ON ' } })).toBe('on')
    expect(projectsModeOf({ vars: { PROJECTS_MODE: 'yes' } })).toBe('off')
    expect(projectsModeOf({ vars: {} })).toBe('off')
    expect(projectsModeOf(null)).toBe('off')
  })
})

describe('English output', () => {
  beforeEach(() => setLang('en'))
  const ex = readExamples(fsDeps)

  test('the deploy flow logs in English and links to the English guide', async () => {
    const cloud = new FakeCloud()
    await run(cloud, fresh())
    const log = cloud.log.join('\n')
    expect(log).toContain('1. Check the login')
    expect(log).toContain('create: D1 pages-db')
    expect(log).toContain('set: LINK_TOKEN_KEY')
    expect(log).toContain('docs/en/self-host.md section 3')
    expect(log).not.toMatch(/[぀-ヿ一-鿿]/)
    // 計算の Worker を出す命令にも、同じ言語を渡す。
    expect(cloud.execs.some((c) => c.includes('packages/calc/scripts/deploy.ts') && c.includes('--lang=en'))).toBe(true)
    cloud.expectNoLeak()
  })

  test('errors are in English and secrets stay redacted', async () => {
    const cloud = new FakeCloud()
    cloud.loggedIn = false
    await expect(run(cloud, fresh())).rejects.toThrow('wrangler is not logged in')
    const put = new FakeCloud()
    put.failAt = (a) => a[1] === 'put'
    const err = await run(put, fresh()).catch((e) => e)
    expect(String(err.message)).toContain('[redacted]')
    expect(String(err.message)).toContain('could not set secret')
  })

  test('input problems, plan, carry notes and Access steps are in English', () => {
    expect(checkInputs({ ...INPUTS, ownerEmail: 'owner' })).toEqual(['--owner-email: not an e-mail address'])
    try {
      resolveInputs(['--name', 'pages'], null, null)
      throw new Error('not thrown')
    } catch (e) {
      expect(String(e)).toContain('Missing values:')
      expect(String(e)).toContain('--content-origin or --no-content')
    }
    const plan = makePlan({ ...INPUTS, contentOrigin: 'https://content.example.com' }, {}, ex)
    const text = formatPlan(plan, INPUTS).join('\n')
    expect(text).toContain('Deployment name: pages')
    expect(text).toContain('Rate limits')
    expect(text).toContain('(binding SESSIONS)')
    expect(text).toContain('No ACCESS_AUD yet')
    expect(text).not.toMatch(/[぀-ヿ一-鿿]/)
    const steps = accessSteps(INPUTS).join('\n')
    expect(steps).toContain('docs/en/self-host.md section 3')
    expect(steps).toContain('302 (to Access)')
    expect(steps).toContain('--access-aud <AUD>')
    expect(steps).not.toMatch(/[぀-ヿ一-鿿]/)
    expect(toFileText({ name: 'pages' }, EXAMPLE.api)).toContain('Deployment config written by bun run setup')
  })

  test('the carry notes name the places in English', async () => {
    const cloud = new FakeCloud()
    const state = fresh()
    await run(cloud, state)
    const cfg = parseJsonc(cloud.files.get(DEPLOY.api) as string)
    cfg.vars = { ...(cfg.vars as Cfg), WRITE_FREEZE: '1', PUBLIC_ORIGIN: 'https://elsewhere.example.com' }
    cloud.files.set(DEPLOY.api, JSON.stringify(cfg))
    await run(cloud, state)
    const log = cloud.log.join('\n')
    expect(log).toContain(`carry over (added or changed by hand): vars.WRITE_FREEZE in ${DEPLOY.api}`)
    expect(log).toContain(
      `rewritten from your inputs (setup manages these; change them with setup flags): vars.PUBLIC_ORIGIN`,
    )
    expect(log).toContain('The write freeze (WRITE_FREEZE) stays on')
  })
})

describe('bun run setup: choosing the language', () => {
  const dry = [
    '--dry-run',
    '--name',
    'langtest',
    '--public-origin',
    'https://langtest.sub.workers.dev',
    '--access-team-domain',
    'myteam.cloudflareaccess.com',
    '--owner-email',
    'owner@example.com',
    '--no-content',
  ]
  const spawn = (argv: string[], env: Record<string, string | undefined>) => {
    const base: Record<string, string | undefined> = { ...process.env, LC_ALL: undefined, LANG: undefined, ...env }
    const clean = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string>
    return Bun.spawnSync(['bun', 'scripts/setup.ts', ...argv], { cwd: ROOT, env: clean })
  }
  test.each([
    ['no --lang, LANG=ja_JP.UTF-8 → Japanese', [], { LANG: 'ja_JP.UTF-8' }, '配置の名前: langtest'],
    [
      'no --lang, LC_ALL=C over LANG=ja → English',
      [],
      { LC_ALL: 'C', LANG: 'ja_JP.UTF-8' },
      'Deployment name: langtest',
    ],
    ['no --lang, no locale → English', [], {}, 'Deployment name: langtest'],
    ['--lang=en over LANG=ja → English', ['--lang=en'], { LANG: 'ja_JP.UTF-8' }, 'Deployment name: langtest'],
    ['--lang ja over LC_ALL=en_US → Japanese', ['--lang', 'ja'], { LC_ALL: 'en_US.UTF-8' }, '配置の名前: langtest'],
  ] as const)('%s', (_, extra, env, expected) => {
    const p = spawn([...extra, ...dry], env)
    expect(p.stdout.toString()).toContain(expected)
  })
  test('an unknown --lang stops with 2', () => {
    const p = spawn(['--lang=fr', ...dry], {})
    expect(p.exitCode).toBe(2)
    expect(p.stderr.toString()).toContain('--lang must be ja or en')
  })
})
