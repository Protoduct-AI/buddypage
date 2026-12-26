// T3a-5: 2人が同じボードを同時に描く（本物の部屋。SPEC v06 3章の T3a-5 の判定、3a 章 R4・R14）。
// 部屋の中身は、各画面の WebSocket のやりとりから組み立て直して比べる（fixtures/board.ts）。画面に出たかは、描く部品の
// 絵（canvas）の点で見る。Chromium と Firefox で回す（playwright.config.ts）。
import { expect, test } from '@playwright/test'
import {
  boardRegion,
  createBoard,
  drag,
  drawNote,
  drawRect,
  focusCanvas,
  HARUKA,
  inkAt,
  inkCount,
  inkOnElement,
  openBoard,
  REAL,
  type Side,
  share,
  shape,
  signIn,
  UME,
} from './fixtures/board'
import { DEFAULT_DELAY, type Delay } from './fixtures/delay'
import { syncUpdateOf, updateEntries, updatesMention } from '../packages/web/src/board/room-watch'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

async function pair(browser: import('@playwright/test').Browser, opts: { delay?: Delay } = {}) {
  const haruka = await signIn(browser, HARUKA, undefined, opts)
  const ume = await signIn(browser, UME, undefined, opts)
  const id = await createBoard(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openBoard(ume, id)
  await openBoard(haruka, id)
  return { ume, haruka, id }
}

type BoardEl = ReturnType<ReturnType<Side['room']>['elements']>[number]
const live = (side: Side) => side.room().elements()
/** 2人の部屋の中身（位置と文字）が同じか。毎回、両方を読み直す（`toBe` の引数は1回しか読まれないため）。 */
const same = (a: Side, b: Side) => JSON.stringify(shape(live(a))) === JSON.stringify(shape(live(b)))

/** 要素の左の辺の真ん中（画面の点）。そこを押すと、塗りの無い四角も選べる。 */
async function edgeOf(side: Side, el: { x: number; y: number; height: number }) {
  const box = await side.page.locator('canvas.excalidraw__canvas.static').boundingBox()
  if (!box) throw new Error('no canvas')
  return { x: box.x + el.x, y: box.y + el.y + el.height / 2 }
}
/** 要素の真ん中（画面の点）。 */
async function centerOf(side: Side, el: { x: number; y: number; width: number; height: number }) {
  const box = await side.page.locator('canvas.excalidraw__canvas.static').boundingBox()
  if (!box) throw new Error('no canvas')
  return { x: box.x + el.x + el.width / 2, y: box.y + el.y + el.height / 2 }
}
const byType = (side: Side, type: string) => live(side).filter((e) => e.type === type)

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
    expect(s.skipped(), 'frames the test could not read').toBe(0)
  }
  for (const s of sides) await s.context.close()
}

test('draw, move, delete and type reach the other person, and both end the same', async ({ browser }) => {
  const { ume, haruka } = await pair(browser)

  // うめ が四角を描く → はるか の部屋と画面に出る。
  await drawRect(ume.page, { x: 300, y: 250 }, { x: 460, y: 350 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(1)
  // 画面は自分の更新を W（部屋の既定 500 ms）の間まとめて送る（TY-1）。描き始めの1通はすぐ、描き終わりの大きさは W の後に
  // 届く。描き終わりの大きさになってから読む。
  await expect
    .poll(
      () => (byType(haruka, 'rectangle')[0]?.width ?? 0) > 100 && (byType(haruka, 'rectangle')[0]?.height ?? 0) > 60,
    )
    .toBe(true)
  const first = byType(haruka, 'rectangle')[0]!
  await expect.poll(() => inkOnElement(haruka.page, first)).toBe(true)

  // うめ が四角を動かす（線をつかむ）→ はるか の画面でも動く。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('v')
  const edge = await edgeOf(ume, first)
  await drag(ume.page, edge, { x: edge.x + 300, y: edge.y + 100 })
  await expect.poll(() => Math.round(byType(haruka, 'rectangle')[0]?.x ?? 0)).toBe(Math.round(first.x + 300))
  const moved = byType(haruka, 'rectangle')[0]!
  await expect.poll(() => inkOnElement(haruka.page, moved)).toBe(true)
  await expect.poll(() => inkOnElement(haruka.page, first)).toBe(false)

  // はるか が文字を打つ → うめ に出る。
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('t')
  await haruka.page.mouse.click(300, 600)
  await haruka.page.keyboard.type('こんにちは Board')
  await haruka.page.keyboard.press('Escape')
  await expect.poll(() => byType(ume, 'text')[0]?.text).toBe('こんにちは Board')

  // うめ が四角を消す → はるか の部屋でも消える。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('v')
  const at = await edgeOf(ume, moved)
  await ume.page.mouse.click(at.x, at.y)
  await ume.page.keyboard.press('Delete')
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(0)
  await expect.poll(() => inkOnElement(haruka.page, moved)).toBe(false)

  // 2人の部屋の中身が同じ。
  await expect.poll(() => same(ume, haruka)).toBe(true)
  await done(ume, haruka)
})

test('a person who opens a board that already has content sees it, and both keep drawing', async ({ browser }) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openBoard(ume, id)
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '先にあった付箋')
  await drawRect(ume.page, { x: 600, y: 250 }, { x: 700, y: 330 })
  await expect.poll(() => live(ume).length).toBe(3)
  // 後から開く（Excalidraw が場面を用意し終えてから、部屋の中身を入れる。先に入れると、空に戻されていた）。
  await openBoard(haruka, id)
  await expect.poll(() => live(haruka).length).toBe(3)
  await expect.poll(() => inkCount(haruka.page)).toBeGreaterThan(200)
  await drawRect(haruka.page, { x: 300, y: 600 }, { x: 400, y: 700 })
  await expect.poll(() => live(ume).length).toBe(4)
  await expect.poll(() => same(ume, haruka)).toBe(true)
  await done(ume, haruka)
})

async function bothMove(browser: import('@playwright/test').Browser, opts: { delay?: Delay } = {}) {
  const { ume, haruka } = await pair(browser, opts)
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '同じ付箋')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('同じ付箋')
  const before = live(ume)
  const box0 = before.find((e) => e.type === 'rectangle')!
  for (const s of [ume, haruka]) await expect.poll(() => inkOnElement(s.page, box0)).toBe(true)
  const text0 = before.find((e) => e.type === 'text')!
  const offset = { x: text0.x - box0.x, y: text0.y - box0.y }

  // 2人が同時に、同じ付箋を違う向きへ1秒ずつ動かす。
  for (const s of [ume, haruka]) {
    await focusCanvas(s.page)
    await s.page.keyboard.press('v')
  }
  const grab = await edgeOf(ume, box0)
  await Promise.all([
    drag(ume.page, grab, { x: grab.x + 400, y: grab.y }, { steps: 30, stepMs: 30 }),
    drag(haruka.page, grab, { x: grab.x, y: grab.y + 300 }, { steps: 30, stepMs: 30 }),
  ])
  if (opts.delay)
    await haruka.page.waitForTimeout(1000) // 遅れの中継の送りの列が空になるまで
  // 手を離した後の最後の書き込みは、W（部屋の既定 500 ms。TY-1）の後に送られる。その前に、2人が途中の位置で一度「同じ」に
  // なることがある。W より長く待ってから見る。
  else await haruka.page.waitForTimeout(800)
  // 2人の部屋の中身が同じで、両方の画面がその位置に描いている、まで待つ。遅れがあると、途中の位置で一度「同じ」になる
  // （手を離した後の書き込みが、まだ届いていない）。なってから 1秒、部屋の中身が変わらない（往復しない）。
  const settled = async () => {
    if (!same(ume, haruka)) return false
    for (const s of [ume, haruka]) {
      const b = live(s).find((e) => e.type === 'rectangle')
      if (!b || !(await inkOnElement(s.page, b))) return false
    }
    return true
  }
  await expect.poll(settled, { timeout: 10_000 }).toBe(true)
  const end = JSON.stringify(shape(live(ume)))
  await ume.page.waitForTimeout(1000)
  expect(JSON.stringify(shape(live(ume)))).toBe(end)
  expect(same(ume, haruka)).toBe(true)
  // T3b-7c: 部屋の文字の保存の値が、箱からずれた回か（読む口は箱から求めるので、下の確かめはずれない。見るだけ。数は報告に）。
  {
    // 保存の値（配列の並びで後ろの値が勝つ。`@app/ykv`）。
    const raw = new Map<string, BoardEl>()
    for (const item of ume.room().doc.getArray<{ key: string; val: BoardEl }>('elements').toArray())
      raw.set(item.key, item.val)
    const rawText = [...raw.values()].find((e) => e.type === 'text')
    const placed = live(ume).find((e) => e.type === 'text')
    if (
      rawText &&
      placed &&
      (Math.round(rawText.x) !== Math.round(placed.x) || Math.round(rawText.y) !== Math.round(placed.y))
    )
      test.info().annotations.push({
        type: 'T3b-7c stored words off the box',
        description: `stored ${rawText.x},${rawText.y} placed ${placed.x},${placed.y}`,
      })
  }
  for (const s of [ume, haruka]) {
    const els = live(s)
    const box = els.find((e) => e.type === 'rectangle')!
    const text = els.find((e) => e.type === 'text')!
    // 箱と中の文字が、同じ人の動かした値（位置がまざらない）。部屋の読む口（readElements）は、文字の位置を箱から求める
    // （T3b-7c）。
    expect(Math.round(text.x - box.x)).toBe(Math.round(offset.x))
    expect(Math.round(text.y - box.y)).toBe(Math.round(offset.y))
    // どちらか1人の動かし方が、まるごと勝っている（横だけ、か、縦だけ）。
    expect(Math.round(box.x) === Math.round(box0.x) || Math.round(box.y) === Math.round(box0.y)).toBe(true)
    // 画面にも、その位置に描かれている（部屋の中身と画面がそろっている）。
    await expect.poll(() => inkOnElement(s.page, box)).toBe(true)
  }
  await done(ume, haruka)
}

test('both move the same note at the same time: the note does not come apart, and both end the same', async ({
  browser,
}) => bothMove(browser))

// T3a-5b（SPEC v06 R18 の f・g）: 遅れを足す中継つきでも（部屋への通に 30〜250 ms）。
test('T3a-5b, delayed relay: both move the same note at the same time: the note does not come apart, and both end the same', async ({
  browser,
}) => bothMove(browser, { delay: DEFAULT_DELAY }))

// T3b-7c（SPEC v08）: 相手のドラッグの最中に、付箋の文字が初めて届く（元の調べで、文字が箱について行かない・行き過ぎる
// 形の始まり）。はるか の画面への通だけを 400〜500 ms 遅らせ、はるか が箱をつかんで動かしている間に、うめ が文字を打ち終える。
// 終わりに、部屋の読む口（文字の位置は箱から求める）と両方の画面で、文字が箱の中にあり、2人が同じ。
test('T3b-7c: a note’s words arrive while the other person is dragging its box: when they let go, the words sit in the box on both screens and in the room', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA, undefined, { delay: { min: 400, max: 500 } })
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openBoard(ume, id)
  await openBoard(haruka, id)
  // うめ が箱を描く（文字はまだ。打ち始めの空の文字は送らないので、箱だけが先に届く）。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('r')
  await ume.page.mouse.move(300, 250)
  await ume.page.mouse.down()
  await ume.page.mouse.move(480, 370, { steps: 8 })
  await ume.page.mouse.up()
  // 描き終えた大きさの箱（描いている途中の書き込みではなく）。
  await expect.poll(() => Number(byType(ume, 'rectangle')[0]?.height ?? 0)).toBeGreaterThan(100)
  const box0 = byType(ume, 'rectangle')[0]!
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('v')
  // はるか の画面に箱が出たら、すぐにつかんで動かす。その間に、うめ が文字を打ち終える。
  await expect.poll(() => inkOnElement(haruka.page, box0)).toBe(true)
  const grab = await edgeOf(haruka, box0)
  await Promise.all([
    drag(haruka.page, grab, { x: grab.x + 20, y: grab.y + 320 }, { steps: 40, stepMs: 30 }),
    (async () => {
      await ume.page.keyboard.press('Enter')
      await ume.page.keyboard.type('後から届く文字')
      await ume.page.keyboard.press('Escape')
      await ume.page.keyboard.press('Escape')
    })(),
  ])
  await haruka.page.waitForTimeout(1200) // 遅れの中継の送りの列が空になるまで
  const settled = async () => {
    if (!same(ume, haruka) || byType(ume, 'text')[0]?.text !== '後から届く文字') return false
    for (const s of [ume, haruka]) {
      const b = live(s).find((e) => e.type === 'rectangle')
      if (!b || !(await inkOnElement(s.page, b))) return false
    }
    return true
  }
  await expect.poll(settled, { timeout: 15_000 }).toBe(true)
  const raw = new Map<string, BoardEl>()
  for (const item of ume.room().doc.getArray<{ key: string; val: BoardEl }>('elements').toArray())
    raw.set(item.key, item.val)
  for (const s of [ume, haruka]) {
    const box = byType(s, 'rectangle')[0]!
    const text = byType(s, 'text')[0]!
    // 部屋の読む口: 文字は箱の中（まん中そろえ。Excalidraw の置き方）、箱の結びつけに文字が入っている。
    expect(text.x + text.width / 2).toBeCloseTo(box.x + box.width / 2, 0)
    expect(text.y + text.height / 2).toBeCloseTo(box.y + box.height / 2, 0)
    expect(box.boundElements).toContainEqual(expect.objectContaining({ id: text.id, type: 'text' }))
    // 画面: 文字の真ん中に、文字が描かれている（箱の中に描いている）。
    await expect.poll(async () => inkAt(s.page, await centerOf(s, text), 8)).toBe(true)
  }
  const rawText = [...raw.values()].find((e) => e.type === 'text')!
  const placed = byType(ume, 'text')[0]!
  if (Math.round(rawText.x) !== Math.round(placed.x) || Math.round(rawText.y) !== Math.round(placed.y))
    test.info().annotations.push({ type: 'T3b-7c stored words off the box', description: `${rawText.x},${rawText.y}` })
  await done(ume, haruka)
})

test('opening the text editor and closing it without typing does not roll back the other person’s change', async ({
  browser,
}) => {
  const { ume, haruka } = await pair(browser)
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '前の文')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('前の文')

  // はるか が付箋の文字の編集を開く（何も打たない）。
  const note = byType(haruka, 'rectangle')[0]!
  const grab = await edgeOf(haruka, note)
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('v')
  await haruka.page.mouse.click(grab.x, grab.y)
  await haruka.page.keyboard.press('Enter')
  await expect(haruka.page.locator('textarea.excalidraw-wysiwyg')).toBeVisible()

  // その間に、うめ が文字を直す。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('v')
  await ume.page.mouse.click(grab.x, grab.y)
  await ume.page.keyboard.press('Enter')
  await ume.page.keyboard.press('ControlOrMeta+a')
  await ume.page.keyboard.type('新しい文')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('新しい文')

  // はるか は何も打たずに閉じる → 巻き戻らない。
  const sentBefore = haruka.room().sent
  await haruka.page.keyboard.press('Escape')
  await haruka.page.waitForTimeout(600)
  expect(byType(ume, 'text')[0]?.text).toBe('新しい文')
  expect(byType(haruka, 'text')[0]?.text).toBe('新しい文')
  // はるか は、古い文を送っていない。
  const lateUpdates = haruka.room().sentUpdates.slice(sentBefore)
  expect(lateUpdates.every((u) => !new TextDecoder().decode(u).includes('前の文'))).toBe(true)
  await done(ume, haruka)
})

test('undo takes back only my own changes, never the other person’s', async ({ browser }) => {
  const { ume, haruka } = await pair(browser)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(1)
  await drawRect(haruka.page, { x: 600, y: 250 }, { x: 700, y: 330 })
  // はるか の四角が、描き終わった形（幅 100・高さ 80）で うめ の部屋に届くまで待つ（TF-2）。数が2つになっただけだと、描いて
  // いる途中の書き込み（幅 0 など。画面は描き始めから送る）を「相手の四角」として覚え、その位置で絵を調べて外れる（遅れの
  // 中継と重い機械で 16 回に 9 回）。
  const drawn = () =>
    live(ume).find((e) => e.type === 'rectangle' && Math.round(e.x) > 500 && e.width === 100 && e.height === 80)
  await expect.poll(() => Boolean(drawn()) && byType(ume, 'rectangle').length === 2).toBe(true)
  const mine = live(ume).find((e) => Math.round(e.x) < 400)!
  const theirs = drawn()!
  // うめ が「元に戻す」を何度も押す: 自分の四角だけが消え、はるか の四角は残る（履歴に相手の変更が無い）。
  await focusCanvas(ume.page)
  for (let i = 0; i < 6; i++) await ume.page.keyboard.press('ControlOrMeta+z')
  await expect
    .poll(
      () =>
        ume
          .room()
          .all()
          .find((e) => e.id === mine.id)?.isDeleted,
    )
    .toBe(true)
  await ume.page.waitForTimeout(500)
  expect(
    ume
      .room()
      .all()
      .find((e) => e.id === theirs.id)?.isDeleted,
  ).toBe(false)
  await expect.poll(() => same(ume, haruka)).toBe(true)
  expect(live(haruka).map((e) => e.id)).toEqual([theirs.id])
  await expect.poll(() => inkOnElement(haruka.page, theirs)).toBe(true)
  await done(ume, haruka)
})

test('undo while the other person is still drawing, with delay: my rectangle stays gone (TF-2)', async ({
  browser,
}) => {
  // 遅れがあると、はるか は、うめ の四角が届く前に描き始め、自分の四角に同じ並びの印を付ける。届いたときに画面（Excalidraw）が
  // 印を付け直して版を上げたのを、はるか の画面が「自分の直し」として書き戻し、うめ の取り消し（消す）を部屋で打ち消していた
  // （直す前は Chromium で 10 回に 4 回、うめ の四角が生き返った）。
  const { ume, haruka } = await pair(browser, { delay: DEFAULT_DELAY })
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(1)
  const mine = live(ume)[0]!
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('r')
  const drawing = drag(haruka.page, { x: 600, y: 250 }, { x: 700, y: 330 }, { steps: 30, stepMs: 40 })
  await expect.poll(() => live(ume).length, { timeout: 10_000 }).toBe(2)
  await focusCanvas(ume.page)
  for (let i = 0; i < 4; i++) await ume.page.keyboard.press('ControlOrMeta+z')
  await drawing
  const deleted = (side: typeof ume) =>
    side
      .room()
      .all()
      .find((e) => e.id === mine.id)?.isDeleted
  await expect.poll(() => deleted(ume)).toBe(true)
  // はるか は、うめ の四角を書いていない（並びの印の付け直しは、書かない）。
  const harukaWroteMine = haruka.room().sentUpdates.some((u) => updateEntries(u).some((e) => e.key === mine.id))
  expect(harukaWroteMine).toBe(false)
  // 終わりの形: 2人の部屋が同じで、うめ の四角は消え、はるか の描き終えた四角だけが残る。
  await expect.poll(() => same(ume, haruka) && live(haruka).length === 1 && live(haruka)[0]!.width === 100).toBe(true)
  expect(deleted(haruka)).toBe(true)
  await done(ume, haruka)
})

async function editWhileDragging(browser: import('@playwright/test').Browser, opts: { delay?: Delay } = {}) {
  const { ume, haruka } = await pair(browser, opts)
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '前の文')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('前の文')
  const box = byType(haruka, 'rectangle')[0]!
  // 画面に描かれるまで待つ（部屋の中身は網の上の通から読むので、遅れの中継があると、画面より先に進む）。
  await expect.poll(() => inkOnElement(haruka.page, box)).toBe(true)
  const grab = await edgeOf(haruka, box)
  // はるか が付箋をつかんで、ゆっくり動かしている間に、うめ が文字を直す。
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('v')
  const sent0 = haruka.room().sent
  const moving = drag(haruka.page, grab, { x: grab.x + 300, y: grab.y + 120 }, { steps: 40, stepMs: 60 })
  // はるか のドラッグが始まった（途中の書き込みを1つ送った）のを見てから、うめ が触る（遅れがあると、うめ の変更が はるか の
  // 押した瞬間に届き、ドラッグそのものが始まらない回がある。T3a-5b の調べ。そうなると、この場面にならない）。
  await expect.poll(() => haruka.room().sent, { timeout: 5_000 }).toBeGreaterThan(sent0)
  await focusCanvas(ume.page, { x: 1200, y: 120 })
  await ume.page.keyboard.press('v')
  // 付箋の真ん中（中の文字）を押す。付箋は はるか が動かしているので、うめ の今の位置で押す（始めの位置では、重い機械で
  // 外れることがあった。T3a-5b の 60回の回し）。
  const at = await centerOf(ume, byType(ume, 'rectangle')[0] ?? box)
  await ume.page.mouse.click(at.x, at.y)
  await ume.page.keyboard.press('Enter')
  await ume.page.keyboard.press('ControlOrMeta+a')
  await ume.page.keyboard.type('直した文')
  await ume.page.keyboard.press('Escape')
  // うめ の直しが送られた（この場面ができた）。送られないときは、押した所がずれたなど、操作が届かなかった回。
  const umeSent = () => ume.room().sentUpdates.some((u) => updateEntries(u).some((e) => e.val.text === '直した文'))
  await expect.poll(umeSent, { message: 'うめ の直しが送られた（場面ができた）' }).toBe(true)
  await moving
  if (opts.delay) await haruka.page.waitForTimeout(1000) // 遅れの中継の送りの列が空になるまで
  // 終わりの形（2人の部屋の中身が同じで、両方が直した文）になるまで待つ。遅れがあると、手を離した後の合わせの書き込みが
  // 届く前に、一度「同じ・前の文」になる（はるか の途中の書き込みが勝った回）。なってから 1秒、変わらない（往復しない）。
  const settled = () => same(ume, haruka) && [ume, haruka].every((s) => byType(s, 'text')[0]?.text === '直した文')
  // 落ちたときに、2人の部屋の中身とつなぎ直しの数が分かるように（待ちの終わりの値として出る）。
  const state = () =>
    settled()
      ? 'settled'
      : JSON.stringify({
          rooms: [ume, haruka].map((s) => [s.connections(), shape(live(s))]),
          // うめ が送った文（直しが送られたのか、送られずに終わったのか）。
          umeSent: ume
            .room()
            .sentUpdates.flatMap((u) => updateEntries(u).map((e) => e.val.text))
            .filter((t) => typeof t === 'string'),
        })
  await expect.poll(state, { timeout: 10_000 }).toBe('settled')
  await ume.page.waitForTimeout(1000)
  expect(state()).toBe('settled')
  for (const s of [ume, haruka]) {
    expect(byType(s, 'text')[0]?.text).toBe('直した文')
    const moved = byType(s, 'rectangle')[0]!
    expect(Math.round(moved.x)).toBe(Math.round(box.x + 300))
  }
  await done(ume, haruka)
}

test('review 1: someone edits a note’s words while I drag that note: their words and my move both stay', async ({
  browser,
}) => editWhileDragging(browser))

// T3a-5b（SPEC v06 R18 の a・f）: 遅れを足す中継つき。直す前は 6回に3回、文字の直しが消えた（T3a-7 の 6.2）。
test('T3a-5b, delayed relay: someone edits a note’s words while I drag that note: their words and my move both stay', async ({
  browser,
}) => editWhileDragging(browser, { delay: DEFAULT_DELAY }))

// T3a-5b（SPEC v06 R18 の c、v06 R4 の b）: ドラッグ中に、相手がその付箋を消したら、手を離しても生き返らない（遅れつき）。
test('T3a-5b, delayed relay: someone deletes a note while I drag it: it does not come back when I let go', async ({
  browser,
}) => {
  const { ume, haruka } = await pair(browser, { delay: DEFAULT_DELAY })
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '消す付箋')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('消す付箋')
  const box = byType(haruka, 'rectangle')[0]!
  // 画面に描かれるまで待つ（部屋の中身は網の上の通から読むので、遅れの中継があると、画面より先に進む）。
  await expect.poll(() => inkOnElement(haruka.page, box)).toBe(true)
  const grab = await edgeOf(haruka, box)
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('v')
  const sent0 = haruka.room().sent
  const moving = drag(haruka.page, grab, { x: grab.x + 300, y: grab.y + 120 }, { steps: 40, stepMs: 60 })
  // はるか のドラッグが始まった（途中の書き込みを1つ送った）のを見てから、うめ が触る（遅れがあると、うめ の変更が はるか の
  // 押した瞬間に届き、ドラッグそのものが始まらない回がある。T3a-5b の調べ。そうなると、この場面にならない）。
  await expect.poll(() => haruka.room().sent, { timeout: 5_000 }).toBeGreaterThan(sent0)
  await focusCanvas(ume.page, { x: 1200, y: 120 })
  await ume.page.keyboard.press('v')
  // 付箋の真ん中（中の文字）を押す。付箋は はるか が動かしているので、うめ の今の位置で押す（始めの位置では、重い機械で
  // 外れることがあった。T3a-5b の 60回の回し）。
  const at = await centerOf(ume, byType(ume, 'rectangle')[0] ?? box)
  await ume.page.mouse.click(at.x, at.y)
  await ume.page.keyboard.press('Delete')
  await moving
  // 手を離す前に送った途中の書き込みが、遅れの中継の中に残っている（届くと、消した印と行き違って一瞬戻ることがある。
  // 手を離したときの書き込みが、また消す）。送りの列が空になってから、終わりの形を見る。
  await haruka.page.waitForTimeout(1000)
  const gone = () => [ume, haruka].every((s) => live(s).length === 0 && s.room().all().length === 2)
  await expect.poll(gone, { timeout: 10_000 }).toBe(true)
  await ume.page.waitForTimeout(1000)
  expect(gone()).toBe(true)
  for (const s of [ume, haruka]) {
    expect(byType(s, 'rectangle')).toEqual([])
    expect(await inkOnElement(s.page, box)).toBe(false)
  }
  await done(ume, haruka)
})

test('review 2: putting a colour and the words back after the other person changed them stays, and the writes stop', async ({
  browser,
}) => {
  const { ume, haruka } = await pair(browser)
  await drawNote(ume.page, { x: 300, y: 250 }, { x: 480, y: 370 }, '前')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('前')
  const box = byType(ume, 'rectangle')[0]!
  const at = await edgeOf(ume, box)
  const select = async (s: Side) => {
    await focusCanvas(s.page)
    await s.page.keyboard.press('v')
    await s.page.mouse.click(at.x, at.y)
  }
  // うめ が背景を赤に → はるか が透明に戻す。
  await select(ume)
  await ume.page.getByTestId('color-top-pick-#ffc9c9').last().click()
  await expect.poll(() => byType(haruka, 'rectangle')[0]?.backgroundColor).toBe('#ffc9c9')
  await select(haruka)
  await haruka.page.getByTestId('color-top-pick-transparent').last().click()
  // うめ が文字を「後」に → はるか が「前」に戻す。
  await select(ume)
  await ume.page.keyboard.press('Enter')
  await ume.page.keyboard.press('ControlOrMeta+a')
  await ume.page.keyboard.type('後')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => byType(haruka, 'text')[0]?.text).toBe('後')
  await select(haruka)
  await haruka.page.keyboard.press('Enter')
  await haruka.page.keyboard.press('ControlOrMeta+a')
  await haruka.page.keyboard.type('前')
  await haruka.page.keyboard.press('Escape')
  await expect.poll(() => same(ume, haruka)).toBe(true)
  // 戻しが残り、書き込みが止まる（1秒の間に、2人とも何も書かない）。
  const sent = () => ume.room().sent + haruka.room().sent
  // 最後の書き込みは、W（部屋の既定 500 ms。TY-1）の後に送られることがある。W より長く待ってから数え始める。
  await ume.page.waitForTimeout(800)
  const before = sent()
  await ume.page.waitForTimeout(1000)
  expect(sent()).toBe(before)
  for (const s of [ume, haruka]) {
    expect(byType(s, 'rectangle')[0]?.backgroundColor).toBe('transparent')
    expect(byType(s, 'text')[0]?.text).toBe('前')
  }
  await done(ume, haruka)
})

test('R4 b: a deleted element is not brought back by the other person moving something else', async ({ browser }) => {
  const { ume, haruka } = await pair(browser)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await drawRect(ume.page, { x: 600, y: 250 }, { x: 700, y: 330 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(2)
  const [gone, keep] = [...live(ume)].sort((a, b) => a.x - b.x) as [BoardEl, BoardEl]
  const goneAt = await edgeOf(ume, gone)
  const keepAt = await edgeOf(haruka, keep)

  // はるか が右の四角をつかんで、ゆっくり動かしている間に、うめ が左の四角を消す。
  await focusCanvas(haruka.page)
  await haruka.page.keyboard.press('v')
  const moving = drag(haruka.page, keepAt, { x: keepAt.x + 40, y: keepAt.y + 200 }, { steps: 25, stepMs: 40 })
  await focusCanvas(ume.page, { x: 1200, y: 120 })
  await ume.page.keyboard.press('v')
  await ume.page.mouse.click(goneAt.x, goneAt.y)
  await ume.page.keyboard.press('Delete')
  await moving
  await haruka.page.waitForTimeout(800)
  for (const s of [ume, haruka]) {
    expect(
      s
        .room()
        .all()
        .find((e) => e.id === gone.id)?.isDeleted,
    ).toBe(true)
    expect(byType(s, 'rectangle').length).toBe(1)
  }
  expect(await inkOnElement(haruka.page, gone)).toBe(false)
  await done(ume, haruka)
})

test('R14 A: a one-second drag writes to Yjs 7 times or fewer', async ({ browser }) => {
  const { ume, haruka } = await pair(browser)
  await drawRect(ume.page, { x: 300, y: 250 }, { x: 460, y: 350 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(1)
  // 描き終わりの大きさは W（TY-1）の後に届く。届いてから読む（途中の小さい四角の辺をつかむと、動かさずに大きさを変える）。
  // はるか に届いた = うめ が送り終えた（数え始めの前に、描いた分の送りを済ませる）。
  await expect
    .poll(
      () => (byType(haruka, 'rectangle')[0]?.width ?? 0) > 100 && (byType(haruka, 'rectangle')[0]?.height ?? 0) > 60,
    )
    .toBe(true)
  const rect = live(ume)[0]!
  const at = await edgeOf(ume, rect)
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('v')
  await ume.page.mouse.click(at.x, at.y)
  await ume.page.waitForTimeout(300)
  const before = ume.room().sent
  // 1秒のドラッグ（時計で 1,000 ms。その間、できるだけ細かくマウスを動かす）。
  await ume.page.mouse.move(at.x, at.y)
  await ume.page.mouse.down()
  const start = Date.now()
  let moves = 0
  while (Date.now() - start < 1000) {
    const f = (Date.now() - start) / 1000
    await ume.page.mouse.move(at.x + 400 * f, at.y + 200 * f)
    moves++
  }
  await ume.page.mouse.move(at.x + 400, at.y + 200)
  await ume.page.mouse.up()
  const elapsed = Date.now() - start
  await ume.page.waitForTimeout(500)
  const writes = ume.room().sent - before
  test.info().annotations.push({
    type: 'R14 A',
    description: `${writes} writes in a ${elapsed} ms drag (${moves} mouse moves)`,
  })
  console.log(`R14 A: ${writes} writes in a ${elapsed} ms drag (${moves} mouse moves)`)
  expect(writes).toBeGreaterThanOrEqual(2)
  expect(writes).toBeLessThanOrEqual(7)
  await expect.poll(() => Math.round(byType(haruka, 'rectangle')[0]?.x ?? 0)).toBe(Math.round(rect.x + 400))
  await done(ume, haruka)
})

test('R4 a: when the room refuses a change, the screen drops it, starts over from the room, does not send it again, and can keep drawing', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  // うめ の接続を、部屋の前で中継する。「断る」にした後の最初の本文の更新は、部屋へ渡さず、断りの知らせを返す
  // （本物の部屋が `content` で断ったときと同じ知らせ）。
  let refuse = false
  let refusedOnce = false
  let refusedEntries: ReturnType<typeof updateEntries> = []
  await ume.page.routeWebSocket(/\/room\?/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((message) => {
      const update = typeof message === 'string' ? null : syncUpdateOf(new Uint8Array(message))
      if (refuse && !refusedOnce && update) {
        refusedOnce = true
        refusedEntries = updateEntries(update)
        ws.send(`__YPS:${JSON.stringify({ type: 'write-rejected', reason: 'content', detail: 'board.test-refused' })}`)
        return
      }
      server.send(message)
    })
    server.onMessage((message) => ws.send(message))
  })
  await openBoard(ume, id)
  await openBoard(haruka, id)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(1)
  // 描き終わりの大きさは W（部屋の既定 500 ms。TY-1）の後に送られる。それが はるか に届いてから断り始める（でないと、
  // 断る最初の更新が1つ目の四角の大きさだけになり、2つ目の四角が入らないことがある）。
  // 途中の大きさ（80×60 など）も送られるので、描いた通りの 100×80 を待つ。
  await expect
    .poll(() => {
      const r = byType(haruka, 'rectangle')[0]
      return r ? `${Math.round(r.width)}x${Math.round(r.height)}` : ''
    })
    .toBe('100x80')
  const connectionsBefore = ume.connections()

  refuse = true
  await drawRect(ume.page, { x: 600, y: 250 }, { x: 700, y: 330 })
  await expect(ume.page.getByRole('alert', { name: '保存できなかった変更があります' })).toBeVisible()
  // 断られた更新に書かれていた四角（部屋には無い）。
  const kept = new Set(live(haruka).map((e) => e.id))
  const refusedEntry = refusedEntries.find((e) => !kept.has(e.key))
  expect(refusedEntry).toBeTruthy()
  const refusedId = refusedEntry!.key
  // つなぎ直して、部屋の中身に戻る（断られた四角は、画面にも部屋にも無い。描いた場所に線が無い）。
  await expect.poll(() => ume.connections()).toBeGreaterThan(connectionsBefore)
  // 描いた四角の左の辺（最後の大きさ）。断られる前は、そこに線があった。
  const drawn = { x: 600, y: 180, height: 80 }
  await expect.poll(() => inkOnElement(ume.page, drawn)).toBe(false)
  await expect.poll(() => inkOnElement(haruka.page, drawn)).toBe(false)
  await expect
    .poll(() =>
      live(ume)
        .map((e) => e.id)
        .sort()
        .join(),
    )
    .toBe([...kept].sort().join())
  if (process.env.BOARD_SCREENSHOTS) {
    await ume.page.screenshot({ path: `${process.env.BOARD_SCREENSHOTS}/T3a-5_04_断られた変更の知らせ.png` })
  }

  // 続けて描ける。
  await ume.page.getByRole('button', { name: '閉じる' }).click()
  await drawRect(ume.page, { x: 300, y: 500 }, { x: 420, y: 600 })
  await expect.poll(() => byType(haruka, 'rectangle').length).toBe(2)
  // 断られた四角は、新しい接続で一度も送っていない。部屋にも入っていない。
  expect(updatesMention(ume.room().sentUpdates, refusedId!)).toBe(false)
  expect(
    haruka
      .room()
      .all()
      .some((e) => e.id === refusedId),
  ).toBe(false)
  await done(ume, haruka)
})

test('named cursors: the other person’s pointer comes with the name the room put in, never a name the screen wrote', async ({
  browser,
}) => {
  const { ume, haruka } = await pair(browser)
  const box = await boardRegion(ume.page).boundingBox()
  if (!box) throw new Error('no board')
  await ume.page.mouse.move(500, 400)
  await ume.page.mouse.move(520, 420, { steps: 4 })
  await expect
    .poll(() =>
      [...haruka.room().peers.values()].some((s) => {
        const st = s as { user?: { name?: string }; pointer?: { x: number; y: number } | null }
        return st.user?.name === UME.name && st.pointer !== null && typeof st.pointer?.x === 'number'
      }),
    )
    .toBe(true)
  await ume.page.screenshot({ path: test.info().outputPath('cursor-ume.png') })
  await haruka.page.screenshot({ path: test.info().outputPath('cursor-haruka.png') })
  if (process.env.BOARD_SCREENSHOTS) {
    await haruka.page.screenshot({ path: `${process.env.BOARD_SCREENSHOTS}/T3a-5_02_相手のカーソル.png` })
  }
  expect(REAL).toMatch(/^http:\/\/127\.0\.0\.1:/)
  await done(ume, haruka)
})
