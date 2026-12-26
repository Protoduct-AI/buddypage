import { randomBytes } from 'node:crypto'
import { defineConfig, devices } from '@playwright/test'

// ブラウザーのテスト（`bun run test:browser`、絞るときは `bun run test:browser -- room-tabs`）。
// テストは e2e/<名前>.spec.ts。`wrangler dev`（本物の workerd）に、ビルド済みの画面を載せて開く。
// 画面のビルドは、package.json の test:browser が先に行う。
// 同じ Mac で、ほかの作業のテストが同じ番号を使っているときは、`E2E_PORT_SHIFT`（例 100）で全部の番号をずらす（TL-5）。
// ずらすときは、`BOARD_E2E_BASE` も同じ番号に合わせる（e2e/fixtures/board.ts）。ずらさなければ、今までと同じ番号。
const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const PORT = 8797 + SHIFT
const BASE = `http://127.0.0.1:${PORT}`
// 2つ目のサーバー（T1-11 の通しの確かめ。e2e/t1-11-real.spec.ts だけが使う）: 本物の Worker の前に、作り物の Access の
// ログインだけを置いた配置（packages/api/test/workerd/fixtures/local-login-worker.mjs）。偽の API は使わない。
// 毎回、空の保存から始める。秘密は、起動のたびに作って `--var` で渡す（ファイルに書かない）。
const REAL_PORT = 8798 + SHIFT
const REAL_CONFIG = 'test/workerd/fixtures/wrangler.local-login.jsonc'
const REAL_STATE = '../../.wrangler-e2e-real'
/** 2つ目のサーバーのオリジン（中身の Worker の frame-ancestors に入れる。T2b-12）。 */
const REAL_ORIGIN = `http://127.0.0.1:${REAL_PORT}`
const secret = () => randomBytes(32).toString('hex')
// プロジェクトの切り替え（R2）。`E2E_PROJECTS_MODE=on`（か off）で、本物の Worker（1〜3つ目）に `PROJECTS_MODE` を渡す。
// 新しく置く OSS 版（ひな形は on）と同じ形で回すときに使う。無ければ渡さず、コードの既定（off。クラウド版の本番と同じ）のまま。
const PROJECTS_MODE = process.env.E2E_PROJECTS_MODE?.trim().toLowerCase()
if (PROJECTS_MODE !== undefined && PROJECTS_MODE !== '' && PROJECTS_MODE !== 'on' && PROJECTS_MODE !== 'off')
  throw new Error('E2E_PROJECTS_MODE must be "on" or "off"')
const projectsVar = PROJECTS_MODE === 'on' || PROJECTS_MODE === 'off' ? ` --var PROJECTS_MODE:${PROJECTS_MODE}` : ''
/** 番号をずらしたときだけ、本体の URL（CSRF の守りが見る）も、ずらした番号に合わせる。 */
const originVar = (port: number) => (SHIFT ? ` --var PUBLIC_ORIGIN:http://127.0.0.1:${port}` : '')
// 3つ目のサーバー（T2a-5。e2e/doc-editor-real.spec.ts の、段1の文書を新しい形に変える確かめだけが使う）: 2つ目と同じ
// 本物の Worker で、部屋の行き先の形を文書ごとに切り替えられる（e2e/fixtures/convert-worker.mjs）。
const CONVERT_PORT = 8799 + SHIFT
const CONVERT_CONFIG = 'wrangler.convert.jsonc'
const CONVERT_STATE = '../../.wrangler-e2e-convert'
/** 3つ目のサーバーのオリジン（HTML のスライド（TG-5）の枠を立てるので、中身の Worker の frame-ancestors に入れる）。 */
const CONVERT_ORIGIN = `http://127.0.0.1:${CONVERT_PORT}`
// 4つ目のサーバー（TP-1。packages/content/e2e と、文書の図（T2b-12。e2e/doc-diagrams.spec.ts）が使う）: 中身の Worker
// （ページの枠の runner と束）。本体のオリジンは、作り物（下の host-server）と、1つ目の本物の Worker（BASE）の2つ。
// 1つ目の Worker には CONTENT_ORIGIN を渡す（殻の CSP の frame-src が、これ1つになる）。束を作ってから立てる。
const CONTENT_PORT = 8796 + SHIFT
const CONTENT_ORIGIN = `http://127.0.0.1:${CONTENT_PORT}`
// 作り物の本体（packages/content/e2e/host-server.ts）。手元の別のオリジン（http は手元の名前だけ通す決まり。
// packages/content/src/config.ts）。8794 番は、frame-ancestors に入れない「ほかのサイト」役。
const CONTENT_APP_PORT = 8795 + SHIFT
const CONTENT_OTHER_PORT = 8794 + SHIFT
const CONTENT_APP_ORIGIN = `http://localhost:${CONTENT_APP_PORT}`

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: [['list']],
  outputDir: './test-results',
  use: { baseURL: BASE, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // 道具の帯は Firefox でも回す（T2a-12。SPEC v05 の T2a-12 の行。Safari は確かめない＝本人の決定）。
    // ボードの描く部品とつなぎも Firefox で回す（T3a-5）。下の道具の帯と「完了」も（T3a-6）。
    // スライドは、直す画面・見せる画面・公開の画面・承認の画面を全部（TL-6a。SPEC v07 5.5 の L12 (3)）。Firefox で飛ばすのは、
    // 作り物の貼り付けの1本と、CDP の日本語入力の2本だけ（それぞれのテストに理由）。これから作る種類（シート、ページ）も足す。
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testMatch: [
        '**/doc-toolbar.spec.ts',
        '**/board-draw.spec.ts',
        '**/board-sync.spec.ts',
        '**/board-toolbar.spec.ts',
        // ボードのコメント（T3b-1）。
        '**/board-comments.spec.ts',
        '**/slides-edit.spec.ts',
        // ページの画面（TP-4）: 枠の守り（v07 4.4）は、ブラウザーごとに違いうるので両方で。
        '**/page-screen.spec.ts',
        // ページの通し（TP-5）: 4.4 の全部の行と成功の条件。ブラウザーごとに違う行（4x・7・10・13）があるので両方で。
        '**/page-guard.spec.ts',
        '**/slides-present.spec.ts',
        '**/slides-export-real.spec.ts',
        '**/approval-slides.spec.ts',
        // 発表者ノートと、本文の表とグラフ（TQ-12）。写真だけ Chromium。
        '**/slides-notes.spec.ts',
        // HTML のスライド（TG-5）: 枠の守りとキーの知らせは、ブラウザーごとに違いうるので両方で。写真だけ Chromium。
        '**/slides-html-real.spec.ts',
        // 文字をその場で直す（TG-6）: 枠の中の打ち方は、ブラウザーごとに違うので両方で。
        '**/slides-inplace-real.spec.ts',
        '**/slides-adjust-real.spec.ts',
        // 微調整その2（TJ-5）: 色・順・足す・消す。写真だけ Chromium。
        '**/slides-adjust-more-real.spec.ts',
        // 枠とキー（TJ-9b）: 枠の中のキーと空の区間の打ち方は、ブラウザーごとに違うので両方で。CDP の変換の2本だけ Chromium。
        '**/slides-struct-keys-real.spec.ts',
        // 打ちながらの書式と貼り付け（TJ-9d）: 枠の中の打ち方と変換の動きは、ブラウザーごとに違うので両方で。CDP の変換・
        // 2つの画面（setOffline）・型の欄との比べの3本だけ Chromium。
        '**/slides-rule-paste-real.spec.ts',
        // スライドの見本（TJ-6）: 土台の CSS で収まるか・anch は、描き方がブラウザーごとに違いうるので両方で。写真だけ Chromium。
        '**/slides-templates-real.spec.ts',
        // キーボード（T2b-4）: 読むだけの欄の選び（Selection.modify）は、ブラウザーごとに動きが違いうるので Firefox でも。
        '**/keyboard.spec.ts',
        // 文書の図とグラフ（T2b-12）: 枠の守り（v07 4.4）は、ブラウザーごとに違いうるので両方で。
        '**/doc-diagrams-real.spec.ts',
        // シートの画面（TS-4）: 判定が Chromium と Firefox の両方を指す（本物の CSP の下の wasm と Web Worker）。
        // Firefox で飛ばすのは、CDP の日本語入力と、クリップボードの読み取りと、写真だけ（それぞれのテストに理由）。
        '**/sheet-edit.spec.ts',
        // シートの書式・行と列・タブ（TS-5）: 同時の操作とキーボードを、両方で。写真だけ Chromium。
        '**/sheet-format.spec.ts',
        // シートの CSV（TS-6）: 取り込みと書き出し（ファイルの選び・保存）を、両方で。写真だけ Chromium。
        '**/sheet-csv.spec.ts',
      ],
    },
    // 中身の Worker（TP-1）。成功の条件が両方のブラウザーを指すので、Chromium と Firefox の両方で。
    { name: 'content-chromium', testDir: './packages/content/e2e', use: { ...devices['Desktop Chrome'] } },
    { name: 'content-firefox', testDir: './packages/content/e2e', use: { ...devices['Desktop Firefox'] } },
  ],
  // 日本語入力の試し（doc-ime）と大きい文書（doc-large）は、テストの中で Firefox と Chrome（channel: chrome）も立てる。
  webServer: [
    {
      // 先に、テスト用の D1 に本体の移行を当てる（直し C の 4）。当てないと表が無く、偽の応答で止めていない要求
      // （たとえば公開リンクの画面が読む `/s/<印>`）が `no such table` で 500 になり、サーバーの記録に
      // `unhandled error` が出ていた。何度当てても同じ（当て済みの番号は飛ばす）。
      command: `bunx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler-e2e && bunx wrangler dev --local --ip 127.0.0.1 --port ${PORT} --inspector-port ${9397 + SHIFT} --persist-to ../../.wrangler-e2e --var PUBLIC_ORIGIN:${BASE} --var CONTENT_ORIGIN:${CONTENT_ORIGIN}${projectsVar} --show-interactive-dev-session=false --log-level warn`,
      cwd: './packages/api',
      url: `${BASE}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: { CI: '1', WRANGLER_SEND_METRICS: 'false' },
    },
    {
      // 1つ目と同じ形: 先に移行を当ててから立てる。
      command: `rm -rf ${REAL_STATE} && bunx wrangler d1 migrations apply DB --local --config ${REAL_CONFIG} --persist-to ${REAL_STATE} && bunx wrangler dev --local --config ${REAL_CONFIG} --ip 127.0.0.1 --port ${REAL_PORT} --inspector-port ${9398 + SHIFT} --persist-to ${REAL_STATE}${originVar(REAL_PORT)} --var CONTENT_ORIGIN:${CONTENT_ORIGIN}${projectsVar} --var SESSION_SECRET:${secret()} --var ROOM_TICKET_SECRET:${secret()} --var LINK_TOKEN_KEY:${secret()} --show-interactive-dev-session=false --log-level warn`,
      cwd: './packages/api',
      url: `http://127.0.0.1:${REAL_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: { CI: '1', WRANGLER_SEND_METRICS: 'false' },
    },
    {
      command: `rm -rf ${CONVERT_STATE} && bunx wrangler d1 migrations apply DB --local --config ${CONVERT_CONFIG} --persist-to ${CONVERT_STATE} && bunx wrangler dev --local --config ${CONVERT_CONFIG} --ip 127.0.0.1 --port ${CONVERT_PORT} --inspector-port ${9399 + SHIFT} --persist-to ${CONVERT_STATE}${originVar(CONVERT_PORT)} --var CONTENT_ORIGIN:${CONTENT_ORIGIN}${projectsVar} --var SESSION_SECRET:${secret()} --var ROOM_TICKET_SECRET:${secret()} --var LINK_TOKEN_KEY:${secret()} --show-interactive-dev-session=false --log-level warn`,
      cwd: './e2e/fixtures',
      url: `http://127.0.0.1:${CONVERT_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: { CI: '1', WRANGLER_SEND_METRICS: 'false' },
    },
    {
      command: `bun build.ts && bunx wrangler dev --local --ip 127.0.0.1 --port ${CONTENT_PORT} --inspector-port ${9396 + SHIFT} --var CONTENT_ORIGIN:${CONTENT_ORIGIN} --var 'APP_ORIGINS:${CONTENT_APP_ORIGIN} ${BASE} ${REAL_ORIGIN} ${CONVERT_ORIGIN}' --show-interactive-dev-session=false --log-level warn`,
      cwd: './packages/content',
      // 決まったファイル以外は 404 なので、立ったかは runner で見る。
      url: `${CONTENT_ORIGIN}/runner.html`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: { CI: '1', WRANGLER_SEND_METRICS: 'false' },
    },
    {
      command: 'bun e2e/host-server.ts',
      cwd: './packages/content',
      url: `${CONTENT_APP_ORIGIN}/`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        CONTENT_ORIGIN,
        APP_PORT: String(CONTENT_APP_PORT),
        OTHER_PORT: String(CONTENT_OTHER_PORT),
      },
    },
  ],
})
