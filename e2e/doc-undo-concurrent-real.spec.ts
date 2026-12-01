// TL-6b（B3 の調べ。SPEC v07 5.5 の L12 (a)）: 文書の本文でも、「2人が同じ範囲を同時に置き換え、続けて取り消す」と、
// 前の文が2つになるか。本物の Worker（本物の部屋・D1。2つ目のサーバー）に、2人（うめ・はるか）でつなぎ、両方の画面の
// WebSocket の各通に、ばらばらの遅れ（30〜250 ms。向きごとに順は守る）を足す（TL-6 の確かめと同じ網）。
// 2人とも本文を全部選び、同時に別の文で置き換え（2人の文がそろう＝両方残る。ここまでは期待どおり）、同時に Ctrl+Z を押す。
//
// 結果（2026-11-27）: 文書でも起きる。前の文が2つになる（2人の画面と、読み直した3つめの画面は同じ。字は消えない）。
// 原因は Yjs の UndoManager そのもの（packages/editor/src/undo-concurrent-yjs.test.ts。エディター無しで同じことが起きる）。
// 1.0 では直さず、制限の一覧に書く（L12）。下の1本めは、今の振る舞い（前の文が2つ）を固定した見張り。直ったら落ちて知らせる。
// test.fail にしないわけ: test.fail は、途中の別の失敗（開けない、そろわない）まで「期待どおりに落ちた」として隠すため。
// 2本めは比べ: 1人だけが置き換えて取り消すなら、同じ網でも前の文は1つに戻る（網とテストの作りが正しいことの確かめ）。
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'
import { editorText } from './fixtures/doc-api'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const OLD = '前の文です。'
// 置き換える文は、前の文とも互いとも、頭と終わりの字を重ねない。エディターのつなぎ（y-prosemirror）は差分で書くので、
// 共通の頭や終わり（たとえば「。」）は消さずに残し、数え方が崩れるため。
const UME_TEXT = 'うめA'
const HARUKA_TEXT = 'はるかB'
const ROUNDS = 5

/** WebSocket の各通に、ばらばらの遅れ（30〜250 ms。向きごとに順は守る）を足す（TL-6 の確かめと同じ）。 */
async function addDelay(page: Page, min = 30, max = 250) {
  await page.routeWebSocket(/\/room\?/, (ws) => {
    const server = ws.connectToServer()
    let outT = 0
    let inT = 0
    const at = (last: number) => Math.max(Date.now() + min + Math.random() * (max - min), last)
    ws.onMessage((m) => {
      outT = at(outT)
      setTimeout(() => {
        try {
          server.send(m)
        } catch {}
      }, outT - Date.now())
    })
    server.onMessage((m) => {
      inT = at(inT)
      setTimeout(() => {
        try {
          ws.send(m)
        } catch {}
      }, inT - Date.now())
    })
  })
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const count = (text: string, part: string) => text.split(part).length - 1

async function openDoc(side: Side, id: string) {
  await side.page.goto(`${REAL}/d/${id}`)
  await expect(body(side.page)).toBeEditable({ timeout: 20_000 })
}

/** 文書を作り、本文に OLD を入れ、はるかに編集を付けて、2人で開く（遅れの網つき）。 */
async function setup(ume: Side, haruka: Side, title: string) {
  const res = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title })
  expect(res.status).toBe(201)
  const id = res.json.id
  await share(ume.page, id, HARUKA, 'editor')
  await addDelay(ume.page)
  await addDelay(haruka.page)
  await openDoc(ume, id)
  await body(ume.page).focus()
  await ume.page.keyboard.type(OLD)
  await openDoc(haruka, id)
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe(OLD)
  // 取り消しのまとまり（UndoManager の captureTimeout 500 ms）から、最初の打鍵を外す。
  await ume.page.waitForTimeout(1000)
  return id
}

async function selectAll(page: Page) {
  await body(page).focus()
  await page.keyboard.press('ControlOrMeta+a')
}

/** 2人の画面がそろうまで待って、その文を返す。 */
async function settled(ume: Side, haruka: Side) {
  await expect
    .poll(async () => (await editorText(ume.page)) === (await editorText(haruka.page)), { timeout: 10_000 })
    .toBe(true)
  await ume.page.waitForTimeout(800)
  const a = await editorText(ume.page)
  expect(await editorText(haruka.page)).toBe(a)
  return a
}

/** 部屋の中身: 3つめの画面（遅れ無し）で開き直して読む。 */
async function fromRoom(ume: Side, id: string) {
  const page = await ume.context.newPage()
  await page.goto(`${REAL}/d/${id}`)
  await expect(body(page)).toBeEditable({ timeout: 20_000 })
  await page.waitForTimeout(500)
  const t = await editorText(page)
  await page.close()
  return t
}

test('B3 の見張り: 2人が同時に本文を置き換え、同時に取り消すと、前の文が2つになる（Yjs の振る舞い。直ったら落ちる）', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const rows: { round: number; replaced: string; undone: string; room: string }[] = []
  for (let round = 1; round <= ROUNDS; round++) {
    const id = await setup(ume, haruka, `TL-6b 取り消し ${round}`)
    await selectAll(ume.page)
    await selectAll(haruka.page)
    await Promise.all([ume.page.keyboard.insertText(UME_TEXT), haruka.page.keyboard.insertText(HARUKA_TEXT)])
    const replaced = await settled(ume, haruka)
    // 置き換えは、両方の文が残り、前の文は消える（期待どおり）。
    expect(count(replaced, UME_TEXT)).toBe(1)
    expect(count(replaced, HARUKA_TEXT)).toBe(1)
    expect(count(replaced, OLD)).toBe(0)
    await ume.page.waitForTimeout(700)
    await Promise.all([ume.page.keyboard.press('ControlOrMeta+z'), haruka.page.keyboard.press('ControlOrMeta+z')])
    const undone = await settled(ume, haruka)
    const room = await fromRoom(ume, id)
    rows.push({ round, replaced, undone, room })
    console.log('TL6B', JSON.stringify(rows.at(-1)))
    // 2人の画面と部屋は同じ（食い違いは無い）。2人の文は取り消しで消える。
    expect(room).toBe(undone)
    expect(count(undone, UME_TEXT)).toBe(0)
    expect(count(undone, HARUKA_TEXT)).toBe(0)
    await ume.page.unrouteAll({ behavior: 'ignoreErrors' })
    await haruka.page.unrouteAll({ behavior: 'ignoreErrors' })
  }
  expect(ume.problems).toEqual([])
  expect(haruka.problems).toEqual([])
  await ume.context.close()
  await haruka.context.close()
  // B3（今の振る舞い）: どの回も、本文の全体が「前の文＋前の文」とちょうど同じ（ほかの字は交ざらない）。
  // 直ったら（Yjs の版を上げた、当方で防いだ）ここが落ちて知らせる。そのときは期待を OLD にし、制限の一覧から B3 を外す。
  expect(rows.map((r) => r.undone)).toEqual(Array(ROUNDS).fill(OLD + OLD))
})

test('比べ: 同じ網で、1人だけが置き換えて取り消すと、前の文は1つに戻る', async ({ browser }) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await setup(ume, haruka, 'TL-6b 比べ')
  await selectAll(ume.page)
  await ume.page.keyboard.insertText(UME_TEXT)
  expect(await settled(ume, haruka)).toBe(UME_TEXT)
  await ume.page.waitForTimeout(700)
  await ume.page.keyboard.press('ControlOrMeta+z')
  expect(await settled(ume, haruka)).toBe(OLD)
  expect(await fromRoom(ume, id)).toBe(OLD)
  expect(ume.problems).toEqual([])
  expect(haruka.problems).toEqual([])
  await ume.context.close()
  await haruka.context.close()
})
