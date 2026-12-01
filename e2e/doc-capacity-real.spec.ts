import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'

// T2b-17（SPEC v08 2f 章 F14）: 文書の構造の数の知らせ。本物の Worker（本物の部屋・D1）の前で中継して、
// (1) 部屋の知らせ `capacity: near` を差し込む（編集の人には「もうすぐいっぱい」、閲覧の人には出ない）、
// (2) 合図のあとの最初の更新を部屋へ渡さず「いっぱい」で断る（打った字は「保存できなかった文字」に残る）、
// (3) 「複製して続ける」で、書ける写しが開く（中身は同じ）。
// 部屋が文書の構造を数えて知らせること・複製の先で構造の数が減ることは、部屋のテスト（room-editor.test.ts の T2b-17）。
// 写真: 環境変数 DOC_CAPACITY_SHOTS（置き場のフォルダ）があれば撮る。

const shots = process.env.DOC_CAPACITY_SHOTS
const body = (page: Page) => page.getByRole('textbox', { name: /^本文/ })

/** 部屋の前の中継。`inject` で部屋からの知らせを差し込み、`refuseNext` で次の更新を断る。 */
async function relay(page: Page) {
  const state = { inject: null as ((text: string) => void) | null, refuse: false, refused: 0 }
  await page.routeWebSocket(/\/room\?/, (ws) => {
    const server = ws.connectToServer()
    state.inject = (text) => ws.send(text)
    ws.onMessage((message) => {
      if (
        state.refuse &&
        typeof message !== 'string' &&
        new Uint8Array(message)[0] === 0 &&
        new Uint8Array(message)[1] === 2
      ) {
        state.refuse = false
        state.refused++
        ws.send(`__YPS:${JSON.stringify({ type: 'write-rejected', reason: 'too-many-parts' })}`)
        return
      }
      server.send(message)
    })
    server.onMessage((message) => ws.send(message))
  })
  return state
}

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
  }
  for (const s of sides) await s.context.close()
}

test('F14: near shows to an editor (not to a viewer); a full refusal keeps the text; “duplicate and continue” opens a writable copy', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME)
  const made = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title: '満杯の文書の試し' })
  const id = made.json.id
  // 閲覧の人は、共有の前に1度ログインしておく（共有は、ログインしたことのある人にだけ）。
  const haruka = await signIn(browser, HARUKA)
  await share(ume.page, id, HARUKA, 'viewer')

  const mine = await relay(ume.page)
  await ume.page.goto(`${REAL}/d/${id}`)
  await expect(body(ume.page)).toBeVisible()
  await body(ume.page).click()
  await ume.page.keyboard.type('残したい本文')
  await expect(ume.page.getByText('保存済み')).toBeVisible()
  const theirs = await relay(haruka.page)
  await haruka.page.goto(`${REAL}/d/${id}`)
  await expect(haruka.page.getByText('残したい本文')).toBeVisible()

  // 8 割: 編集の人（持ち主）には「もうすぐいっぱい」。閲覧の人には出ない。
  await expect.poll(() => mine.inject !== null && theirs.inject !== null).toBe(true)
  const near = `__YPS:${JSON.stringify({ type: 'capacity', level: 'near' })}`
  mine.inject!(near)
  theirs.inject!(near)
  const nearNotice = ume.page.getByRole('status', { name: 'この文書はもうすぐいっぱいです' })
  await expect(nearNotice).toBeVisible()
  await expect(nearNotice).toContainText('複製に写らないもの')
  await expect(nearNotice.getByRole('button', { name: '軽くする' })).toHaveCount(0)
  await expect(nearNotice.getByRole('button', { name: '複製して続ける' })).toBeVisible()
  if (shots) await ume.page.screenshot({ path: `${shots}/T2b-17_01_もうすぐいっぱい.png` })
  if (shots) {
    const theme = await ume.page.evaluate(() => document.documentElement.getAttribute('data-theme'))
    await ume.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${shots}/T2b-17_02_もうすぐいっぱい_暗い画面.png` })
    await ume.page.evaluate((t) => {
      if (t === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', t)
    }, theme)
  }
  // 閲覧の人の画面に、知らせは出ない（同じ知らせが届いている）。
  await haruka.page.waitForTimeout(500)
  await expect(haruka.page.getByRole('status', { name: 'この文書はもうすぐいっぱいです' })).toHaveCount(0)
  if (shots) await haruka.page.screenshot({ path: `${shots}/T2b-17_03_閲覧の人には出ない.png` })
  await nearNotice.getByRole('button', { name: '閉じる' }).click()
  await expect(nearNotice).toHaveCount(0)

  // いっぱい: 打った字の更新を「いっぱい」で断る。字は黙って消えず、「保存できなかった文字」に残る。
  mine.refuse = true
  await body(ume.page).click()
  await ume.page.keyboard.press('End')
  // 1回の更新で送る（中継は最初の1通だけを断る。1字ずつ打つと、断られた後の字は、つなぎ直した部屋に入る）。
  await ume.page.keyboard.insertText('入らない字')
  await expect.poll(() => mine.refused).toBe(1)
  const full = ume.page.getByRole('alert', { name: 'この文書はいっぱいです' })
  await expect(full).toBeVisible()
  const kept = ume.page.getByRole('textbox', { name: '保存できなかった文字' })
  await expect(kept).toBeVisible()
  await expect(kept).toHaveValue(/入らない字/)
  // つなぎ直し終わると、本文は部屋の中身に戻る（断られた字は入っていない）。
  await expect(body(ume.page)).toHaveText('残したい本文')
  if (shots) await ume.page.screenshot({ path: `${shots}/T2b-17_04_いっぱい.png`, fullPage: true })

  // 複製して続ける: 別の ID の /d/ が開き、中身は同じで、書ける。
  await full.getByRole('button', { name: '複製して続ける' }).click()
  await expect(ume.page).not.toHaveURL(new RegExp(`/d/${id}$`))
  await expect(ume.page).toHaveURL(/\/d\/[A-Za-z0-9-]+$/)
  await expect(body(ume.page)).toContainText('残したい本文')
  await expect(ume.page.getByRole('alert', { name: 'この文書はいっぱいです' })).toHaveCount(0)
  await body(ume.page).click()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type('写しで続ける')
  await expect(ume.page.getByText('保存済み')).toBeVisible()
  await expect(body(ume.page)).toContainText('写しで続ける')
  await done(ume, haruka)
})
