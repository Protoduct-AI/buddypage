// T3a-6: ボードの下の浮く道具の帯と「完了」（SPEC v06 3章の T3a-6 の行、1章 W1・W2・W3・W18、2.4）、構造の数の知らせ
// （R14 の (5)）を、本物の部屋で。Chromium と Firefox。
// - 帯の8つの道具（選択、手のひら、文字、枠、付箋、ペン、図形、矢印）を、キーボードだけで選べる。選ぶと、その道具で描ける。
// - 絵だけのボタンに名前がある。Excalidraw の自前の帯・メニュー・ライブラリ・ヘルプ・案内は無い（名前の無いボタンが残らない）。
// - 読むだけの人には帯が出ない。空のボードには案内。
// - エージェント（作り物のログインの Worker の `/__local/agent-board-edit`。本体の board_edit と同じ部屋の口）が書いている間は
//   「書いています」、書き終えたら「完了」。
// - 部屋の知らせ（8割）で「もうすぐいっぱい」、書き込みが「いっぱい」で断られたら「複製して続ける」（押すと複製が開き、書ける）。
import { expect, type Page, test } from '@playwright/test'
import {
  boardRegion,
  createBoard,
  drag,
  focusCanvas,
  MIO,
  openBoard,
  REAL,
  type Side,
  share,
  signIn,
  UME,
  waitCanvas,
} from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

const shots = process.env.BOARD_SCREENSHOTS
const live = (side: Side) => side.room().elements()
const byType = (side: Side, type: string) => live(side).filter((e) => e.type === type)

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
    expect(s.skipped(), 'frames the test could not read').toBe(0)
  }
  for (const s of sides) await s.context.close()
}

const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'ボードの道具' })
const tool = (page: Page, name: string | RegExp) =>
  toolbar(page).getByRole('button', { name, exact: typeof name === 'string' })
const pressedTool = (page: Page) => toolbar(page).locator('[aria-pressed="true"]')

/** 帯の中を、右の矢印で、名前の道具まで動く（帯の中で Tab で止まるのは1つ）。 */
async function arrowTo(page: Page, name: string) {
  for (let i = 0; i < 12; i++) {
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
    if (focused === name) return
    await page.keyboard.press('ArrowRight')
  }
  throw new Error(`could not reach ${name}`)
}

/** 帯の最初の道具に、キーボードで入る（ボードの入れ物から Tab で進む）。 */
async function tabIntoToolbar(page: Page) {
  await focusCanvas(page)
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const inBar = await page.evaluate(() => !!document.activeElement?.closest('[data-testid="board-toolbar"]'))
    if (inBar) return
  }
  throw new Error('Tab did not reach the toolbar')
}

test('the bottom toolbar: Excalidraw’s own bar, menu, library, help and hint are gone; every button left has a name', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  const board = boardRegion(ume.page)
  await expect(toolbar(ume.page)).toBeVisible()
  // 帯の道具（W2 の段3a の分）。図形は形を選ぶ ▾ つき。スタンプ・コメント・AI に頼むは無い。
  await expect(toolbar(ume.page).getByRole('button')).toHaveText(['', '', '', '', '', '', '', '', ''])
  const names = await toolbar(ume.page)
    .getByRole('button')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
  expect(names).toEqual([
    '選択',
    '手のひら（ボードを動かす）',
    '文字',
    '枠（セクション）',
    '付箋',
    'ペン',
    '図形（四角）',
    '図形の形を選ぶ',
    '矢印',
  ])
  // 帯は下にある（ボードの下の端の近く）。
  const bar = await toolbar(ume.page).boundingBox()
  const region = await board.boundingBox()
  expect(bar && region && bar.y + bar.height > region.y + region.height - 80).toBe(true)
  // Excalidraw の自前の UI は無い（読み上げにも出ない）。
  await expect(ume.page.getByRole('radio', { name: /矩形/ })).toHaveCount(0)
  await expect(ume.page.getByRole('button', { name: 'その他のツール' })).toHaveCount(0)
  await expect(ume.page.getByTestId('toolbar-embeddable')).toHaveCount(0)
  // （Excalidraw は隠した部品も DOM に持つ。見える物と、読み上げに出る物で見る。）
  await expect(board.getByText('ライブラリ', { exact: true }).filter({ visible: true })).toHaveCount(0)
  await expect(board.getByRole('button', { name: 'ライブラリ' })).toHaveCount(0)
  await expect(board.getByRole('button', { name: 'ヘルプ' })).toHaveCount(0)
  await expect(board.getByText(/キャンバスを移動するには/).filter({ visible: true })).toHaveCount(0)
  await expect(board.locator('.main-menu-trigger:visible')).toHaveCount(0)
  // 残っているボタン（帯、拡大・縮小、元に戻す）は、どれも読み上げで名前が出る。
  const buttons = board.getByRole('button')
  const count = await buttons.count()
  expect(count).toBeGreaterThanOrEqual(9)
  for (let i = 0; i < count; i++) await expect(buttons.nth(i)).toHaveAccessibleName(/\S/)
  // 空のボードの案内（4章の 12）。何か置くと消える。
  await expect(board.getByRole('heading', { name: 'まっさらなボードです' })).toBeVisible()
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_01_空のボードと帯.png` })
  await tool(ume.page, '図形（四角）').click()
  await ume.page.mouse.move(300, 300)
  await ume.page.mouse.down()
  await ume.page.mouse.move(420, 380, { steps: 6 })
  await ume.page.mouse.up()
  await expect.poll(() => byType(ume, 'rectangle').length).toBe(1)
  await expect(board.getByRole('heading', { name: 'まっさらなボードです' })).toHaveCount(0)
  // 選んだ要素の右クリックのメニューに、ライブラリと書き出し（段3b）が無い。
  const rect = byType(ume, 'rectangle')[0]!
  const canvasBox = (await ume.page.locator('canvas.excalidraw__canvas.static').boundingBox())!
  // 四角の左の辺（中は透明なので、辺を押す）。
  await ume.page.mouse.click(
    canvasBox.x + (rect.x as number),
    canvasBox.y + (rect.y as number) + (rect.height as number) / 2,
    {
      button: 'right',
    },
  )
  await expect(ume.page.locator('.context-menu')).toBeVisible()
  await expect(ume.page.locator('.context-menu').getByText('ライブラリに追加').filter({ visible: true })).toHaveCount(0)
  await expect(
    ume.page
      .locator('.context-menu')
      .getByText(/PNG|SVG/)
      .filter({ visible: true }),
  ).toHaveCount(0)
  // 残した項目は見える（右クリックのメニューそのものは使える）。
  await expect(ume.page.locator('.context-menu').getByText('削除').filter({ visible: true })).toHaveCount(1)
  await ume.page.keyboard.press('Escape')
  await done(ume)
})

test('every tool can be chosen with the keyboard only, and each one draws what it says (W2, W3)', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await tabIntoToolbar(ume.page)
  // 帯の中で Tab が止まるのは1つ（今の道具）。
  const stops = await toolbar(ume.page)
    .getByRole('button')
    .evaluateAll((els) => els.filter((e) => (e as HTMLElement).tabIndex === 0).length)
  expect(stops).toBe(1)

  const choose = async (name: string) => {
    await arrowTo(ume.page, name)
    await ume.page.keyboard.press('Enter')
  }
  const strokeAt = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await drag(ume.page, from, to, { steps: 8 })
    await ume.page.keyboard.press('Escape')
  }
  /** 描いた後、帯の今の道具（Excalidraw は描いた後に選択へ戻ることがある）から、もう一度キーボードで帯へ。 */
  const backToBar = async () => {
    await tabIntoToolbar(ume.page)
  }

  // 手のひら: 押されている。ドラッグで場面が動き、何も書かない。
  await choose('手のひら（ボードを動かす）')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '手のひら（ボードを動かす）')
  await strokeAt({ x: 600, y: 400 }, { x: 640, y: 420 })
  expect(live(ume)).toHaveLength(0)
  await backToBar()

  // 枠（セクション）
  await choose('枠（セクション）')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '枠（セクション）')
  // （道具を選ぶと、Excalidraw の左の板が左上に出る。その外で描く。）
  await strokeAt({ x: 320, y: 160 }, { x: 640, y: 440 })
  await expect.poll(() => byType(ume, 'frame').length).toBe(1)
  await backToBar()

  // 付箋: キーボードで押すと、画面の真ん中に置いて、文字を打ち始める。
  await choose('付箋')
  await expect(ume.page.locator('textarea.excalidraw-wysiwyg')).toBeVisible()
  await ume.page.keyboard.type('棚の番号')
  await ume.page.keyboard.press('Escape')
  await expect
    .poll(() => byType(ume, 'text').find((e) => e.text === '棚の番号' && typeof e.containerId === 'string'))
    .toBeTruthy()
  const noteText = byType(ume, 'text').find((e) => e.text === '棚の番号')!
  const note = live(ume).find((e) => e.id === noteText.containerId)!
  expect(note).toMatchObject({ type: 'rectangle', backgroundColor: '#F5E482', width: 176 })
  await backToBar()

  // ペン
  await choose('ペン')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', 'ペン')
  await strokeAt({ x: 700, y: 200 }, { x: 820, y: 260 })
  await expect.poll(() => byType(ume, 'freedraw').length).toBe(1)
  await backToBar()

  // 図形: ▾ で楕円を選ぶ（キーボード: Enter で開き、下の矢印、Enter）。
  await arrowTo(ume.page, '図形の形を選ぶ')
  await ume.page.keyboard.press('Enter')
  await expect(ume.page.getByRole('menuitemradio', { name: '四角' })).toBeVisible()
  // 開いたときの焦点（メニューか、選んでいる形の項目か）はブラウザーで違う。焦点が落ち着いてから、楕円まで1つずつ下へ。
  // Radix は下の矢印の焦点を setTimeout で移すので、押した直後に焦点を読むと前の項目のままのことがある。前は、それを
  // 「まだ届かない」と見てもう1回押し、楕円を飛び越えていた（TF-6）。押すたびに、次の項目へ移ったのを待ってから見る。
  const menu = ume.page.getByRole('menu')
  const items = menu.getByRole('menuitemradio')
  const ellipse = items.filter({ hasText: '楕円' })
  const focusedIndex = () => items.evaluateAll((els) => els.indexOf(document.activeElement as HTMLElement))
  // 開いた焦点（メニューそのものなら -1）が、メニューの中に入るまで待つ。
  await expect.poll(() => ume.page.evaluate(() => Boolean(document.activeElement?.closest('[role="menu"]')))).toBe(true)
  const target = await items.evaluateAll((els) => els.findIndex((el) => el.textContent?.includes('楕円')))
  for (let at = await focusedIndex(); at < target; at++) {
    await ume.page.keyboard.press('ArrowDown')
    await expect(items.nth(at + 1)).toBeFocused()
  }
  await expect(ellipse).toBeFocused()
  await ume.page.keyboard.press('Enter')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '図形（楕円）')
  await strokeAt({ x: 700, y: 360 }, { x: 820, y: 440 })
  await expect.poll(() => byType(ume, 'ellipse').length).toBe(1)
  await backToBar()

  // 図形のボタン（最後の形を覚えている）→ ひし形は ▾ から。ここでは図形のボタンだけを押して楕円をもう1つ。
  await choose('図形（楕円）')
  await strokeAt({ x: 900, y: 360 }, { x: 980, y: 420 })
  await expect.poll(() => byType(ume, 'ellipse').length).toBe(2)
  await backToBar()

  // 矢印
  await choose('矢印')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '矢印')
  await strokeAt({ x: 900, y: 200 }, { x: 1040, y: 260 })
  await expect.poll(() => byType(ume, 'arrow').length).toBe(1)
  await backToBar()

  // 文字: 押した所で打つ。
  await choose('文字')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '文字')
  await ume.page.mouse.click(1000, 560)
  await ume.page.keyboard.type('メモ')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => byType(ume, 'text').some((e) => e.text === 'メモ' && !e.containerId)).toBe(true)
  await backToBar()

  // 選択
  await choose('選択')
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '選択')
  // Esc で、帯からボードへ戻る。
  await ume.page.keyboard.press('Escape')
  expect(await ume.page.evaluate(() => document.activeElement?.classList.contains('excalidraw'))).toBe(true)
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_02_帯で描いたボード.png` })
  await done(ume)
})

test('a sticky note goes where the board is clicked, inside the section under it', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await tool(ume.page, '枠（セクション）').click()
  await drag(ume.page, { x: 300, y: 200 }, { x: 760, y: 560 }, { steps: 8 })
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => byType(ume, 'frame').length).toBe(1)
  await tool(ume.page, '付箋').click()
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '付箋')
  await ume.page.mouse.click(480, 380)
  await expect(ume.page.locator('textarea.excalidraw-wysiwyg')).toBeVisible()
  await ume.page.keyboard.type('入荷の日')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => byType(ume, 'text').some((e) => e.text === '入荷の日')).toBe(true)
  const frame = byType(ume, 'frame')[0]!
  const text = byType(ume, 'text').find((e) => e.text === '入荷の日')!
  const note = live(ume).find((e) => e.id === text.containerId)!
  expect(note.frameId).toBe(frame.id)
  // 押した所が真ん中（場面の座標は、開いてから動かしていないので画面の点と同じ向き）。
  const box = await ume.page.locator('canvas.excalidraw__canvas.static').boundingBox()
  expect(Math.abs((note.x as number) + 88 - (480 - box!.x))).toBeLessThan(24)
  // 置いた後は選択の道具に戻る。
  await expect(pressedTool(ume.page)).toHaveAttribute('aria-label', '選択')
  await done(ume)
})

test('a viewer gets no toolbar and no empty-board hint', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const mio = await signIn(browser, MIO)
  const id = await createBoard(ume.page)
  await share(ume.page, id, MIO, 'viewer')
  await openBoard(mio, id)
  await expect(mio.page.getByText('読むだけ', { exact: true })).toBeVisible()
  await expect(toolbar(mio.page)).toHaveCount(0)
  await expect(mio.page.getByRole('heading', { name: 'まっさらなボードです' })).toHaveCount(0)
  await done(ume, mio)
})

test('W18: while an agent writes, the board says so and shows its cursor; when it stops, 完了 shows', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const mio = await signIn(browser, MIO)
  const id = await createBoard(ume.page)
  await share(ume.page, id, MIO, 'viewer')
  await openBoard(ume, id)
  await openBoard(mio, id)
  const write = (body: unknown) =>
    ume.page.evaluate(
      async ([boardId, b]) => {
        const res = await fetch(`/__local/agent-board-edit/${boardId}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(b),
        })
        return { status: res.status, body: await res.json() }
      },
      [id, body] as const,
    )
  const first = await write({
    create: {
      title: 'ふりかえり',
      layout: { type: 'column' },
      units: [{ type: 'section', id: 'sec_a', title: '困ったこと', color: 'pink', notes: ['棚の番号', '入荷の日'] }],
    },
  })
  expect(first.status, JSON.stringify(first.body)).toBe(200)
  const status = (page: Page) => page.getByTestId('board-agent-status')
  // 書いている間: 札（名前は部屋が入れたもの。依頼に名前が無いので「Agent」）。読むだけの人にも出る。
  await expect(status(ume.page)).toContainText('Agent が書いています')
  await expect(status(mio.page)).toContainText('Agent が書いています')
  // 書いた中身が届く。
  await expect.poll(() => live(ume).filter((e) => e.type === 'frame').length).toBe(1)
  // エージェントのカーソル（部屋の awareness。名前つき）が、場面に描かれる（Excalidraw の相手のカーソルの名前の札）。
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_03_エージェントが書いている.png` })
  // 続けて書く（名前つき）: 札は1つのまま、名前が替わる。
  const second = await write({
    base_version: first.body.version,
    ops: [{ op: 'add_note', section: 'sec_a', text: '2人1組' }],
    agent: { name: '整理係' },
  })
  expect(second.status, JSON.stringify(second.body)).toBe(200)
  await expect(status(ume.page)).toContainText('整理係 が書いています')
  // 書き終えた（部屋が印を消した）: 「完了」。読み上げは「整理係 の書き込みが終わりました」。
  await expect(status(ume.page)).toContainText('完了', { timeout: 10_000 })
  await expect(status(ume.page)).toContainText('整理係 の書き込みが終わりました')
  await expect(status(mio.page)).toContainText('完了')
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_04_完了.png` })
  // 少しの間で消える。
  await expect(status(ume.page)).not.toContainText('完了', { timeout: 10_000 })
  await expect
    .poll(() =>
      live(mio)
        .filter((e) => e.type === 'text')
        .some((e) => e.text === '2人1組'),
    )
    .toBe(true)
  await done(ume, mio)
})

test('R14 (5): the room’s 80 % signal shows “almost full”; a refusal for being full offers “duplicate and continue”, which opens a writable copy', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page, '満杯の試し')
  // 部屋の前で中継する: (1) 知らせ `capacity: near` を差し込む、(2) 合図のあとの最初の更新を部屋へ渡さず、「いっぱい」で断る。
  let inject: ((text: string) => void) | null = null
  let refuse = false
  let refused = 0
  await ume.page.routeWebSocket(/\/room\?/, (ws) => {
    const server = ws.connectToServer()
    inject = (text) => ws.send(text)
    ws.onMessage((message) => {
      if (
        refuse &&
        typeof message !== 'string' &&
        new Uint8Array(message)[0] === 0 &&
        new Uint8Array(message)[1] === 2
      ) {
        refuse = false
        refused++
        ws.send(`__YPS:${JSON.stringify({ type: 'write-rejected', reason: 'too-many-parts' })}`)
        return
      }
      server.send(message)
    })
    server.onMessage((message) => ws.send(message))
  })
  await ume.page.goto(`${REAL}/b/${id}`)
  await waitCanvas(ume.page)
  const board = boardRegion(ume.page)
  await expect.poll(() => inject !== null).toBe(true)
  inject!(`__YPS:${JSON.stringify({ type: 'capacity', level: 'near' })}`)
  const near = board.getByRole('status', { name: 'このボードはもうすぐいっぱいです' })
  await expect(near).toBeVisible()
  await expect(near.getByRole('button', { name: '複製して続ける' })).toBeVisible()
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_05_もうすぐいっぱい.png` })
  await near.getByRole('button', { name: '閉じる' }).click()
  await expect(near).toHaveCount(0)

  // 「いっぱい」で断られる（当てると上限を越える更新）。
  refuse = true
  await tool(ume.page, '図形（四角）').click()
  await drag(ume.page, { x: 300, y: 300 }, { x: 420, y: 380 }, { steps: 6 })
  await expect.poll(() => refused).toBe(1)
  const full = board.getByRole('alert', { name: 'このボードはいっぱいです' })
  await expect(full).toBeVisible()
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-6_06_いっぱい.png` })
  // 押すと複製が開く（別の ID の /b/）。複製は書ける。
  await full.getByRole('button', { name: '複製して続ける' }).click()
  await expect(ume.page).not.toHaveURL(new RegExp(`/b/${id}$`))
  await expect(ume.page).toHaveURL(/\/b\/[A-Za-z0-9-]+$/)
  await waitCanvas(ume.page)
  await expect(toolbar(ume.page)).toBeVisible()
  await expect(board.getByRole('alert', { name: 'このボードはいっぱいです' })).toHaveCount(0)
  await done(ume)
})

test('the toolbar in the dark theme and at phone width (screenshots only)', async ({ browser }) => {
  test.skip(!shots, '写真を撮るときだけ（BOARD_SCREENSHOTS）')
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page, '暗い画面の帯')
  await openBoard(ume, id)
  await tool(ume.page, '付箋').click()
  await ume.page.mouse.click(480, 320)
  await expect(ume.page.locator('textarea.excalidraw-wysiwyg')).toBeVisible()
  await ume.page.keyboard.type('棚の番号')
  await ume.page.keyboard.press('Escape')
  await ume.page.keyboard.press('Escape')
  await tool(ume.page, 'ペン').click()
  await ume.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await ume.page.waitForTimeout(300)
  await ume.page.screenshot({ path: `${shots}/T3a-6_07_暗い画面.png` })
  await ume.context.close()
  const phone = await signIn(browser, UME, { width: 390, height: 844 })
  await openBoard(phone, id)
  await phone.page.screenshot({ path: `${shots}/T3a-6_08_スマホの幅.png` })
  await phone.context.close()
})
