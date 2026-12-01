// 配布用の束に、テスト用の道・見本データ・比べ用の道が入っていないことを確かめる（SPEC 8.4、T1-11）。
//
// 本物の束ね方で束を作って中を見る:
// - Worker: `wrangler deploy --dry-run --outdir`（アップロードしない。ログインも要らない）と esbuild の記録（metafile）。
// - 画面: Vite のビルドを使い捨てのフォルダに出す（packages/web/dist は書き換えない）。
// 回し方: `bun run test`（packages/api の test が、src/ のテストの後にこのファイルも名指しで回す）。
//
// 見張るもの:
// 1. 束に入った自分のファイルに、テストだけのファイル（*.test.ts、src/test/、db/seed.ts、room/fake-runtime.ts、
//    room/testing.ts、packages/api/test/、packages/editor/test/、packages/board/test/・scripts/、e2e/、stubs/、scripts/、手元だけのフォルダ）が無い。
// 2. 束の文字に、テストだけの名前（seed.ts などが出す関数の宣言）、手元のログインの作り物（`/__local/`）、
//    workerd のテストの作り物の道（`/__t1_`）、テスト用のヘッダー（`x-test-`）、作り物の鍵の受け口（FIXTURE_JWKS）、
//    見本のドメイン（example.test）が無い。
// 3. 画面の束に、e2e の偽の API の見本データ（見本の題、見本のキー）と、e2e の動画が無い。
// 4. 逆の確かめ: 束に、本物の入口（src/index.ts）と部屋のクラスが入っている（違う束を見ていないこと）。

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { LOGIN_PROVIDERS } from '../src/login-providers'

const API_DIR = join(import.meta.dir, '..')
const ROOT = join(API_DIR, '..', '..')
const WEB_DIR = join(ROOT, 'packages', 'web')
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')

let work = ''
let allInputs: string[] = []
let workerJs = ''
let ownInputs: string[] = []
let webFiles: string[] = []
let webDir = ''
let workerFiles: string[] = []

function run(cmd: string[], cwd: string): string {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    // ログインや更新の確認で止まらないようにする。外へは何も送らない。
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  })
  const output = `${proc.stdout.toString()}${proc.stderr.toString()}`
  if (proc.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed (${proc.exitCode}):\n${output}`)
  return output
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'app-bundle-'))
  webDir = join(work, 'web')
  run([process.execPath, 'x', 'vite', 'build', '--outDir', webDir, '--emptyOutDir', '--logLevel', 'error'], WEB_DIR)
  const outdir = join(work, 'worker')
  const meta = join(work, 'worker-meta.json')
  // 設定は本物（wrangler.jsonc）。静的ファイルだけ、上で作った使い捨ての束を指す。
  run([WRANGLER, 'deploy', '--dry-run', '--assets', webDir, '--outdir', outdir, '--metafile', meta], API_DIR)
  workerJs = readFileSync(join(outdir, 'index.js'), 'utf8')
  workerFiles = walk(outdir)
  const json = JSON.parse(readFileSync(meta, 'utf8')) as { inputs: Record<string, unknown> }
  allInputs = Object.keys(json.inputs).map((p) => p.split(sep).join('/'))
  ownInputs = Object.keys(json.inputs)
    .map((p) => (p.startsWith('/') ? p : join(API_DIR, p)))
    .filter((p) => !p.split(sep).includes('node_modules'))
    .map((p) => relative(ROOT, p).split(sep).join('/'))
  webFiles = walk(webDir)
}, 180_000)

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})

/** テストだけのファイル（束に入ってはいけない）。 */
const TEST_ONLY_FILES = [
  /\.test\.tsx?$/,
  /\.typecheck\.ts$/,
  /^packages\/api\/src\/test\//,
  /^packages\/api\/src\/db\/seed\.ts$/,
  /^packages\/api\/src\/room\/fake-runtime\.ts$/,
  /^packages\/api\/src\/room\/testing\.ts$/,
  /^packages\/api\/test\//,
  // エディターの共有パッケージ（@app/editor）のテストと、テストだけの道具（SPEC v05 T2a-1）。
  /^packages\/editor\/test\//,
  /^packages\/editor\/server-env\.d\.ts$/,
  // ボードの共有パッケージ（@app/board）のテスト、表を作る道具、テストだけの型（SPEC v06 T3a-1）。
  /^packages\/board\/test\//,
  /^packages\/board\/scripts\//,
  /^packages\/board\/server-env\.d\.ts$/,
  /^e2e\//,
  /^stubs\//,
  /^scripts\//,
]

/** 名前の宣言を拾う（export のついたもの）。 */
function exportedNames(text: string): string[] {
  return [...text.matchAll(/^export (?:async )?(?:function\*?|class|const|let) (\w+)/gm)].map((m) => m[1])
}

/**
 * テストだけのファイルが出す名前（関数・クラス・定数の宣言）。ファイルから読むので、足したものも見張れる。
 * 本体の src/ にも同じ名前の宣言があるもの（たとえば test/membership-audit.ts の changeMembership は、
 * db/members.ts の同じ名前の関数を包んだもの）は、束にあっても区別できないので除く。
 */
function testOnlyNames(): string[] {
  const files = [
    'src/db/seed.ts',
    'src/room/fake-runtime.ts',
    'src/room/testing.ts',
    ...readdirSync(join(API_DIR, 'src', 'test'))
      .filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))
      .map((n) => `src/test/${n}`),
  ]
  const names = new Set<string>()
  for (const file of files) for (const name of exportedNames(readFileSync(join(API_DIR, file), 'utf8'))) names.add(name)
  const product = walk(join(API_DIR, 'src'))
    .map((p) => relative(API_DIR, p).split(sep).join('/'))
    .filter(
      (p) => p.endsWith('.ts') && !files.includes(p) && !TEST_ONLY_FILES.some((re) => re.test(`packages/api/${p}`)),
    )
  for (const file of product)
    for (const name of exportedNames(readFileSync(join(API_DIR, file), 'utf8'))) names.delete(name)
  return [...names]
}

describe('the Worker bundle', () => {
  // TO-1a（SPEC v08 の 8.1）: OSS 版の入口の束に、クラウド版のログイン（SDK・設定の名前・CSP の先・packages/cloud）が無い。
  test('has no cloud login: no SDK module, no settings, no CSP hosts, nothing from packages/cloud', () => {
    const cloud = LOGIN_PROVIDERS.find((value) => value !== 'access') as string
    // 依存の入力も見ている（空の一覧を見ていない）こと。
    expect(allInputs.some((p) => p.includes('node_modules/hono/'))).toBe(true)
    expect(allInputs.filter((p) => p.includes(`@${cloud}/`) || p.includes('packages/cloud/'))).toEqual([])
    expect(workerJs.includes(`${cloud.toUpperCase()}_`)).toBe(false)
    expect(workerJs.includes(`protect.${cloud}.com`)).toBe(false)
    expect(workerJs.includes(`@${cloud}/`)).toBe(false)
  })

  test('is the real entry point (src/index.ts with the room class)', () => {
    expect(ownInputs).toContain('packages/api/src/index.ts')
    expect(ownInputs).toContain('packages/api/src/room/room.ts')
    expect(/\bclass ArtifactRoom\b|\bArtifactRoom = class\b/.test(workerJs)).toBe(true)
  })

  test('has no test-only files', () => {
    const found = ownInputs.filter((p) => TEST_ONLY_FILES.some((re) => re.test(p)))
    expect(found).toEqual([])
  })

  test('declares none of the names that only test files export', () => {
    const names = testOnlyNames()
    expect(names.length).toBeGreaterThan(20) // 読めていること
    // esbuild は、束のいちばん外の宣言を function・class・var で書く（関数の中の const などは見ない。
    // 依存の中の同じ名前の局所の変数（yjs の nextId など）を拾わないため）。
    const declared = names.filter((name) =>
      new RegExp(`(?:^|\\n)(?:async )?(?:function\\*?|class|var) ${name}\\b`).test(workerJs),
    )
    expect(declared).toEqual([])
  })

  // TS-2（SPEC v07 S2「部屋と本体の Worker は、IronCalc を読み込まない」）: シートの決まり（@app/sheet）は入るが、IronCalc の
  // wasm と、それを読む入口（@app/sheet/engine）は入らない。
  test('has the sheet rules but no IronCalc: no wasm file, no @ironcalc input, nothing from the sheet engine entry', () => {
    expect(ownInputs).toContain('packages/sheet/src/yjs.ts')
    expect(ownInputs.filter((p) => p.startsWith('packages/sheet/src/engine/'))).toEqual([])
    expect(allInputs.filter((p) => p.includes('@ironcalc/') || p.includes('sheet/src/engine/'))).toEqual([])
    expect(workerFiles.filter((f) => /\.wasm$/i.test(f))).toEqual([])
    expect(workerJs.includes('@ironcalc/')).toBe(false)
    expect(workerJs.includes('wasm_bg')).toBe(false)
  })

  test('has no fixture paths, test headers, fixture key hooks or sample domains', () => {
    const markers = [/\/__local\b/, /__t1_/, /x-test-/i, /FIXTURE_JWKS/, /\bexample\.test\b/, /EXAMPLE_ONLY/]
    expect(markers.filter((re) => re.test(workerJs)).map(String)).toEqual([])
  })
})

describe('the web bundle', () => {
  // TO-1b（SPEC v08 の 8.1、X1）: OSS 版の画面の束に、クラウド版のログイン（読み込みの道・照合・設定の名前・CSP の先）が
  // 無い。画面の差し込むログインは本体の外にあり、その配置の組み方だけが入れる。
  test('has no cloud login: no script path, no settings, no CSP hosts', () => {
    const cloud = LOGIN_PROVIDERS.find((value) => value !== 'access') as string
    const texts = webFiles
      .filter((p) => /\.(js|html|css|json|txt)$/.test(p) || p.endsWith('_headers'))
      .map((p) => readFileSync(p, 'utf8'))
    expect(texts.length).toBeGreaterThan(3) // 読めていること
    const found = texts.filter((text) => new RegExp(cloud, 'i').test(text))
    expect(found.length).toBe(0)
  })

  test('is built (the app shell and scripts are there)', () => {
    const names = webFiles.map((p) => relative(webDir, p))
    expect(names).toContain('index.html')
    expect(names.some((n) => n.startsWith('assets/') && n.endsWith('.js'))).toBe(true)
  })

  test('has no e2e sample data, fake keys, local login paths or test media', () => {
    const names = webFiles.map((p) => relative(webDir, p).split(sep).join('/'))
    expect(names.filter((n) => /\.(webm|mp4)$|fixture|e2e|seed/i.test(n))).toEqual([])
    // e2e の偽の API（e2e/fixtures/*.ts）にだけある見本の言葉。
    // （「毎朝のまとめ」は本物の画面の入力例にもあるので使わない。）
    const markers = [
      /EXAMPLE_ONLY/,
      /見積もりの下書き/,
      /下書き係/,
      /在庫しらべの報告/,
      /mihon\.example/,
      /\/__local\b/,
      /x-test-/i,
      /\bexample\.test\b/,
    ]
    const hits: string[] = []
    for (const file of webFiles.filter((p) => /\.(js|html|css|json)$/.test(p))) {
      const text = readFileSync(file, 'utf8')
      for (const re of markers) if (re.test(text)) hits.push(`${relative(webDir, file)}: ${re}`)
    }
    expect(hits).toEqual([])
  })
})
