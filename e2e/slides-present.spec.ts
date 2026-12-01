// TL-5: スライドを見せる画面と、公開リンクのスライド（本物の部屋・D1・R2。2つ目のサーバー。SPEC v07 5.4 の TL-5 の判定）。
//   - 全画面で、最後まで進める（直す人も、閲覧の人も）
//   - 公開リンクで、固定の版が出る（最新のリンクは最後の版）。隠れた欄・消したスライド・ほかの版の中身が、答えにも画面にも出ない（L4）
//   - 公開の中身の答えと、画像の添付の経路が、同じ版を見る（L11 (b)。最新と固定の両方）
//   - 直す画面と同じ絵（見た目の比べ: 直す画面の1枚と、見せる画面の1枚を、同じ大きさで撮って比べる）
// 写真は TL5_SHOTS を渡したときだけ撮る（報告の写真）。
import { expect, type Page, test } from '@playwright/test'
import { api, MIO, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

const SHOTS = process.env.TL5_SHOTS

interface ReadSlide {
  id: string
  number: number
  layout: string
}
interface ReadDeck {
  version: number
  slides: ReadSlide[]
}

async function createDeck(page: Page, title = '発表の試し'): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title,
    slides: [
      { layout: 'title', slots: { title: '表紙の題', subtitle: '副題の文' } },
      { layout: 'content', slots: { title: '二枚めの題', body: '- 一つめの項目\n- **二つめ**の項目\n  - 下の段' } },
      { layout: 'two_column', slots: { title: '三枚め', body: '左の本文', body2: '右の本文' } },
      { layout: 'section', slots: { title: '区切りのスライド' } },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}

const read = async (page: Page, id: string) => (await api<ReadDeck>(page, 'GET', `/api/slides/${id}`)).json
async function edit(page: Page, id: string, ops: unknown[]) {
  const deck = await read(page, id)
  const res = await api(page, 'POST', `/api/slides/${id}/edit`, { base_version: deck.version, ops })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
}
async function saveVersion(page: Page, id: string): Promise<number> {
  const res = await api<{ versionNo: number }>(page, 'POST', `/api/artifacts/${id}/versions`, {})
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.versionNo
}
async function link(page: Page, id: string, version?: number): Promise<string> {
  const meta = await api<{ metaRev: number }>(page, 'GET', `/api/artifacts/${id}`)
  const res = await api<{ url: string }>(page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta.json.metaRev,
    subject: { type: 'link' },
    ...(version === undefined ? {} : { version }),
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.url.replace(/^https?:\/\/[^/]+/, REAL)
}
/** 色のついた PNG を、そのデッキに上げる（画面と同じ経路）。添付の ID を返す。 */
async function uploadPng(page: Page, id: string, color: string): Promise<string> {
  return page.evaluate(
    async ([deck, fill]) => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 240
      const g = canvas.getContext('2d') as CanvasRenderingContext2D
      g.fillStyle = fill as string
      g.fillRect(0, 0, 320, 240)
      const blob = await new Promise<Blob>((ok) => canvas.toBlob((b) => ok(b as Blob), 'image/png'))
      const res = await fetch(`/api/artifacts/${deck}/attachments`, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: blob,
      })
      return ((await res.json()) as { id: string }).id
    },
    [id, color] as const,
  )
}

async function openSlides(side: Side, id: string) {
  await side.page.goto(`${REAL}/l/${id}`)
  await expect(side.page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
}
const option = (page: Page, n: number) =>
  page
    .getByRole('listbox', { name: 'スライドの並び' })
    .getByRole('option')
    .nth(n - 1)
const presenter = (page: Page) => page.getByTestId('slides-present')
const count = (page: Page) => page.getByTestId('slides-present-count')
const fullscreen = (page: Page) => page.evaluate(() => document.fullscreenElement?.getAttribute('data-testid') ?? null)

/** 全画面で、最初から最後まで進め、終わりの画面を見て、Esc で閉じる。 */
async function presentToTheEnd(page: Page, total: number, shot?: string) {
  await expect(presenter(page)).toBeVisible()
  await expect.poll(() => fullscreen(page)).toBe('slides-present')
  await expect(presenter(page)).toBeFocused()
  await expect(count(page)).toHaveText(`1 / ${total}`)
  if (shot) await page.screenshot({ path: `${SHOTS}/${shot}_1枚め.png` })
  const keys = ['ArrowRight', 'Space', 'PageDown', 'Enter']
  for (let n = 2; n <= total; n++) {
    await page.keyboard.press(keys[(n - 2) % keys.length]!)
    await expect(count(page)).toHaveText(`${n} / ${total}`)
  }
  await page.keyboard.press('ArrowLeft')
  await expect(count(page)).toHaveText(`${total - 1} / ${total}`)
  await page.keyboard.press('End')
  await expect(count(page)).toHaveText(`${total} / ${total}`)
  if (shot) await page.screenshot({ path: `${SHOTS}/${shot}_最後.png` })
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('slides-present-end')).toBeVisible()
  if (shot) await page.screenshot({ path: `${SHOTS}/${shot}_終わり.png` })
  await page.keyboard.press('Escape')
  await expect(presenter(page)).toHaveCount(0)
  await expect.poll(() => fullscreen(page)).toBe(null)
}

function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
  }
}

test('the owner presents full screen from the edit screen to the end; focus comes back', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  await option(ume.page, 1).click()
  const open = ume.page.getByTestId('slides-present-open')
  await open.click()
  await presentToTheEnd(ume.page, 4, SHOTS ? 'TL-5_01_直す人の発表' : undefined)
  await expect(open).toBeFocused()
  // 今のスライドから始める。
  await option(ume.page, 3).click()
  await open.click()
  await expect(count(ume.page)).toHaveText('3 / 4')
  await expect(presenter(ume.page)).toContainText('右の本文')
  // 開いた時に、キーの案内を2秒だけ出す（TL-6a の Q11。仮）。
  const keys = ume.page.getByTestId('slides-present-keys')
  await expect(keys).toBeVisible()
  await expect(keys).toHaveText('→ 次へ ・ Esc 閉じる')
  if (SHOTS) await ume.page.screenshot({ path: `${SHOTS}/TL-6a_04_キーの案内_${test.info().project.name}.png` })
  await expect(keys).toHaveCount(0, { timeout: 4_000 })
  // 閉じるボタンでも閉じる（全画面も解ける）。
  await presenter(ume.page).hover()
  await ume.page.getByRole('button', { name: '閉じる（Esc）' }).click()
  await expect(presenter(ume.page)).toHaveCount(0)
  await expect.poll(() => fullscreen(ume.page)).toBe(null)
  done(ume)
  await ume.context.close()
})

test('a viewer presents too; a hidden slot is not drawn; the edit stage and the presented slide look the same', async ({
  browser,
  browserName,
  playwright,
}) => {
  const mio = await signIn(browser, MIO)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  const deck = await read(ume.page, id)
  // 3枚めを1段に替えて、右の欄を隠す（中身は残る）。
  await edit(ume.page, id, [{ op: 'set_layout', slide: deck.slides[2]!.id, layout: 'content' }])
  await share(ume.page, id, MIO, 'viewer')
  await openSlides(mio, id)
  await expect(mio.page.getByText('読むだけで開いています。', { exact: true })).toBeVisible()
  await option(mio.page, 3).click()
  await mio.page.getByTestId('slides-present-open').click()
  await expect(count(mio.page)).toHaveText('3 / 4')
  await expect(presenter(mio.page)).toContainText('左の本文')
  await expect(presenter(mio.page)).not.toContainText('右の本文')
  await mio.page.keyboard.press('Home')
  await presentToTheEnd(mio.page, 4)

  // 見た目の比べ: 直す画面の中央の1枚（エディター）と、同じ大きさの窓で見せた1枚。
  await option(mio.page, 2).click()
  const stage = mio.page.getByTestId('slide-stage')
  await expect(stage).toContainText('一つめの項目')
  await mio.page.mouse.move(2, 2)
  const box = (await stage.boundingBox())!
  const editShot = await stage.screenshot({ animations: 'disabled' })
  const w = Math.round(box.width)
  const h = Math.round(box.height)
  // 画面（screen）の大きさも窓に合わせる（TL-6a。比べを弱めずに、同じ大きさで撮る）。Firefox は、全画面を、窓でも
  // `screen` の指定でもなく、頭の無い Firefox の画面の大きさ（既定 1366×768）にする（TL-6 の 9章）。その大きさは起動の時の
  // `MOZ_HEADLESS_WIDTH`・`MOZ_HEADLESS_HEIGHT` で決まるので、この比べのためだけに、その大きさの Firefox を別に立てる。
  const own =
    browserName === 'firefox'
      ? await playwright.firefox.launch({
          env: { ...process.env, MOZ_HEADLESS_WIDTH: String(w), MOZ_HEADLESS_HEIGHT: String(h) },
        })
      : null
  const viewer = await (own ?? browser).newContext({
    locale: 'ja-JP',
    viewport: { width: w, height: h },
    screen: { width: w, height: h },
  })
  await viewer.addCookies(await mio.context.cookies())
  const page = await viewer.newPage()
  await page.goto(`${REAL}/l/${id}`)
  await expect(page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  await option(page, 2).click()
  await page.getByTestId('slides-present-open').click()
  await expect(count(page)).toHaveText('2 / 4')
  await page.mouse.move(1, 1)
  // 下の帯が消えるのを待つ（2.5 秒）。
  await expect(page.locator('.slides-present-idle')).toHaveCount(1, { timeout: 6_000 })
  await page.waitForTimeout(300)
  const picture = page.getByTestId('slides-present').getByTestId('slide-picture')
  const presentShot = await picture.screenshot({ animations: 'disabled' })
  const diff = await compare(mio.page, editShot, presentShot)
  if (SHOTS) {
    const fs = await import('node:fs/promises')
    await fs.writeFile(`${SHOTS}/TL-5_02_直す画面の1枚.png`, editShot)
    await fs.writeFile(`${SHOTS}/TL-5_03_見せる画面の1枚.png`, presentShot)
  }
  test.info().annotations.push({ type: 'visual-diff', description: JSON.stringify(diff) })
  console.log('TL-5 visual diff', JSON.stringify(diff))
  // 大きさは同じ。違う点（明るさの差が 48 を越える点）は、全体の 1% 未満（角の丸みと文字のなめらかさの差だけ）。
  expect(Math.abs(diff.a.w - diff.b.w)).toBeLessThanOrEqual(2)
  expect(Math.abs(diff.a.h - diff.b.h)).toBeLessThanOrEqual(2)
  expect(diff.ratio).toBeLessThan(0.01)
  await viewer.close()
  await own?.close()
  done(mio, ume)
  await mio.context.close()
  await ume.context.close()
})

// TL-6a の B1: 左の並びの縮めた絵と、直す画面の中央の1枚が、同じ形（Chromium と Firefox）。Chromium は、位置と字に倍率を
// 掛けて縮めた絵で、箇条書きの点（::marker）を字と違う所に描いていた。縮めた絵は小さいので、細かく撮る窓（4 倍）で撮り、
// 箇条書きのある本文の欄の範囲を、同じ割合で切り出して比べる。
test('the rail thumbnail and the center slide look the same, bullets included (B1)', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  const fine = await browser.newContext({
    locale: 'ja-JP',
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 4,
  })
  await fine.addCookies(await ume.context.cookies())
  const page = await fine.newPage()
  await page.goto(`${REAL}/l/${id}`)
  await expect(page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  await option(page, 2).click()
  const stage = page.getByTestId('slide-stage')
  await expect(stage).toContainText('一つめの項目')
  await page.mouse.move(2, 2)
  const thumb = option(page, 2).locator('.slide-thumb')
  await expect(thumb).toContainText('一つめの項目')
  // 本文の欄（箇条書き）の範囲を、1枚に対する割合で読む（直す1枚から。縮めた絵も同じ割合）。
  const body = page.getByRole('textbox', { name: '2 枚めの本文' })
  const [s, b] = [(await stage.boundingBox())!, (await body.boundingBox())!]
  const crop = { x: (b.x - s.x) / s.width, y: (b.y - s.y) / s.height, w: b.width / s.width, h: b.height / s.height }
  // 焦点の線が写らないように、焦点を外してから撮る。
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const stageShot = await stage.screenshot({ animations: 'disabled' })
  const thumbShot = await thumb.screenshot({ animations: 'disabled' })
  const whole = await compare(page, stageShot, thumbShot)
  const shape = await inkShape(page, stageShot, thumbShot, crop)
  if (SHOTS) {
    const fs = await import('node:fs/promises')
    const name = test.info().project.name
    await fs.writeFile(`${SHOTS}/TL-6a_01_中央の1枚_${name}.png`, stageShot)
    await fs.writeFile(`${SHOTS}/TL-6a_02_縮めた絵_${name}.png`, thumbShot)
  }
  test.info().annotations.push({ type: 'visual-diff', description: JSON.stringify({ whole, shape }) })
  console.log('TL-6a B1 visual diff', test.info().project.name, JSON.stringify({ whole, shape }))
  // 縦と横の割合は同じ（16:9）。全体の違う点は、わずか（角の丸みの外と、文字のなめらかさの差）。
  expect(Math.abs(whole.a.w / whole.a.h - whole.b.w / whole.b.h)).toBeLessThan(0.02)
  expect(whole.ratio).toBeLessThan(0.02)
  // 箇条書きの欄の形: 墨のある升目が、もう片方の同じ所（隣の升目まで）に無いものは、0（点が無い・ずれると、ここに出る）。
  expect(shape.ink).toBeGreaterThan(20)
  expect(shape.missing, 'ink in the center slide that the thumbnail does not have').toBe(0)
  expect(shape.extra, 'ink in the thumbnail that the center slide does not have').toBe(0)
  await fine.close()
  done(ume)
  await ume.context.close()
})

// TL-6a の Q10（仮。本人の答え待ち）: 見せる画面と公開リンクの画面で、リンクを押せる。http・https だけ。新しいタブで開き、
// 開いた先に元のページ（opener）も、来た所（referrer）も渡さない。公開リンクの画面は、外へ出る前に確かめる（全画面の中でも）。
// 行き先は、テストの中で答える作り物の外のページ（本当の外へは出ない）。mailto: は押せない文字のまま（http・https だけ）。
// javascript: などは、部屋が入れさせない（文書の決まり）。画面の側の二重の守りは、present.test.tsx で見る。
const OUTSIDE = 'https://outside.invalid/landing'
async function fakeOutside(context: import('@playwright/test').BrowserContext) {
  await context.route('https://outside.invalid/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>outside</title><p id=o>outside</p>',
    }),
  )
}
async function linkDeck(page: Page): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'リンクのデッキ',
    slides: [
      {
        layout: 'content',
        slots: { title: 'リンクの1枚', body: `[外のページ](${OUTSIDE}) と [メール](mailto:a@example.com)` },
      },
      { layout: 'section', slots: { title: '二枚め' } },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}
async function popupFacts(popup: Page) {
  await popup.waitForLoadState('domcontentloaded')
  return {
    url: popup.url(),
    opener: await popup.evaluate(() => window.opener === null),
    referrer: await popup.evaluate(() => document.referrer),
  }
}

test('links: presenting from the edit screen opens a new tab at once, with no opener and no referrer (Q10)', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  await fakeOutside(ume.context)
  const id = await linkDeck(ume.page)
  await openSlides(ume, id)
  await ume.page.getByTestId('slides-present-open').click()
  await expect(count(ume.page)).toHaveText('1 / 2')
  const board = presenter(ume.page)
  await expect(board.locator('a')).toHaveCount(1)
  await expect(board.locator('a')).toHaveAttribute('href', OUTSIDE)
  const popupWait = ume.context.waitForEvent('page')
  await board.getByText('外のページ').click()
  const facts = await popupFacts(await popupWait)
  expect(facts).toEqual({ url: OUTSIDE, opener: true, referrer: '' })
  // 発表は、そのまま（次へ進まない。Firefox はタブを移ると全画面を解くが、発表は閉じずに、窓いっぱいで残る）。
  await ume.page.bringToFront()
  await expect(count(ume.page)).toHaveText('1 / 2')
  await expect(ume.page.getByTestId('slides-leave')).toHaveCount(0)
  await ume.page.keyboard.press('Escape')
  await expect(presenter(ume.page)).toHaveCount(0)
  done(ume)
  await ume.context.close()
})

test('links: a public link asks before leaving, in the list and in full screen; Esc cancels; "open" opens with no opener (Q10)', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await linkDeck(ume.page)
  const url = await link(ume.page, id)
  const anon = await browser.newContext({ locale: 'ja-JP' })
  await fakeOutside(anon)
  const pub = await anon.newPage()
  await pub.goto(url)
  const list = pub.getByTestId('public-slides')
  await expect(list).toContainText('外のページ')
  // 公開の画面のリンクは href を付けない（右クリックのメニュー・長押し・引く操作で、確かめを通らずに開かれないように）。
  await expect(list.locator('a')).toHaveCount(0)
  await expect(list.locator('.slide-link-live')).toHaveCount(1)
  // 並びのリンク: 確かめが出る。やめると、何も開かず、発表も始まらない。
  let pages = anon.pages().length
  await list.getByText('外のページ').click()
  const ask = pub.getByRole('alertdialog', { name: '外のページを開きます' })
  await expect(ask).toBeVisible()
  await expect(pub.getByTestId('slides-leave-host')).toHaveText('outside.invalid')
  await expect(pub.getByTestId('slides-leave-url')).toHaveText(OUTSIDE)
  await expect(ask.getByRole('button', { name: 'やめる' })).toBeFocused()
  await pub.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(presenter(pub)).toHaveCount(0)
  expect(anon.pages().length).toBe(pages)
  // 右クリック: ブラウザーのメニューを出さない（中のリンクの開き方を出さない）。外側の暗い所を押すと、やめる。
  const menuShown = await list
    .locator('.slide-link-live')
    .evaluate((el) => !el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  expect(menuShown).toBe(true)
  await list.getByText('外のページ').click()
  await expect(ask).toBeVisible()
  await pub.getByTestId('slides-leave').click({ position: { x: 5, y: 5 } })
  await expect(ask).toHaveCount(0)
  expect(anon.pages().length).toBe(pages)
  // 全画面の発表の中: 確かめが見え、Esc は確かめだけを閉じる（発表は閉じない。Firefox は Esc で全画面も解くが、発表は
  // 窓いっぱいで残る）。「新しいタブで開く」で開く。
  await pub.getByTestId('public-present').click()
  await expect.poll(() => fullscreen(pub)).toBe('slides-present')
  await presenter(pub).getByText('外のページ').click()
  await expect(ask).toBeVisible()
  // 確かめの中の文字を押しても、焦点は確かめの中のまま（→ で発表が進まない）。
  await pub.getByTestId('slides-leave-url').click()
  await pub.keyboard.press('ArrowRight')
  await expect(count(pub)).toHaveText('1 / 2')
  await expect(ask).toBeVisible()
  await pub.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(presenter(pub)).toBeVisible()
  await expect(count(pub)).toHaveText('1 / 2')
  await expect(presenter(pub)).toBeFocused()
  await presenter(pub).getByText('外のページ').click()
  pages = anon.pages().length
  const popupWait = anon.waitForEvent('page')
  await ask.getByRole('button', { name: '新しいタブで開く' }).click()
  const facts = await popupFacts(await popupWait)
  expect(facts).toEqual({ url: OUTSIDE, opener: true, referrer: '' })
  expect(anon.pages().length).toBe(pages + 1)
  await pub.bringToFront()
  await expect(count(pub)).toHaveText('1 / 2')
  if (SHOTS) {
    await presenter(pub).getByText('外のページ').click()
    await pub.screenshot({ path: `${SHOTS}/TL-6a_03_外へ出る確かめ_${test.info().project.name}.png` })
    await pub.keyboard.press('Escape')
  }
  await anon.close()
  done(ume)
  await ume.context.close()
})

/**
 * 2枚の写真の、同じ割合の範囲の「形」を比べる（TL-6a の B1）。小さい方の写真の大きさで、`cell` 点の升目に分け、暗い点
 * （明るさ 140 未満）のある升目を「墨あり」とする。片方の墨ありの升目の周り（隣の升目まで）に、もう片方の墨が無ければ、
 * 違う升目と数える。文字のなめらかさの差（1升目の内のずれ）は数えず、無い点・字から離れた点は数える。
 */
async function inkShape(page: Page, a: Buffer, b: Buffer, crop: Crop, cell = 4) {
  return page.evaluate(
    async ([x, y, r, size]) => {
      const load = async (b64: string) => {
        const img = new Image()
        img.src = `data:image/png;base64,${b64}`
        await img.decode()
        return img
      }
      const [ia, ib] = [await load(x as string), await load(y as string)]
      const c = r as Crop
      const n = size as number
      const w = Math.round(Math.min(ia.naturalWidth, ib.naturalWidth) * c.w)
      const h = Math.round(Math.min(ia.naturalHeight, ib.naturalHeight) * c.h)
      const cols = Math.ceil(w / n)
      const rows = Math.ceil(h / n)
      const grid = (img: HTMLImageElement) => {
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const g = cv.getContext('2d') as CanvasRenderingContext2D
        g.fillStyle = '#fff'
        g.fillRect(0, 0, w, h)
        const [sw, sh] = [img.naturalWidth, img.naturalHeight]
        g.drawImage(img, sw * c.x, sh * c.y, sw * c.w, sh * c.h, 0, 0, w, h)
        const d = g.getImageData(0, 0, w, h).data
        const ink = new Uint8Array(cols * rows)
        for (let py = 0; py < h; py++) {
          for (let px = 0; px < w; px++) {
            const i = (py * w + px) * 4
            const lum = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!
            if (lum < 140) ink[Math.floor(py / n) * cols + Math.floor(px / n)] = 1
          }
        }
        return ink
      }
      const ga = grid(ia)
      const gb = grid(ib)
      const near = (g: Uint8Array, cx: number, cy: number) => {
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const [qx, qy] = [cx + dx, cy + dy]
            if (qx >= 0 && qy >= 0 && qx < cols && qy < rows && g[qy * cols + qx]) return true
          }
        return false
      }
      let ink = 0
      let missing = 0
      let extra = 0
      const where: string[] = []
      for (let cy = 0; cy < rows; cy++)
        for (let cx = 0; cx < cols; cx++) {
          const i = cy * cols + cx
          if (ga[i]) ink++
          if (ga[i] && !near(gb, cx, cy)) {
            missing++
            where.push(`-${cx},${cy}`)
          }
          if (gb[i] && !near(ga, cx, cy)) {
            extra++
            where.push(`+${cx},${cy}`)
          }
        }
      return { cols, rows, ink, missing, extra, where: where.slice(0, 20) }
    },
    [a.toString('base64'), b.toString('base64'), crop, cell] as const,
  )
}

/** 写真の中の範囲（全体に対する割合。0〜1）。 */
interface Crop {
  x: number
  y: number
  w: number
  h: number
}

/**
 * 2枚の写真を、ブラウザーの中で同じ大きさに描いて、違う点の割合を数える。`crop` を渡すと、両方の写真の同じ割合の範囲だけを
 * 比べる（縮めた絵の箇条書きのように、小さい所の違いを、全体で薄めないため。TL-6a の B1）。
 */
async function compare(page: Page, a: Buffer, b: Buffer, crop?: Crop) {
  return page.evaluate(
    async ([x, y, c]) => {
      const load = async (b64: string) => {
        const img = new Image()
        img.src = `data:image/png;base64,${b64}`
        await img.decode()
        return img
      }
      const [ia, ib] = [await load(x as string), await load(y as string)]
      const r = (c as Crop | null) ?? { x: 0, y: 0, w: 1, h: 1 }
      const w = Math.round(Math.min(ia.naturalWidth, ib.naturalWidth) * r.w)
      const h = Math.round(Math.min(ia.naturalHeight, ib.naturalHeight) * r.h)
      const pixels = (img: HTMLImageElement) => {
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const g = cv.getContext('2d') as CanvasRenderingContext2D
        const [sw, sh] = [img.naturalWidth, img.naturalHeight]
        g.drawImage(img, sw * r.x, sh * r.y, sw * r.w, sh * r.h, 0, 0, w, h)
        return g.getImageData(0, 0, w, h).data
      }
      const pa = pixels(ia)
      const pb = pixels(ib)
      let off = 0
      for (let i = 0; i < pa.length; i += 4) {
        const d = Math.max(
          Math.abs(pa[i]! - pb[i]!),
          Math.abs(pa[i + 1]! - pb[i + 1]!),
          Math.abs(pa[i + 2]! - pb[i + 2]!),
        )
        if (d > 48) off++
      }
      return {
        a: { w: ia.naturalWidth, h: ia.naturalHeight },
        b: { w: ib.naturalWidth, h: ib.naturalHeight },
        off,
        ratio: off / (w * h),
      }
    },
    [a.toString('base64'), b.toString('base64'), crop ?? null] as const,
  )
}

test('public links: a pinned link shows its version, the latest the last one; hidden, deleted and other versions do not leak; images match the content', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page, '公開のデッキ')
  const blue = await uploadPng(ume.page, id, '#1f6feb')
  const red = await uploadPng(ume.page, id, '#d1242f')
  const green = await uploadPng(ume.page, id, '#1a7f37')
  const d0 = await read(ume.page, id)
  const [, s2, s3, s4] = d0.slides.map((s) => s.id)
  await edit(ume.page, id, [
    { op: 'add_slide', after: s4, layout: 'image_left', slots: { title: '画像のスライド', body: '画像の横' } },
  ])
  const d1 = await read(ume.page, id)
  const s5 = d1.slides[4]!.id
  await edit(ume.page, id, [
    { op: 'set_slot', slide: s5, slot: 'image', markdown: `![青い図](attachment:${blue})` },
    { op: 'set_slot', slide: s2!, slot: 'body', markdown: 'V1-ONLY-BODY' },
    // 4枚め（区切り）に、画像の左の型の画像を入れてから、型を戻しておく（隠れた欄の画像）。
    { op: 'set_layout', slide: s4!, layout: 'image_right' },
  ])
  await edit(ume.page, id, [
    { op: 'set_slot', slide: s4!, slot: 'image', markdown: `![赤い図](attachment:${red})` },
    { op: 'set_slot', slide: s4!, slot: 'body', markdown: 'HIDDEN-BODY-ON-SECTION' },
  ])
  await edit(ume.page, id, [{ op: 'set_layout', slide: s4!, layout: 'section' }])
  // 版1。
  const v1 = await saveVersion(ume.page, id)
  // 版1の後: 3枚めを消し、2枚めの本文を変え、5枚めの画像を緑に替える。版2。
  await edit(ume.page, id, [
    { op: 'delete_slide', slide: s3! },
    { op: 'set_slot', slide: s2!, slot: 'body', markdown: 'V2-BODY' },
    { op: 'set_slot', slide: s5, slot: 'image', markdown: `![緑の図](attachment:${green})` },
  ])
  await saveVersion(ume.page, id)
  // 版にしていない変更が出ないことは、API のテスト（attachments.slides.test.ts）で見る（最新のリンクを作ると、その時の中身が
  // 版になるため、ここでは確かめられない）。
  const pinnedUrl = await link(ume.page, id, v1)
  const latestUrl = await link(ume.page, id)

  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 860 } })
  const external: string[] = []
  const problems: string[] = []
  const host = new URL(REAL).host
  // T2b-8: 新しい形のリンク（/s#印）。どの要求の道にも Referer にも、印が出ない（`#` の後ろは要求に入らない）。
  const tokens = [pinnedUrl, latestUrl].map((u) => u.split('#')[1] as string)
  for (const tk of tokens) expect(tk).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const leaks: string[] = []
  const signedFiles: string[] = []
  visitor.on('request', (req) => {
    const url = new URL(req.url())
    if (url.protocol.startsWith('http') && url.host !== host) external.push(req.url())
    const plain = req.url().split('#')[0] as string
    const referer = req.headers().referer ?? ''
    for (const tk of tokens) if (plain.includes(tk) || referer.includes(tk)) leaks.push(plain)
    if (url.pathname.startsWith('/s/~/f/')) signedFiles.push(url.pathname)
  })
  const pub = await visitor.newPage()
  pub.on('pageerror', (err) => problems.push(String(err)))
  const allIds = [blue, red, green]

  async function visit(url: string) {
    const token = url.split('#')[1]
    const answer = pub.waitForResponse(
      (r) => new URL(r.url()).pathname === '/s/~/content' && r.request().headers()['x-link-token'] === token,
    )
    await pub.goto(url)
    const json = await (await answer).text()
    await expect(pub.getByRole('heading', { level: 1, name: '公開のデッキ' })).toBeVisible()
    await expect(pub.getByTestId('public-slides')).toBeVisible()
    return json
  }
  async function loadedImages() {
    const imgs = pub.getByTestId('public-slides').locator('img.slide-image')
    await expect
      .poll(() => imgs.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).complete)), { timeout: 10_000 })
      .toBe(true)
    return imgs.evaluateAll((els) =>
      els.map((e) => ({ id: e.getAttribute('data-attachment'), w: (e as HTMLImageElement).naturalWidth })),
    )
  }
  /**
   * 中身の答えの画像の組と、添付の経路が 200 で出す組（L11 (b)）。古い形の添付の道（`/s/<印>/attachments/…`）は、新しい印でも
   * 生きている（T2b-8）ので、そこで組を数える（この確かめの要求だけは、わざと印を道に入れる。漏れの数からは外す）。
   */
  async function sameVersion(json: string, url: string) {
    const inContent = allIds.filter((x) => json.includes(x)).sort()
    const served: string[] = []
    const oldForm = url.replace('/s#', '/s/')
    for (const x of allIds) {
      const before = leaks.length
      const status = await pub.evaluate(async (u) => (await fetch(u)).status, `${oldForm}/attachments/${x}`)
      leaks.splice(before)
      if (status === 200) served.push(x)
      else expect(status).toBe(404)
    }
    expect(served.sort()).toEqual(inContent)
    return inContent
  }

  // 最新のリンク（版2）。
  const latest = await visit(latestUrl)
  for (const secret of [
    'V1-ONLY-BODY',
    'HIDDEN-BODY-ON-SECTION',
    '右の本文',
    '三枚め',
    red,
    blue,
    ...d1.slides.map((s) => s.id),
  ]) {
    expect(latest, `the latest answer leaks ${secret}`).not.toContain(secret)
  }
  expect(latest).toContain('V2-BODY')
  expect(await sameVersion(latest, latestUrl)).toEqual([green])
  await expect(pub.getByTestId('slide-picture')).toHaveCount(4)
  const pageText = (await pub.locator('main').textContent()) ?? ''
  for (const secret of ['V1-ONLY-BODY', 'HIDDEN-BODY-ON-SECTION', '右の本文']) expect(pageText).not.toContain(secret)
  expect(await loadedImages()).toEqual([{ id: green, w: 320 }])
  if (SHOTS) await pub.screenshot({ path: `${SHOTS}/TL-5_04_公開リンク_最新.png`, fullPage: true })
  await pub.getByTestId('public-present').click()
  await presentToTheEnd(pub, 4, SHOTS ? 'TL-5_05_公開リンクの発表' : undefined)

  // 固定の版のリンク（版1）: 5枚、版1の中身と画像。隠れた欄は、版1でも出ない。
  const pinned = await visit(pinnedUrl)
  expect(pinned).toContain('V1-ONLY-BODY')
  expect(pinned).toContain('右の本文')
  for (const secret of ['V2-BODY', 'HIDDEN-BODY-ON-SECTION', red, green]) {
    expect(pinned, `the pinned answer leaks ${secret}`).not.toContain(secret)
  }
  expect(await sameVersion(pinned, pinnedUrl)).toEqual([blue])
  await expect(pub.getByTestId('slide-picture')).toHaveCount(5)
  expect(await loadedImages()).toEqual([{ id: blue, w: 320 }])
  if (SHOTS) await pub.screenshot({ path: `${SHOTS}/TL-5_06_公開リンク_固定の版.png`, fullPage: true })
  // 1枚を押すと、その1枚から見せる。
  await pub.getByRole('button', { name: /^5 枚め: 画像のスライド/ }).click()
  await expect(count(pub)).toHaveText('5 / 5')
  await expect(presenter(pub).locator('img.slide-image')).toHaveAttribute('data-attachment', blue)
  await pub.keyboard.press('Escape')
  await expect(presenter(pub)).toHaveCount(0)

  // 暗い画面でも、同じ並び（写真だけ）。
  if (SHOTS) {
    await pub.emulateMedia({ colorScheme: 'dark' })
    await pub.reload()
    await expect(pub.getByTestId('public-slides')).toBeVisible()
    await pub.screenshot({ path: `${SHOTS}/TL-5_07_公開リンク_暗い画面.png` })
  }

  expect(external).toEqual([])
  expect(problems).toEqual([])
  expect(leaks).toEqual([])
  expect(signedFiles.length).toBeGreaterThanOrEqual(2) // 画像は署名の道で取った
  await visitor.close()
  done(ume)
  await ume.context.close()
})
