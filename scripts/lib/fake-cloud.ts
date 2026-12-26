// Cloudflare（wrangler）のまね。scripts/setup.test.ts と scripts/upgrade.test.ts が使う（テストだけ）。
import { expect } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Deps } from '../setup'
import { EXAMPLE } from '../setup'
import { ROOT } from './files'

const fsDeps = {
  readFile: (rel: string) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : null),
}

export class FakeCloud {
  d1: { name: string; uuid: string }[] = []
  kv: { title: string; id: string }[] = []
  r2: string[] = []
  secrets = new Map<string, string>()
  deployed: string[] = []
  /** Cloudflare にある Worker の名前。 */
  workers = new Set<string>()
  migrations = 0
  creates: string[] = []
  /** 渡された全部の秘密の値（出力に出ていないかを見る）。 */
  secretValues: string[] = []
  log: string[] = []
  files = new Map<string, string>()
  /** この呼び出しの数で、失敗させる（止まるまね）。 */
  failAt: ((args: string[]) => boolean) | null = null
  loggedIn = true
  version: string | null = 'v1'
  n = 0
  /** D1 の Time Travel の印（TO-5。null なら取れない）。 */
  bookmark: string | null = '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683'
  /** D1 に当たっていない移行（TO-5。`migrations apply` で空になる）。 */
  unapplied: string[] = []
  /** D1 に当たっている移行（TO-5。null なら、読む問いが落ちる）。 */
  applied: string[] | null = []
  /** wrangler の呼び出しの順（TO-5。印が移行より先かを見る）。 */
  calls: string[] = []
  /** wrangler 以外の命令（組み立て、計算の Worker の配置）。 */
  execs: string[][] = []

  deps(): Deps {
    return {
      wrangler: async (args, opts) => this.wrangler(args, opts?.stdin),
      exec: async (cmd) => {
        this.execs.push(cmd)
        if (this.failAt?.(cmd)) return { code: 1, stdout: '', stderr: 'fail' }
        if (cmd.includes('packages/calc/scripts/deploy.ts')) {
          this.deployed.push('calc')
          this.workers.add('pages-calc')
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      // ひな形だけは本物を読む。作った設定・状態は、まねの中だけ（手元に本物の配置の設定があっても、見ない）。
      readFile: (rel) =>
        this.files.get(rel) ?? ((Object.values(EXAMPLE) as string[]).includes(rel) ? fsDeps.readFile(rel) : null),
      writeFile: (rel, text) => {
        if (rel.startsWith('packages/') && !rel.endsWith('wrangler.deploy.jsonc'))
          throw new Error(`書いてはいけない: ${rel}`)
        this.files.set(rel, text)
      },
      log: (line) => this.log.push(line),
      codeVersion: () => this.version,
    }
  }

  async wrangler(args: string[], stdin?: string) {
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
    if (this.failAt?.(args)) return { code: 1, stdout: '', stderr: `落ちた ${args.join(' ')} ${stdin ?? ''}` }
    const a = args.join(' ')
    this.calls.push(a)
    if (a === 'whoami') return ok(this.loggedIn ? 'You are logged in' : 'You are not authenticated.')
    if (a === 'd1 list --json') return ok(JSON.stringify(this.d1))
    if (args[0] === 'd1' && args[1] === 'create') {
      this.creates.push(`d1:${args[2]}`)
      this.d1.push({ name: args[2], uuid: `uuid-${++this.n}` })
      return ok('created')
    }
    if (a === 'kv namespace list') return ok(JSON.stringify(this.kv))
    if (args[0] === 'kv' && args[2] === 'create') {
      this.creates.push(`kv:${args[3]}`)
      this.kv.push({ title: args[3], id: `kv-${++this.n}` })
      return ok('created')
    }
    if (a === 'r2 bucket list') return ok(this.r2.map((n) => `name: ${n}\ncreation_date: x\n`).join('\n'))
    if (args[0] === 'r2' && args[2] === 'create') {
      this.creates.push(`r2:${args[3]}`)
      this.r2.push(args[3])
      return ok('created')
    }
    if (args[0] === 'd1' && args[1] === 'time-travel' && args[2] === 'info')
      return this.bookmark === null
        ? { code: 1, stdout: '', stderr: 'Time Travel is not available' }
        : ok(JSON.stringify({ bookmark: this.bookmark }))
    if (args[0] === 'd1' && args[1] === 'execute' && args.includes('SELECT name FROM d1_migrations ORDER BY id'))
      return this.applied === null
        ? { code: 1, stdout: '', stderr: 'no such table' }
        : ok(JSON.stringify([{ results: this.applied.map((name) => ({ name })), success: true }]))
    if (args[0] === 'd1' && args[1] === 'migrations' && args[2] === 'list')
      return ok(
        this.unapplied.length
          ? `Migrations to be applied:\n${this.unapplied.map((m) => `│ ${m} │`).join('\n')}`
          : '✅ No migrations to apply!',
      )
    if (args[0] === 'd1' && args[1] === 'migrations') {
      this.migrations++
      if (this.applied !== null) this.applied = [...this.applied, ...this.unapplied]
      this.unapplied = []
      return ok()
    }
    if (args[0] === 'deploy') {
      const content = args[2].includes('content')
      this.deployed.push(content ? 'content' : 'api')
      this.workers.add(content ? 'pages-content' : 'pages')
      return ok()
    }
    if (args[0] === 'deployments' && args[1] === 'list')
      return this.workers.has(args[3]) ? ok('[]') : { code: 1, stdout: '', stderr: 'not found' }
    if (args[0] === 'secret' && args[1] === 'list')
      return ok(JSON.stringify([...this.secrets.keys()].map((name) => ({ name, type: 'secret_text' }))))
    if (args[0] === 'secret' && args[1] === 'put') {
      if (stdin === undefined) throw new Error('秘密は標準入力で渡す')
      this.secretValues.push(stdin)
      this.secrets.set(args[2], stdin)
      return ok(`✨ Success! Uploaded secret ${args[2]}`)
    }
    throw new Error(`知らない命令: ${a}`)
  }

  /** 秘密の値が、ログ・ファイル（状態・設定）に1つも出ていないこと。 */
  expectNoLeak() {
    const all = [...this.log, ...this.files.values()].join('\n')
    for (const v of this.secretValues) expect(all).not.toContain(v)
  }
}
