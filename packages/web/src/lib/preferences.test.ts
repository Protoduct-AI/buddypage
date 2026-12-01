// その人の画面の設定の置き場（波2の小さな直し 2。レビューの気づき1: 遅れた /api/me の答えが、保存したばかりの値を戻さない）。
import { afterEach, expect, test } from 'bun:test'
import { loadPreferences, preferencesTicket, resetPreferences, savePreferences, seedPreferences } from './preferences'

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  resetPreferences()
})

test('an /api/me answer asked for before a save does not undo the saved value; a later answer is used', async () => {
  resetPreferences()
  let releaseMe = () => {}
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/api/me') {
      // 左のメニューの読み: 保存より前に頼み、保存の後に届く（中身は保存の前の値）。
      await new Promise<void>((resolve) => {
        releaseMe = resolve
      })
      return Response.json({ user: {}, preferences: { toolbarLabels: false } })
    }
    if (path === '/api/me/preferences' && init?.method === 'PATCH') {
      return Response.json({ preferences: { toolbarLabels: true } })
    }
    return Response.json({}, { status: 404 })
  }) as typeof fetch
  const late = loadPreferences()
  await Promise.resolve()
  expect((await savePreferences({ toolbarLabels: true })).toolbarLabels).toBe(true)
  releaseMe()
  expect((await late).toolbarLabels).toBe(true)

  // 保存の後に頼んだ答えは入る。
  const ticket = preferencesTicket()
  seedPreferences({ toolbarLabels: false }, ticket)
  globalThis.fetch = (async () => Response.json({ user: {} })) as unknown as typeof fetch
  expect((await loadPreferences()).toolbarLabels).toBe(false)
})
