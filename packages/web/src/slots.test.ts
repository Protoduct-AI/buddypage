import { describe, expect, test } from 'bun:test'

// 画面の差し込み口の決まり（TO-1b。docs/SLOTS.md の 8.2）。毎回、別に読み直した実体で確かめる
// （画面の実体の差し込み口には渡さない）。
async function fresh() {
  return (await import(`./slots.ts?fresh=${Math.random()}`)) as typeof import('./slots')
}
const slot = (provider: string) => ({
  provider,
  load: async () => ({ isSignedIn: true, signIn: async () => {}, signOut: async () => {} }),
})

describe('画面の差し込み口', () => {
  test('何も渡さなければ、差し込みは無い（Access だけ）', async () => {
    const s = await fresh()
    expect(s.webSlots().login).toBeUndefined()
  })

  test('1回だけ渡せる。2回目は投げる', async () => {
    const s = await fresh()
    s.installWebSlots({ login: slot('example') })
    expect(() => s.installWebSlots({ login: slot('other') })).toThrow(/already installed/)
    expect(s.webSlots().login?.provider).toBe('example')
  })

  test('最初に読んだら閉じる。後から渡すと投げる（何も無いまま読んだ後も）', async () => {
    const s = await fresh()
    expect(s.webSlots().login).toBeUndefined()
    expect(() => s.installWebSlots({ login: slot('example') })).toThrow(/closed/)
    expect(s.webSlots().login).toBeUndefined()
  })

  test("'access' は置き換えられない。名前の形がおかしい・load が無いものは断る", async () => {
    for (const bad of [slot('access'), slot(''), slot('Example'), slot('a b'), { provider: 'x' }]) {
      const s = await fresh()
      expect(() => s.installWebSlots({ login: bad as never })).toThrow(/web login slot/)
    }
  })

  test('渡した後に、元の物を書き換えても、差し込みは変わらない', async () => {
    const s = await fresh()
    const original = slot('example')
    s.installWebSlots({ login: original })
    ;(original as { provider: string }).provider = 'access'
    const got = s.webSlots().login
    expect(got?.provider).toBe('example')
    expect(Object.isFrozen(got)).toBe(true)
  })

  test('links: 何も渡さなければ無い（OSS 版は外へのリンクを持たない）。settings が無いものは断る。渡したものは凍る', async () => {
    expect((await fresh()).webSlots().links).toBeUndefined()
    const bad = await fresh()
    expect(() => bad.installWebSlots({ links: {} as never })).toThrow(/web links slot/)
    const s = await fresh()
    s.installWebSlots({ links: { settings: () => null } })
    const got = s.webSlots().links
    expect(typeof got?.settings).toBe('function')
    expect(Object.isFrozen(got)).toBe(true)
  })
})
