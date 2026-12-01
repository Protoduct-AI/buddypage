// workerd の上のテストの道具: `wrangler dev` を子プロセスで立てて、本物の通信で確かめる。
// Durable Object と束ねは workerd の上でしか動かないので、bun のテストからはこうしてつなぐ
// （試作A の test/harness.ts と同じやり方）。
//
// 使い方（テストのファイルは test/workerd/<名前>.test.ts）:
//   const server = await startDevServer()
//   afterAll(() => server.stop())
//   const res = await fetch(`${server.base}/api/health`)
//
// 秘密の値は、ファイルに書かずに `vars` で渡す（テストごとに作る）。

import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 条件が真になるまで待つ。時間切れは、何を待っていたかつきで失敗にする。 */
export async function waitFor(cond: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return
    await sleep(20)
  }
  throw new Error(`waitFor timed out (${timeoutMs} ms): ${label}`)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

/** テストごとに作る鍵。ファイルには書かない。 */
export function makeSecret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
}

export interface DevServer {
  /** 例: http://127.0.0.1:51234 */
  base: string
  /** 例: ws://127.0.0.1:51234 */
  wsBase: string
  stop(): Promise<void>
  logs(): string
}

export interface DevServerOptions {
  /** `--var` で渡す値（秘密を含む）。PUBLIC_ORIGIN は、空いたポートに合わせて自動で入る。 */
  vars?: Record<string, string>
  /** 設定のファイル（packages/api からの道）。既定は wrangler.jsonc。 */
  config?: string
  /** 保存の場所を引き継ぐとき（立て直しのテスト）。渡さなければ、使い捨てのフォルダを作って消す。 */
  stateDir?: string
  /** `wrangler dev` に足す引数（例: 定期実行を起こす `--test-scheduled`）。 */
  args?: string[]
  /** 記録の段（既定は warn。メールの送るまねの行は info に出る。TM-1）。 */
  logLevel?: 'warn' | 'info'
}

export async function startDevServer(options: DevServerOptions = {}): Promise<DevServer> {
  const port = await freePort()
  const inspectorPort = await freePort()
  const ownState = options.stateDir === undefined
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'app-workerd-'))
  const base = `http://127.0.0.1:${port}`
  const vars = { PUBLIC_ORIGIN: base, ...options.vars }
  const args = [
    WRANGLER,
    'dev',
    '--local',
    '--config',
    options.config ?? 'wrangler.jsonc',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--inspector-port',
    String(inspectorPort),
    '--persist-to',
    stateDir,
    '--show-interactive-dev-session=false',
    '--log-level',
    options.logLevel ?? 'warn',
    ...Object.entries(vars).flatMap(([key, value]) => ['--var', `${key}:${value}`]),
    ...(options.args ?? []),
  ]
  const proc = Bun.spawn(args, {
    cwd: API_DIR,
    stdout: 'pipe',
    stderr: 'pipe',
    // ログインや更新の確認で止まらないようにする。外へは何も送らない。
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  })
  let log = ''
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) log += decoder.decode(chunk, { stream: true })
  }
  void drain(proc.stdout)
  void drain(proc.stderr)

  const stop = async () => {
    proc.kill()
    await proc.exited
    if (ownState) rmSync(stateDir, { recursive: true, force: true })
  }

  try {
    await waitFor(
      async () => {
        if (proc.exitCode !== null) throw new Error(`wrangler dev exited early (${proc.exitCode}):\n${log}`)
        try {
          return (await fetch(`${base}/api/health`)).ok
        } catch {
          return false
        }
      },
      'wrangler dev to answer /api/health',
      60_000,
    )
  } catch (err) {
    await stop()
    throw err
  }
  return { base, wsBase: base.replace(/^http/, 'ws'), stop, logs: () => log }
}
