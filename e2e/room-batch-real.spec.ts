// TY-1（SPEC_room_writes_v02 の 2章、成功の条件 3〜5）: 画面が自分の更新を W（部屋の既定 500 ms）の間まとめて送る形で、
// 本物の Worker（本物の部屋・D1。2つ目のサーバー）に通す。
// - 4: 打ってすぐ押す操作（版を保存・複製）が、直前に打った字を含む。メンションの知らせが、打ってすぐでも1回めで届く（2回めの
//   6 秒より前）。
// - 5: 切れている間に 300 字打ってつなぎ直すと、送り直しは 5 通以下で、相手の画面に全部そろう。
// - 2人が同時に打っても、両方の画面がそろい、2人の字がちょうど1回ずつある（TZ: 空の段落の同時入力の字の増減の直し）。
import { type CDPSession, expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'
import { editorText } from './fixtures/doc-api'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

async function newDoc(side: Side, title: string) {
  const res = await api<{ id: string }>(side.page, 'POST', '/api/artifacts', { kind: 'doc', title })
  expect(res.status).toBe(201)
  return res.json.id
}

async function openDoc(side: Side, id: string) {
  await side.page.goto(`${REAL}/d/${id}`)
  await expect(body(side.page)).toBeEditable({ timeout: 20_000 })
  await body(side.page).focus()
}

/** 部屋へ送った本文の更新（種類 0、update）の数を数える。 */
function countUpdates(page: Page) {
  const seen = { updates: 0 }
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/room')) return
    ws.on('framesent', (frame) => {
      const p = frame.payload
      if (typeof p !== 'string' && p[0] === 0 && p[1] === 2) seen.updates++
    })
  })
  return seen
}

test('typing and at once saving a version, or duplicating, keeps the last characters typed', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await newDoc(ume, '打ってすぐ保存')
  await openDoc(ume, id)
  await ume.page.keyboard.type('はじめの文。')
  await ume.page.waitForTimeout(1500)
  await ume.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await ume.page.getByRole('menuitem', { name: '版の履歴' }).click()
  const panel = ume.page.getByRole('complementary', { name: '版の履歴' })
  await expect(panel.getByRole('button', { name: '版を保存' })).toBeVisible()
  // 打って、W（500 ms）を待たずに押す。
  await body(ume.page).focus()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type('直後の字XYZ', { delay: 20 })
  await panel.getByRole('button', { name: '版を保存' }).click()
  await expect(ume.page.getByText(/版 \d+ を保存しました|保存しました/).first()).toBeVisible()
  const list = await api<{ items: { versionNo: number }[] }>(ume.page, 'GET', `/api/artifacts/${id}/versions`)
  const latest = Math.max(...list.json.items.map((v) => v.versionNo))
  const saved = await api(ume.page, 'GET', `/api/artifacts/${id}/versions/${latest}`)
  expect(JSON.stringify(saved.json)).toContain('直後の字XYZ')

  // 複製（上の帯の、題のメニュー）: 打ってすぐ。
  await body(ume.page).focus()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type('複製の直前QQ', { delay: 20 })
  await ume.page.getByRole('button', { name: '打ってすぐ保存（題のメニュー）' }).click()
  await ume.page.getByRole('menuitem', { name: '複製する' }).click()
  await expect(ume.page.getByText(/を複製しました/)).toBeVisible()
  const all = await api<{ items: { id: string; title: string }[] }>(ume.page, 'GET', '/api/artifacts?limit=100')
  const copy = all.json.items.find((i) => i.id !== id && i.title.includes('打ってすぐ保存'))
  expect(copy).toBeTruthy()
  await ume.page.goto(`${REAL}/d/${copy?.id}`)
  await expect.poll(() => editorText(ume.page), { timeout: 15_000 }).toContain('複製の直前QQ')
  await ume.context.close()
})

test('a mention typed and picked at once is notified on the first try (before the 6 s retry)', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await newDoc(ume, 'メンションすぐ')
  await share(ume.page, id, HARUKA, 'commenter')
  await openDoc(ume, id)
  await ume.page.keyboard.type('お願い @は')
  const menu = ume.page.getByRole('listbox', { name: 'メンション・日付' })
  await expect(menu.getByRole('option', { name: /はるか/ })).toHaveAttribute('aria-selected', 'true')
  // はるか の知らせは、前のテスト（同じ人）の分も残る。選ぶ前の数からの増えで見る。
  const notices = async () => {
    const res = await api<{ items: { type: string }[] }>(haruka.page, 'GET', '/api/notifications')
    return res.json.items.filter((n) => n.type === 'mention.body').length
  }
  const before = await notices()
  const picked = Date.now()
  await ume.page.keyboard.press('Enter')
  await expect.poll(async () => (await notices()) - before, { timeout: 5_500, intervals: [200] }).toBe(1)
  expect(Date.now() - picked).toBeLessThan(6000)
  await ume.context.close()
  await haruka.context.close()
})

test('300 characters typed while cut off are resent in at most 5 updates on reconnect, and the other screen has them all', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await newDoc(ume, '切れている間に打つ')
  await share(ume.page, id, HARUKA, 'editor')
  await openDoc(ume, id)
  await openDoc(haruka, id)
  await ume.page.keyboard.type('つながっている間。')
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toContain('つながっている間。')
  const sent = countUpdates(ume.page)
  // 切る（WebSocket も止まる）。打つ。つなぐ。
  const cdp: CDPSession = await ume.context.newCDPSession(ume.page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  await ume.context.setOffline(true)
  await ume.page.waitForTimeout(1000)
  const chunk = 'abcdefghij'.repeat(30)
  await body(ume.page).focus()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type(chunk, { delay: 5 })
  await ume.page.waitForTimeout(500)
  const before = sent.updates
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  await ume.context.setOffline(false)
  await expect.poll(() => editorText(haruka.page), { timeout: 30_000 }).toContain(chunk)
  await ume.page.waitForTimeout(1000)
  expect(sent.updates - before).toBeLessThanOrEqual(5)
  expect(await editorText(ume.page)).toBe(await editorText(haruka.page))
  await ume.context.close()
  await haruka.context.close()
})

test('two people typing at the same time end up with the same text on both screens, each character exactly once', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await newDoc(ume, '同時に打つ')
  await share(ume.page, id, HARUKA, 'editor')
  await openDoc(ume, id)
  await ume.page.keyboard.type('一行め')
  await ume.page.keyboard.press('Enter')
  await openDoc(haruka, id)
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toContain('一行め')
  await body(haruka.page).focus()
  await haruka.page.keyboard.press('ControlOrMeta+a')
  await haruka.page.keyboard.press('ArrowRight')
  await Promise.all([
    ume.page.keyboard.type('umeumeumeumeumeumeumeume', { delay: 60 }),
    haruka.page.keyboard.type('HARUKAHARUKAHARUKA', { delay: 80 }),
  ])
  await expect
    .poll(async () => (await editorText(ume.page)) === (await editorText(haruka.page)), { timeout: 10_000 })
    .toBe(true)
  // 同じ空の段落に同時に打つと、字が増える・落ちることがあった（W=0 でも、通に遅れがあると毎回。2026-12-09 の TZ）。
  // 空の段落に空の Y.XmlText を1つ入れて直した（patches/tiptap-y-tiptap-3.3.1.patch。単体は
  // packages/editor/test/concurrent-typing.test.ts）。2行めは、2人の字をちょうど1回ずつ持つ。
  const text = await editorText(ume.page)
  const sorted = (s: string) => [...s].sort().join('')
  expect(sorted(text.split('\n')[1] ?? '')).toBe(sorted('umeumeumeumeumeumeumeumeHARUKAHARUKAHARUKA'))
  await ume.context.close()
  await haruka.context.close()
})
