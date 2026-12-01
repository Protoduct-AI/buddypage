import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acquire, DEFAULT_QUEUE, readOwner, release, spawnGroup, tryAcquire, withLock } from './test-browser'

// TB-0（SPEC v08 の 2e 章の E3）: 全体のブラウザーのテストは、この機械で同時に1つだけ。

let work = ''
beforeAll(() => {
  work = mkdtempSync(join('/tmp', 'tb0-lock-'))
})
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})
const queue = (name: string) => join(work, name)
const quiet = { intervalMs: 20, log: () => {} }

describe('順番待ちの札', () => {
  test('既定の置き場と札の形は決まっている（どの作業の場所の回も、お互いを待つ）', () => {
    expect(DEFAULT_QUEUE).toBe('/tmp/buddypage-browser-queue')
    const dir = queue('tf2')
    // TF-2 の作りが書く札（1行目に pid、2行目に何をしているか）。
    mkdirSync(dir)
    writeFileSync(join(dir, 'owner'), `${process.ppid}\n/elsewhere playwright test\n`)
    expect(readOwner(dir)).toEqual({ pid: process.ppid, what: '/elsewhere playwright test' })
    expect(tryAcquire(dir)).toBe(false)
    rmSync(dir, { recursive: true })
    // こちらが書く札も、同じ形。
    expect(tryAcquire(dir, { pid: process.pid, what: 'here' })).toBe(true)
    expect(readOwner(dir)).toEqual({ pid: process.pid, what: 'here' })
    release(dir)
  })

  test('1つが持っている間、ほかは取れない。外すと取れる。ほかの持ち主の札は外さない', () => {
    const dir = queue('a')
    expect(tryAcquire(dir)).toBe(true)
    expect(tryAcquire(dir)).toBe(false)
    release(dir, process.pid + 1)
    expect(existsSync(dir)).toBe(true)
    release(dir)
    expect(existsSync(dir)).toBe(false)
  })

  test('持ち主が動いていない札は、残りとして外して取る', () => {
    const dir = queue('dead')
    const dead = Bun.spawnSync(['true']).pid
    mkdirSync(dir)
    writeFileSync(join(dir, 'owner'), `${dead}\nold\n`)
    expect(tryAcquire(dir)).toBe(true)
    expect(readOwner(dir)?.pid).toBe(process.pid)
    release(dir)
  })

  test('owner の無い札は、作ったばかりなら外さない。古ければ（作った直後に落ちた回）外して取る（レビューの軽1）', () => {
    const dir = queue('orphan')
    mkdirSync(dir)
    expect(tryAcquire(dir)).toBe(false)
    const old = new Date(Date.now() - 120_000)
    utimesSync(dir, old, old)
    expect(tryAcquire(dir)).toBe(true)
    release(dir)
  })

  test('待つ上限を越えたら、待たずに失敗にする（持ち主が生きたまま固まった場合も）', async () => {
    const dir = queue('stuck')
    mkdirSync(dir)
    writeFileSync(join(dir, 'owner'), `${process.ppid}\nstuck\n`)
    await expect(acquire(dir, { ...quiet, maxWaitMs: 100 })).rejects.toThrow(/待っても空かない/)
    rmSync(dir, { recursive: true })
  })

  test('待つ: 前の回が外したら、次が取る。2つは重ならない。待つ間は持ち主を出す', async () => {
    const dir = queue('turns')
    const order: string[] = []
    const lines: string[] = []
    const first = withLock(
      dir,
      async () => {
        order.push('1 start')
        await Bun.sleep(300)
        order.push('1 end')
      },
      quiet,
    )
    await Bun.sleep(30)
    const second = withLock(
      dir,
      async () => {
        order.push('2 start')
      },
      { ...quiet, log: (line) => lines.push(line) },
    )
    await Promise.all([first, second])
    expect(order).toEqual(['1 start', '1 end', '2 start'])
    expect(lines[0]).toContain(`持ち主 pid ${process.pid}`)
    expect(existsSync(dir)).toBe(false)
  })

  test('中で落ちても、必ず外す。子が残っていれば、終わるまで外さない', async () => {
    const dir = queue('throw')
    await expect(
      withLock(
        dir,
        async (spawn) => {
          spawn(['sleep', '0.4'], work)
          throw new Error('boom')
        },
        quiet,
      ),
    ).rejects.toThrow('boom')
    expect(existsSync(dir)).toBe(false)
  })

  // レビューの中1: 親だけに止める合図が届いても、子（組む・playwright）が残っている間は、札を外さない。
  test('止められたら、合図を子に渡し、子が全部終わってから札を外す（合図を無視する子は SIGKILL で止める）', async () => {
    const dir = queue('signal')
    const exits: number[] = []
    const run = withLock(
      dir,
      async (spawn) => {
        // TERM を無視する子。
        // INT も TERM も無視する子（組ごと SIGKILL で止まる）。孫も立てる。
        const child = spawn(
          [
            'sh',
            '-c',
            `trap "" INT TERM; (trap "" INT TERM; sleep 30) & echo $! > ${join(work, 'grandchild.pid')}; sleep 5`,
          ],
          work,
        )
        await Bun.sleep(100)
        process.emit('SIGTERM', 'SIGTERM')
        await Bun.sleep(100)
        // 子はまだ動いている → 札は残る。
        expect(existsSync(dir)).toBe(true)
        await child.exited
        return 0
      },
      { ...quiet, killAfterMs: 500, exit: (code) => exits.push(code) },
    )
    await run
    expect(exits).toEqual([143])
    expect(existsSync(dir)).toBe(false)
    // 孫（sleep 30）も残っていない。
    await Bun.sleep(200)
    const grandchild = Number(readFileSync(join(work, 'grandchild.pid'), 'utf8'))
    expect(grandchild).toBeGreaterThan(0)
    expect(() => process.kill(grandchild, 0)).toThrow()
  })

  // レビューの気づき2: 持ち主が SIGKILL で消えても、子の組が残っている間は外さない。
  test('持ち主が消えても、札に書いた子の組がまだ動いていれば、残りとみなさない', async () => {
    const dir = queue('orphan-children')
    const dead = Bun.spawnSync(['true']).pid
    mkdirSync(dir)
    writeFileSync(join(dir, 'owner'), `${dead}\nkilled parent\n`)
    // 子を自分の組で立てる（本物と同じ作り）。
    const group = spawnGroup(['sleep', '5'], work)
    writeFileSync(join(dir, 'groups'), `${group.pid}\n`)
    expect(tryAcquire(dir)).toBe(false)
    group.killGroup('SIGKILL')
    await group.exited
    expect(tryAcquire(dir)).toBe(true)
    release(dir)
  })

  test('取った札には、立てた子の組が書かれる', async () => {
    const dir = queue('groups-written')
    await withLock(
      dir,
      async (spawn) => {
        const child = spawn(['true'], work)
        await child.exited
        expect(readFileSync(join(dir, 'groups'), 'utf8').trim()).toBe(String(child.pid))
      },
      quiet,
    )
    expect(existsSync(dir)).toBe(false)
  })
})
