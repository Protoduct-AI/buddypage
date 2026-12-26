// 画面の言語をメールの言語として伝える（SPEC_i18n_v01 4.5 M2、9.4）。
import { expect, test } from 'bun:test'
import { TOLD_KEY, tellMailLocale } from './mail-locale'

function memory(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map }
}

test('sends once per language change, then only when the language changes again', async () => {
  const storage = memory()
  const sent: unknown[] = []
  const put = async (body: unknown) => void sent.push(body)
  const me = async () => 'u-1'
  expect(await tellMailLocale({ locale: 'fr', path: '/', put, me, storage })).toBe(true)
  expect(storage.map.get(TOLD_KEY)).toBe('u-1:fr')
  expect(await tellMailLocale({ locale: 'fr', path: '/', put, me, storage })).toBe(false)
  expect(await tellMailLocale({ locale: 'ko', path: '/settings', put, me, storage })).toBe(true)
  expect(sent).toEqual([{ locale: 'fr' }, { locale: 'ko' }])
})

test('a failure shows nothing and leaves no mark, so the next start tries again', async () => {
  const storage = memory({ [TOLD_KEY]: 'u-1:ja' })
  const me = async () => 'u-1'
  const failing = async () => {
    throw new Error('offline')
  }
  expect(await tellMailLocale({ locale: 'de', path: '/', put: failing, me, storage })).toBe(false)
  expect(storage.map.get(TOLD_KEY)).toBe('u-1:ja')
  const sent: unknown[] = []
  expect(await tellMailLocale({ locale: 'de', path: '/', put: async (b) => void sent.push(b), me, storage })).toBe(true)
  expect(sent).toEqual([{ locale: 'de' }])
})

test('public link pages (no sign-in) do not send', async () => {
  const sent: unknown[] = []
  for (const path of ['/s', '/s/abc'])
    expect(await tellMailLocale({ locale: 'en', path, put: async (b) => void sent.push(b), storage: memory() })).toBe(
      false,
    )
  expect(sent).toEqual([])
})

test('another person signing in on the same device with the same language still sends (the mark is per person)', async () => {
  const storage = memory()
  const sent: unknown[] = []
  const put = async (body: unknown) => void sent.push(body)
  expect(await tellMailLocale({ locale: 'fr', path: '/', put, me: async () => 'u-1', storage })).toBe(true)
  expect(await tellMailLocale({ locale: 'fr', path: '/', put, me: async () => 'u-2', storage })).toBe(true)
  expect(await tellMailLocale({ locale: 'fr', path: '/', put, me: async () => 'u-2', storage })).toBe(false)
  expect(storage.map.get(TOLD_KEY)).toBe('u-2:fr')
  expect(sent).toEqual([{ locale: 'fr' }, { locale: 'fr' }])
})

test('not signed in (no id from /api/me): sends nothing and leaves no mark', async () => {
  const storage = memory()
  const sent: unknown[] = []
  expect(
    await tellMailLocale({
      locale: 'de',
      path: '/',
      put: async (b) => void sent.push(b),
      me: async () => undefined,
      storage,
    }),
  ).toBe(false)
  expect(storage.map.size).toBe(0)
  expect(sent).toEqual([])
})
