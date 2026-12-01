// 本体と中身を「別のサイト」に置いた手元の配置（TP-5。SPEC v07 4.4 の 7、3b 章の V5、4.8 の P8）。
//
// playwright.config.ts の配置は、本体（127.0.0.1:8798）と中身（127.0.0.1:8796）が同じ名前の別のポート＝**同じサイト**
// （cookie もポートで分かれない）。本番で勧める「中身を別の登録ドメインに置く」形を、hosts を変えずに手元で作る:
//   本体: http://localhost:<8792+SHIFT>（本物の Worker と作り物の Access のログイン。127.0.0.1 で聞き、localhost で開く）
//   中身: http://127.0.0.1:<8791+SHIFT>（本物の中身の Worker。frame-ancestors は上の本体だけ）
// localhost と 127.0.0.1 は、登録ドメインの無い別の名前なので、ブラウザーには別のサイト（cookie も別）。
//
// 使うテストのファイルの中だけで立てて、終わったら止める（全体の配置 playwright.config.ts は変えない。ほかのテストの回を
// 重くしない）。束（packages/content/dist）と画面（packages/web/dist）は、全体の配置の webServer が先に作ったものを使う。
// 保存は毎回、空から（.wrangler-e2e-cross）。秘密は起動のたびに作って `--var` で渡す（ファイルに書かない）。
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const CROSS_HOST_PORT = 8792 + SHIFT
export const CROSS_CONTENT_PORT = 8791 + SHIFT
/** 本体（localhost）。 */
export const CROSS_HOST = `http://localhost:${CROSS_HOST_PORT}`
/** 中身（127.0.0.1。本体と別のサイト）。 */
export const CROSS_CONTENT = `http://127.0.0.1:${CROSS_CONTENT_PORT}`
const STATE = join(ROOT, '.wrangler-e2e-cross')
const secret = () => randomBytes(32).toString('hex')

export interface CrossSite {
  stop(): Promise<void>
  /** 立てた2つの記録（落ちたときに見る）。 */
  log(): string
}

function start(cmd: string, cwd: string, out: string[]): ChildProcess {
  // 自分のプロセスグループで立てる（止めるときに、wrangler の子の workerd まで止めるため）。
  const child = spawn('bash', ['-c', cmd], {
    cwd,
    detached: true,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (d) => out.push(String(d)))
  child.stderr?.on('data', (d) => out.push(String(d)))
  return child
}

async function waitUp(url: string, ms: number, out: string[]) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const res = await fetch(url)
      if (res.status < 500) return
    } catch {}
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`cross-site server did not start: ${url}\n${out.join('').slice(-3000)}`)
}

const stopGroup = async (child: ChildProcess) => {
  if (child.pid === undefined || child.exitCode !== null) return
  const done = new Promise<void>((r) => child.once('exit', () => r()))
  try {
    process.kill(-child.pid, 'SIGINT')
  } catch {}
  const timer = setTimeout(() => {
    try {
      process.kill(-(child.pid as number), 'SIGKILL')
    } catch {}
  }, 10_000)
  await done
  clearTimeout(timer)
}

/** 2つを立てて、届くまで待つ。 */
export async function startCrossSite(): Promise<CrossSite> {
  rmSync(STATE, { recursive: true, force: true })
  const out: string[] = []
  const content = start(
    `bunx wrangler dev --local --ip 127.0.0.1 --port ${CROSS_CONTENT_PORT} --inspector-port ${9391 + SHIFT} --name app-content-cross --var CONTENT_ORIGIN:${CROSS_CONTENT} --var 'APP_ORIGINS:${CROSS_HOST}' --show-interactive-dev-session=false --log-level warn`,
    join(ROOT, 'packages/content'),
    out,
  )
  const config = 'test/workerd/fixtures/wrangler.local-login.jsonc'
  const host = start(
    `bunx wrangler d1 migrations apply DB --local --config ${config} --persist-to ${STATE} && bunx wrangler dev --local --config ${config} --name app-local-login-cross --ip 127.0.0.1 --port ${CROSS_HOST_PORT} --inspector-port ${9392 + SHIFT} --persist-to ${STATE} --var PUBLIC_ORIGIN:${CROSS_HOST} --var CONTENT_ORIGIN:${CROSS_CONTENT} --var SESSION_SECRET:${secret()} --var ROOM_TICKET_SECRET:${secret()} --var LINK_TOKEN_KEY:${secret()} --show-interactive-dev-session=false --log-level warn`,
    join(ROOT, 'packages/api'),
    out,
  )
  const stop = async () => {
    await Promise.all([stopGroup(content), stopGroup(host)])
    rmSync(STATE, { recursive: true, force: true })
  }
  try {
    await waitUp(`${CROSS_CONTENT}/runner.html`, 90_000, out)
    // 本体は 127.0.0.1 で聞いている。届いたかは 127.0.0.1 で見る（Node の localhost は ::1 を先に試すことがある）。
    await waitUp(`http://127.0.0.1:${CROSS_HOST_PORT}/api/health`, 120_000, out)
  } catch (error) {
    await stop()
    throw error
  }
  return { stop, log: () => out.join('') }
}
