// 全体のブラウザーのテストを、この機械で同時に1つだけにする（TB-0。SPEC v08 の 2e 章の E3）。`bun run test:browser`。
//
//   bun run test:browser                       順番が来るまで待ってから、画面を組み、playwright test を全部回す
//   bun run test:browser -- e2e/x.spec.ts      playwright に渡す（絞るときも、順番は待つ）
//   BROWSER_QUEUE_DIR=/tmp/x bun run …         札の置き場を替える（既定 /tmp/buddypage-browser-queue）
//   BROWSER_QUEUE_MAX_WAIT_MS=600000 bun run … 待つ上限を替える（既定 90 分）
//
// 順番待ち: 札のフォルダを `mkdir` で作れた回だけが回す（`mkdir` は、あれば失敗するので、2つが同時に取れない）。
// 札の置き場と、中の `owner`（1行目に持ち主の pid、2行目に何をしているか）の形は、この Mac の全部の作業の場所で同じ
// （どの worktree の回も、お互いを待つ。レビューの中2。前は TF-2 にも同じ形の別の作りがあった）。
// - 取れなければ 5 秒ごとに試し、1分ごとに持ち主を出す。上限（既定 90 分）を越えたら、待たずに失敗にする。
// - 持ち主の pid がもう動いていない札、`owner` が無いまま 60 秒より古い札（作った直後に落ちた回）は、残りとして外して取る。
//   外すのは1つずつ（`.takeover` の札で）。外す直前に、もう一度読み直す。持ち主が立てた子の組（札の中の `groups`）が
//   まだ動いていれば、持ち主の pid が消えていても外さない（持ち主が SIGKILL で止められ、子だけが残った場合）。
// - 画面を組むのも、札の中（組む重さも、ほかの回と重ねない）。
// - 子（組む・playwright）は、それぞれ自分のプロセスグループで立てる。止められたとき（SIGINT・SIGTERM）は、組の全部に
//   SIGINT を送り（playwright は、立てた webServer を片づけて終わる）、**子が全部終わってから**札を外す（子が残っている
//   間に外すと、次の回と重なる。レビューの中1）。30 秒で終わらなければ SIGKILL。外す前に、組に残った孫も止める。
// 回す数は減らさない（絞るのは、呼んだ人が引数で渡したときだけ）。

import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn as nodeSpawn } from 'node:child_process'
import { join } from 'node:path'
import { ROOT } from './lib/files'

export const DEFAULT_QUEUE = '/tmp/buddypage-browser-queue'
export const MAX_WAIT_MS = 90 * 60_000
/** `owner` の無い札を、残りとみなすまでの時間。 */
export const ORPHAN_MS = 60_000

export interface Owner {
  pid: number
  what: string
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM は、ほかの人の動いているプロセス。
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function readOwner(dir: string): Owner | null {
  try {
    const [pid, ...what] = readFileSync(join(dir, 'owner'), 'utf8').split('\n')
    const n = Number(pid)
    return Number.isFinite(n) && n > 0 ? { pid: n, what: what.join(' ').trim() } : null
  } catch {
    return null
  }
}

/** 札の持ち主が立てた子の組（`groups` のファイル。1行に1つ）。TF-2 の作りは書かない（無ければ空）。 */
export function readGroups(dir: string): number[] {
  try {
    return readFileSync(join(dir, 'groups'), 'utf8')
      .split('\n')
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0)
  } catch {
    return []
  }
}

/** 組に、まだ動いているプロセスがあるか。 */
const groupAlive = (pgid: number) => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const ageMs = (path: string) => {
  try {
    return Date.now() - statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** 残った札か（持ち主が動いていない、または `owner` が無いまま古い）。 */
function isStale(dir: string, orphanMs: number): boolean {
  const owner = readOwner(dir)
  // 持ち主が SIGKILL で止められると、子（自分の組の playwright など）が残る。組が全部消えるまでは、残りとみなさない。
  if (owner) return !alive(owner.pid) && !readGroups(dir).some(groupAlive)
  return ageMs(dir) > orphanMs
}

/** 1回だけ取ろうとする。取れたら true。 */
export function tryAcquire(
  dir: string,
  owner: Owner = { pid: process.pid, what: `${process.cwd()} test:browser` },
  orphanMs = ORPHAN_MS,
): boolean {
  try {
    mkdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!isStale(dir, orphanMs)) return false
    // 残った札を外すのも1つずつ（2つが同時に「残った」と見て、片方が、もう片方の取ったばかりの札を消さないように）。
    const takeover = `${dir}.takeover`
    try {
      mkdirSync(takeover)
    } catch {
      // 外す途中で落ちた回の残り（1分より古いもの）は、片づける。
      if (ageMs(takeover) > 60_000) rmSync(takeover, { recursive: true, force: true })
      return false
    }
    try {
      if (isStale(dir, orphanMs)) rmSync(dir, { recursive: true, force: true })
    } finally {
      rmSync(takeover, { recursive: true, force: true })
    }
    return tryAcquire(dir, owner, orphanMs)
  }
  writeFileSync(join(dir, 'owner'), `${owner.pid}\n${owner.what}\n`)
  return true
}

/** 自分の札だけを外す。 */
export function release(dir: string, pid: number = process.pid): void {
  if (readOwner(dir)?.pid === pid) rmSync(dir, { recursive: true, force: true })
}

export interface WaitOptions {
  intervalMs?: number
  maxWaitMs?: number
  orphanMs?: number
  log?: (line: string) => void
}

/** 取れるまで待つ。上限を越えたら投げる。 */
export async function acquire(dir: string, options: WaitOptions = {}): Promise<void> {
  const {
    intervalMs = 5_000,
    maxWaitMs = MAX_WAIT_MS,
    orphanMs = ORPHAN_MS,
    log = (line) => console.log(line),
  } = options
  const started = Date.now()
  let lastLog = Number.NEGATIVE_INFINITY
  while (!tryAcquire(dir, undefined, orphanMs)) {
    const waited = Date.now() - started
    if (waited > maxWaitMs) {
      throw new Error(
        `test:browser: ${Math.round(maxWaitMs / 60_000)} 分待っても空かない。止まった回が無いか確かめる（${dir} の owner）`,
      )
    }
    if (waited - lastLog >= 60_000) {
      const owner = readOwner(dir)
      log(
        `test:browser: ほかのブラウザーのテストが回っているので待つ（${Math.round(waited / 1000)} 秒。持ち主 pid ${owner?.pid ?? '?'}、${owner?.what ?? '?'}）`,
      )
      lastLog = waited
    }
    await Bun.sleep(intervalMs)
  }
}

/** 子（自分の組。組ごと止められる）。 */
export interface Child {
  pid: number
  exited: Promise<number>
  /** 組の全部（子が立てた playwright の webServer の wrangler dev なども）に合図を送る。 */
  killGroup(signal: NodeJS.Signals): void
}

/** 子を、自分の組（プロセスグループ）の頭として立てる。止めるときは組ごと（孫が残らないように）。 */
export function spawnGroup(cmd: string[], cwd: string): Child {
  const child = nodeSpawn(cmd[0] as string, cmd.slice(1), { cwd, stdio: 'inherit', env: process.env, detached: true })
  const exited = new Promise<number>((resolve) => {
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    child.on('error', () => resolve(1))
  })
  return {
    pid: child.pid ?? -1,
    exited,
    killGroup(signal) {
      if (!child.pid) return
      try {
        process.kill(-child.pid, signal)
      } catch {}
    },
  }
}

export interface LockOptions extends WaitOptions {
  killAfterMs?: number
  /** 止められた後の終わり方（テストで差し替える）。 */
  exit?: (code: number) => void
}

/** 札を持ったまま fn を動かし、落ちても必ず外す。止められたときは、子が全部終わってから外す。 */
export async function withLock<T>(
  dir: string,
  fn: (spawn: (cmd: string[], cwd: string) => Child) => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  await acquire(dir, options)
  const children = new Set<Child>()
  const all: Child[] = []
  const spawn = (cmd: string[], cwd: string) => {
    const child = spawnGroup(cmd, cwd)
    // 子の組を札に書く（持ち主が SIGKILL で消えても、子が残っている間は、次の回が札を外さないように）。
    if (child.pid > 0) appendFileSync(join(dir, 'groups'), `${child.pid}\n`)
    children.add(child)
    all.push(child)
    void child.exited.then(() => children.delete(child))
    return child
  }
  /** 子が終わった後に、組に残った孫（webServer など）を止める。 */
  const sweep = () => {
    for (const child of all) child.killGroup('SIGKILL')
  }
  let stopping: Promise<void> | null = null
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping) return
    const live = [...children]
    // playwright は SIGINT で、立てた webServer を片づけて終わる。組の全部に SIGINT を送る。
    for (const child of live) child.killGroup('SIGINT')
    const killer = setTimeout(() => {
      for (const child of live) child.killGroup('SIGKILL')
    }, options.killAfterMs ?? 30_000)
    stopping = Promise.all(live.map((child) => child.exited)).then(() => {
      clearTimeout(killer)
      sweep()
      release(dir)
      ;(options.exit ?? process.exit)(signal === 'SIGINT' ? 130 : 143)
    })
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    return await fn(spawn)
  } finally {
    // 子が残っていれば、終わるまで外さない。止める合図を受けた後は、その扱い（onSignal）が外す。
    await Promise.all([...children].map((child) => child.exited))
    if (stopping) await stopping
    else {
      sweep()
      release(dir)
    }
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}

if (import.meta.main) {
  const dir = process.env.BROWSER_QUEUE_DIR ?? DEFAULT_QUEUE
  const maxWaitMs = Number(process.env.BROWSER_QUEUE_MAX_WAIT_MS ?? MAX_WAIT_MS)
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  try {
    const code = await withLock(
      dir,
      async (spawn) => {
        console.log(`test:browser: 順番が来た（${dir}）`)
        // 画面の静的ファイルの CSP（_headers）に、テストの中身の Worker のオリジンを入れて組む（T2b-12。殻を静的ファイルから
        // 開いても、図の枠が出るように。playwright.config.ts の CONTENT_ORIGIN と同じ値）。
        const shift = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
        process.env.CONTENT_ORIGIN ??= `http://127.0.0.1:${8796 + shift}`
        // ビルドは、本体のオリジンと比べる（同じなら止まる）。1つ目のサーバーの値。
        process.env.PUBLIC_ORIGIN ??= `http://127.0.0.1:${8797 + shift}`
        const built = (await spawn([process.execPath, 'run', 'build:web'], ROOT).exited) ?? 1
        if (built !== 0) return built
        return (await spawn([join(ROOT, 'node_modules', '.bin', 'playwright'), 'test', ...args], ROOT).exited) ?? 1
      },
      { maxWaitMs },
    )
    console.log('test:browser: 札を外した')
    process.exit(code)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
