// TL-4: スライドの直す画面（本物の部屋・D1。2つ目のサーバー 8798。SPEC v07 5.4 の TL-4 の判定）。
//   - 2人が同じ欄に同時に打っても、文字が消えない
//   - エージェントの書き込み（slides_edit と同じ HTTP の経路）が画面に出る
//   - キーボードだけで、足す・移る・並べ替える
//   - 読むだけの人は直せない
// 部屋の中身は、slides_read と同じ HTTP の経路（GET /api/slides/:id）で読む。ログインと共有は、ボードのテストの道具。
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, MIO, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

interface ReadSlot {
  name: string
  markdown: string
}
interface ReadSlide {
  id: string
  number: number
  layout: string
  slots: ReadSlot[]
  hidden_slots?: string[]
}
interface ReadDeck {
  version: number
  slides: ReadSlide[]
}

async function createDeck(page: Page): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'スライドの試し',
    slides: [
      { layout: 'title', slots: { title: '表紙', subtitle: '副題' } },
      { layout: 'content', slots: { title: '二枚め', body: '最初の段落' } },
      { layout: 'two_column', slots: { title: '三枚め', body: '左', body2: '右' } },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}

const read = async (page: Page, id: string) => (await api<ReadDeck>(page, 'GET', `/api/slides/${id}`)).json
const slot = (deck: ReadDeck, n: number, name: string) =>
  deck.slides[n - 1]?.slots.find((s) => s.name === name)?.markdown ?? ''
const titlesOf = (deck: ReadDeck) => deck.slides.map((s) => slot(deck, s.number, 'title').trim())

async function openSlides(side: Side, id: string) {
  await side.page.goto(`${REAL}/l/${id}`)
  await expect(side.page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  await expect(side.page.getByRole('textbox', { name: '1 枚めの題' })).toBeVisible()
}

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const field = (page: Page, n: number, slot: string) => page.getByRole('textbox', { name: `${n} 枚めの${slot}` })
/** 2 枚めの本文の字（相手のカーソルの札を除く）。 */
const withoutCarets = (page: Page) =>
  field(page, 2, '本文').evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    for (const caret of copy.querySelectorAll('.doc-caret')) caret.remove()
    return copy.textContent ?? ''
  })

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
  }
  for (const s of sides) await s.context.close()
}

test('two people typing in the same field at the same time lose no characters', async ({ browser }) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openSlides(ume, id)
  await openSlides(haruka, id)

  for (const side of [ume, haruka]) {
    await option(side.page, 2).click()
    await expect(field(side.page, 2, '本文')).toBeVisible()
  }
  // 2人とも、同じ段落の終わりに置く。
  for (const side of [ume, haruka]) {
    await field(side.page, 2, '本文').click()
    await side.page.keyboard.press('End')
  }
  // 「どのスライドにいるか」: 相手の名前が出る。
  await expect(ume.page.getByTestId('slides-peers-here')).toHaveText('はるか がこのスライドにいます')
  await expect(haruka.page.getByTestId('slides-peers-here')).toHaveText('うめ がこのスライドにいます')

  const a = 'うめが打つ文字です。'
  const b = 'はるかの文です。'
  await Promise.all([ume.page.keyboard.type(a, { delay: 35 }), haruka.page.keyboard.type(b, { delay: 45 })])
  // 2人の画面と部屋が同じになり、どちらの文字も全部ある。
  await expect
    .poll(async () => {
      const [x, y] = await Promise.all([withoutCarets(ume.page), withoutCarets(haruka.page)])
      return x === y ? x : `differs: ${x} | ${y}`
    })
    // 頭で合わせる（「differs: …」も「最初の段落」を含むので、前の形では、そろう前に通っていた）。比べるのは、相手のカーソルの
    // 札（名前）を除いた字（札は画面ごとに違う所に出る）。どちらも TY-1 で届く間が延びて分かった。
    .toMatch(/^最初の段落/)
  const deck = await read(ume.page, id)
  const body = slot(deck, 2, 'body')
  for (const ch of [...a, ...b]) expect(body).toContain(ch)
  expect(body.replace(/\s/g, '').length).toBe(`最初の段落${a}${b}`.length)
  // それぞれの打った順は崩れない（相手の字が間に入ることはあるが、自分の字の並びは保つ）。
  const onlyA = [...body].filter((c) => a.includes(c) && !b.includes(c)).join('')
  expect(onlyA).toBe([...a].filter((c) => !b.includes(c)).join(''))
  // 相手のカーソルの札が、その欄の中に出る。
  await expect(ume.page.locator('.slide-slot .doc-caret-flag', { hasText: 'はるか' })).toBeVisible()
  await done(ume, haruka)
})

test("an agent's write (slides_edit) shows on the open screen, next to a person's typing", async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  await option(ume.page, 2).click()
  await field(ume.page, 2, '題').click()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type('（人）')
  const before = await read(ume.page, id)
  const slideId = before.slides[1]!.id
  const res = await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: before.version,
    ops: [
      { op: 'set_slot', slide: slideId, slot: 'body', markdown: '- エージェントの項目\n- もう一つ' },
      { op: 'add_slide', after: slideId, layout: 'section', slots: { title: 'エージェントが足した区切り' } },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await expect(field(ume.page, 2, '本文')).toContainText('エージェントの項目')
  await expect(field(ume.page, 2, '題')).toHaveText('二枚め（人）')
  await expect(rail(ume.page).getByRole('option')).toHaveCount(4)
  await expect(option(ume.page, 3)).toHaveAttribute('aria-label', /3 枚め、区切り: エージェントが足した区切り/)
  await done(ume)
})

test('keyboard only: add, move between and reorder slides', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  const page = ume.page
  // 並びへ: 1枚めの絵に焦点を入れる（Tab で止まるのは、今のスライドの1つ）。
  await option(page, 1).focus()
  await page.keyboard.press('ArrowDown')
  await expect(option(page, 2)).toHaveAttribute('aria-selected', 'true')
  await expect(option(page, 2)).toBeFocused()
  // 並べ替え: Alt+↓ で「二枚め」を後ろへ。
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(async () => titlesOf(await read(page, id))).toEqual(['表紙', '三枚め', '二枚め'])
  await expect(option(page, 3)).toBeFocused()
  // 足す: 道具の帯の「スライドを足す」→ Enter でメニュー → 「題と本文」
  await page.getByRole('toolbar', { name: 'スライドの道具' }).getByRole('button', { name: 'スライドを足す' }).focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // Enter で開くと、最初の項目（表紙）に焦点。2つ下が「題と本文」。
  // 1つ押すごとに、焦点が移ったのを待つ（続けて押すと、Radix の焦点の移りと競う）。
  await expect(menu.getByRole('menuitem', { name: '表紙' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: '区切り' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: '題と本文' })).toBeFocused()
  await page.keyboard.press('Enter')
  // 足したスライドの題に焦点が入り、そのまま打てる。
  await expect(field(page, 4, '題')).toBeFocused()
  await page.keyboard.type('キーで足した')
  await expect.poll(async () => titlesOf(await read(page, id))).toEqual(['表紙', '三枚め', '二枚め', 'キーで足した'])
  // Esc で並びへ戻り、Alt+↑ で前へ。
  await page.keyboard.press('Escape')
  await expect(option(page, 4)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(async () => titlesOf(await read(page, id))).toEqual(['表紙', '三枚め', 'キーで足した', '二枚め'])
  // 消して、Ctrl+Z で戻す（新しいスライドとして足し直す）。
  await page.keyboard.press('Delete')
  await expect.poll(async () => titlesOf(await read(page, id))).toEqual(['表紙', '三枚め', '二枚め'])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => titlesOf(await read(page, id))).toEqual(['表紙', '三枚め', 'キーで足した', '二枚め'])
  await done(ume)
})

test('a viewer can look through the slides but cannot change them', async ({ browser }) => {
  const mio = await signIn(browser, MIO)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await share(ume.page, id, MIO, 'viewer')
  await openSlides(mio, id)
  const page = mio.page
  await expect(page.getByRole('toolbar', { name: 'スライドの道具' })).toHaveCount(0)
  await expect(field(page, 1, '題')).toHaveAttribute('aria-readonly', 'true')
  await field(page, 1, '題').click()
  await page.keyboard.type('書けない')
  await option(page, 1).focus()
  await page.keyboard.press('ArrowDown')
  await expect(option(page, 2)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Alt+ArrowDown')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Control+d')
  await page.waitForTimeout(500)
  const deck = await read(ume.page, id)
  expect(titlesOf(deck)).toEqual(['表紙', '二枚め', '三枚め'])
  await expect(page.getByText('読むだけで開いています。', { exact: true })).toBeVisible()
  await done(mio, ume)
})

// TL-4a（SPEC v07 5.5 L10）: 画像の欄に上げる。上げた画像は、そのデッキの添付の経路から読める。閲覧の人にも出るが、ボタンは
// 出ない。ほかのデッキの添付の ID は、エージェントの書き込みでも断られる。
test('an editor uploads an image into an image slot; it shows for a viewer; another deck’s image ID is refused', async ({
  browser,
}) => {
  const mio = await signIn(browser, MIO)
  const ume = await signIn(browser, UME)
  const made = await api<{ id: string }>(ume.page, 'POST', '/api/slides', {
    title: '画像の試し',
    slides: [{ layout: 'image_left', slots: { title: '画像の枚', body: '説明' } }],
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const id = made.json.id
  await share(ume.page, id, MIO, 'viewer')
  await openSlides(ume, id)
  const imageSlot = ume.page.getByTestId('slot-image')
  const png = await ume.page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const g = canvas.getContext('2d') as CanvasRenderingContext2D
    g.fillStyle = '#1f6feb'
    g.fillRect(0, 0, 320, 180)
    return canvas.toDataURL('image/png').split(',')[1] as string
  })
  const chooser = ume.page.waitForEvent('filechooser')
  await imageSlot.getByRole('button', { name: '画像を選ぶ' }).click()
  await (await chooser).setFiles({ name: '売上の図.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const shown = imageSlot.locator('img.slide-image')
  await expect
    .poll(() => shown.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 10_000 })
    .toBe(320)
  await expect(shown).toHaveAttribute('alt', '売上の図')
  const src = (await shown.getAttribute('src')) as string
  expect(src).toMatch(new RegExp(`^/api/artifacts/${id}/attachments/[0-9a-f]{32}$`))
  const ref = src.split('/').pop() as string
  await expect.poll(async () => slot(await read(ume.page, id), 1, 'image')).toBe(`![売上の図](attachment:${ref})`)
  await expect(imageSlot.getByRole('button', { name: '画像を替える' })).toBeVisible()

  // 閲覧の人: 画像は出る。上げる・外すボタンは無い。上げる経路も断る。
  await openSlides(mio, id)
  const mioSlot = mio.page.getByTestId('slot-image')
  await expect
    .poll(() => mioSlot.locator('img.slide-image').evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(320)
  await expect(mioSlot.getByRole('button')).toHaveCount(0)
  const refused = await mio.page.evaluate(async (deck) => {
    const res = await fetch(`/api/artifacts/${deck}/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
    })
    return res.status
  }, id)
  expect(refused).toBe(403)

  // ほかのデッキに、この画像の ID を書こうとしても断られる（そのデッキには上げていないため）。
  const other = await api<{ id: string }>(ume.page, 'POST', '/api/slides', {
    title: 'ほかのデッキ',
    slides: [{ layout: 'image_left', slots: { title: 'x' } }],
  })
  const otherDeck = await read(ume.page, other.json.id)
  // 画面の外から送る（断られた答えを、画面の誤りの記録に出さないため）。ログインの印と Origin は、画面と同じ。
  const steal = await ume.context.request.post(`${REAL}/api/slides/${other.json.id}/edit`, {
    headers: { Origin: REAL, 'Content-Type': 'application/json' },
    data: {
      base_version: otherDeck.version,
      ops: [{ op: 'set_slot', slide: otherDeck.slides[0]!.id, slot: 'image', markdown: `![x](attachment:${ref})` }],
    },
  })
  expect(steal.status()).toBe(422)
  expect(((await steal.json()) as { error: string }).error).toBe('attachment_not_found')
  expect(slot(await read(ume.page, other.json.id), 1, 'image')).toBe('')
  await done(mio, ume)
})

// 日本語入力の保留（SPEC v07 3b 章 V6、5.5 の L8 の終わり: 「日本語入力の保留」の確かめは画面の仕組みなので TL-4 で）。
// 変換は Chromium の Input.imeSetComposition（本物の日本語入力ではない。doc-ime.spec.ts と同じやり方）。変換の途中に、
// 同じ欄の同じ段落へ、ほかの人の文字とエージェントの書き込み（別の欄）が届く。変換中は当てずに待ち、確定の後に当てる。
test('Japanese input in a field: changes from others wait until the word is committed, and nothing is lost', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP の変換は Chromium だけ')
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openSlides(ume, id)
  await openSlides(haruka, id)
  for (const side of [ume, haruka]) {
    await option(side.page, 2).click()
    await field(side.page, 2, '本文').click()
    await side.page.keyboard.press('End')
  }
  const cdp = await ume.context.newCDPSession(ume.page)
  for (const r of ['に', 'にほ', 'にほんご']) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await ume.page.waitForTimeout(60)
  }
  // 変換の途中に: はるかが同じ段落に打つ。エージェントが題を書き換える。
  await haruka.page.keyboard.type('【は】', { delay: 20 })
  const before = await read(haruka.page, id)
  const res = await api(haruka.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: before.version,
    ops: [{ op: 'set_slot', slide: before.slides[1]!.id, slot: 'title', markdown: 'エージェントの題' }],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await ume.page.waitForTimeout(400)
  // うめの画面は、変換中は相手の変更を当てない（読みが崩れない）。
  await expect(field(ume.page, 2, '本文')).not.toContainText('【は】')
  await expect(field(ume.page, 2, '題')).toHaveText('二枚め')
  await cdp.send('Input.insertText', { text: '日本語を' })
  // 確定の後: 全部が当たり、部屋とはるかの画面にも、確定した語が1つだけ入る。
  await expect(field(ume.page, 2, '題')).toHaveText('エージェントの題')
  await expect(field(ume.page, 2, '本文')).toContainText('【は】')
  await expect(field(ume.page, 2, '本文')).toContainText('日本語を')
  await expect.poll(async () => slot(await read(ume.page, id), 2, 'body')).toMatch(/日本語を/)
  const body = slot(await read(ume.page, id), 2, 'body')
  expect(body.split('日本語を').length).toBe(2)
  expect(body).toContain('【は】')
  expect(body).not.toMatch(/[にほんご]/)
  await expect(field(haruka.page, 2, '本文')).toContainText('日本語を')
  await done(ume, haruka)
})

// SPEC v07 L9 の判定: 見出し・表・画像を貼っても、部屋に断られず、打った文が残る。
test('pasting a heading, a table and an image into a field is narrowed (the table stays, TQ-12), the room accepts it, and typing goes on', async ({
  browser,
  browserName,
}) => {
  // 作り物の貼り付け（`ClipboardEvent` に `clipboardData` を入れる形）は、Firefox では中身が渡らない（試し方の都合。TL-6 の
  // 9章）。狭める仕組みは、Chromium のこの1本と、部品のテスト（slot-editor）で確かめる（SPEC v07 5.5 の L12 (3)）。
  test.skip(browserName === 'firefox', 'Firefox では、作り物の ClipboardEvent に clipboardData が渡らない')
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  await option(ume.page, 2).click()
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('End')
  await ume.page.keyboard.type('前の文')
  const connections = ume.connections()
  await field(ume.page, 2, '本文').evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData(
      'text/html',
      '<h2>貼った見出し</h2><table><tr><td>セルの文</td></tr></table><img src="data:image/png;base64,iVBORw0KGgo=" alt="絵"><hr><blockquote><p>引用の文</p></blockquote>',
    )
    dt.setData('text/plain', '貼った見出し セルの文 引用の文')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(ume.page.getByText('この欄では使えない部品を外して、文字だけを貼り付けました。')).toBeVisible()
  await ume.page.keyboard.type('後の文')
  await expect
    .poll(async () => slot(await read(ume.page, id), 2, 'body'))
    .toMatch(/貼った見出し[\s\S]*セルの文[\s\S]*引用の文[\s\S]*後の文/)
  const body = slot(await read(ume.page, id), 2, 'body')
  expect(body).toContain('前の文')
  // 本文の欄は表を持てる（TQ-10・TQ-12）。見出し・画像・線・引用は、文字だけになる。
  expect(body).toMatch(/^\|.*セルの文.*\|$/m)
  expect(body).not.toMatch(/^#|!\[|^>|^---$/m)
  // 部屋に断られていない（つなぎ直していない。捨てた文字の知らせが無い）。
  expect(ume.connections()).toBe(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  await done(ume)
})

// SPEC v07 L9 の判定: 上限いっぱいの欄に2人が同時に足して、片方が部屋に断られたとき、その人の未送信の文が本人に見える。
// 「同時」を決まった形で起こすため、はるかの接続を部屋の前で中継し、うめが打つ間だけ、両向きの通信を止めておく。
test('two people fill a nearly full field at once: the one the room refuses sees the words that were not saved', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  const deck0 = await read(ume.page, id)
  const filled = await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck0.version,
    ops: [{ op: 'set_slot', slide: deck0.slides[1]!.id, slot: 'body', markdown: 'あ'.repeat(4994) }],
  })
  expect(filled.status, JSON.stringify(filled.json)).toBe(200)
  let hold = false
  const toServer: (string | Buffer)[] = []
  const toPage: (string | Buffer)[] = []
  let release = () => {}
  await haruka.page.routeWebSocket(/\/room\?/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((m) => (hold ? toServer.push(m) : server.send(m)))
    server.onMessage((m) => (hold ? toPage.push(m) : ws.send(m)))
    release = () => {
      hold = false
      for (const m of toServer.splice(0)) server.send(m)
      for (const m of toPage.splice(0)) ws.send(m)
    }
  })
  await openSlides(ume, id)
  await openSlides(haruka, id)
  for (const side of [ume, haruka]) {
    await option(side.page, 2).click()
    await field(side.page, 2, '本文').click()
    await side.page.keyboard.press('End')
  }
  // 残り 6 字の所へ、2人が 4 字ずつ足す（どちらの画面でも、手元では上限の内）。
  await expect(ume.page.getByTestId('slides-chars-left')).toContainText('残り 6 字')
  hold = true
  await ume.page.keyboard.type('うめうめ', { delay: 20 })
  await expect.poll(async () => slot(await read(ume.page, id), 2, 'body')).toContain('うめうめ')
  await haruka.page.keyboard.type('はるはる', { delay: 20 })
  release()
  // はるかの分は、部屋が上限で断る → はるかに「保存できなかった文字」が出て、その文が読める。
  const alert = haruka.page.getByRole('alert', { name: '保存できなかった文字があります' })
  await expect(alert).toBeVisible({ timeout: 15_000 })
  await expect(alert.getByRole('textbox')).toHaveValue(/は/)
  const body = slot(await read(ume.page, id), 2, 'body')
  expect([...body.trim()].length).toBeLessThanOrEqual(5000)
  expect(body).toContain('うめうめ')
  // つなぎ直した後、はるかの画面は部屋の中身にそろう。
  await expect(field(haruka.page, 2, '本文')).toContainText('うめうめ')
  await ume.context.close()
  await haruka.context.close()
})

// SPEC v07 L9 (4) の判定（字数の上限の端。報告の 8章: 部屋が1回ごとの更新で上限を断るので、変換中も、上限を越える分だけは
// 止める）: 変換中に上限に届いても、部屋に断られず（接続が切れず、打った文を失わず）、上限までの文が残り、知らせが出る。
test('Japanese input at the character limit: the room never refuses it, the words up to the limit stay, a note says why, and input goes on normally', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP の変換は Chromium だけ')
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  const deck0 = await read(ume.page, id)
  await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck0.version,
    ops: [{ op: 'set_slot', slide: deck0.slides[1]!.id, slot: 'body', markdown: 'あ'.repeat(4998) }],
  })
  await openSlides(ume, id)
  await option(ume.page, 2).click()
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('Control+End')
  const connections = ume.connections()
  const cdp = await ume.context.newCDPSession(ume.page)
  for (const r of ['に', 'にほ', 'にほん', 'にほんご']) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await ume.page.waitForTimeout(60)
  }
  await expect(ume.page.getByText('1つの欄は 5000 字までです。')).toBeVisible()
  await cdp.send('Input.insertText', { text: '日本語' })
  await ume.page.waitForTimeout(500)
  // 部屋は上限の内のまま。断られていない（つなぎ直していない、捨てた文字の知らせが無い）。
  const body = slot(await read(ume.page, id), 2, 'body').trim()
  expect([...body].length).toBeLessThanOrEqual(5000)
  expect(ume.connections()).toBe(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  // 画面と部屋は同じ（画面にだけ残った文字が無い）。
  await expect
    .poll(async () => ((await field(ume.page, 2, '本文').textContent()) ?? '').replace(/\s/g, ''))
    .toBe(slot(await read(ume.page, id), 2, 'body').replace(/\s/g, ''))
  // 止めた後も、ふつうに使える（L9 の判定）: 上限の欄でもう一度変換して、取り消す。
  const before = slot(await read(ume.page, id), 2, 'body')
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('Control+End')
  for (const r of ['か', 'かん']) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await ume.page.waitForTimeout(60)
  }
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await cdp.send('Input.insertText', { text: '' })
  await ume.page.waitForTimeout(300)
  expect(slot(await read(ume.page, id), 2, 'body')).toBe(before)
  // ほかの欄（題）に、続けて変換して確定できる。
  await field(ume.page, 2, '題').click()
  await ume.page.keyboard.press('End')
  for (const r of ['だい', 'だいめ']) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await ume.page.waitForTimeout(60)
  }
  await cdp.send('Input.insertText', { text: '題目' })
  await ume.page.keyboard.type('です')
  await expect.poll(async () => slot(await read(ume.page, id), 2, 'title').trim()).toBe('二枚め題目です')
  expect(ume.connections()).toBe(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  await done(ume)
})

// コードレビュー TL-4 の1往復め（中）: 欄の取り消しで、消した文を戻すと上限を越えるときは、行わずに知らせる（部屋に断られない）。
test('undo that would bring a field past the character limit is refused, not sent to the room', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  const deck0 = await read(ume.page, id)
  const slideId = deck0.slides[1]!.id
  await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck0.version,
    ops: [{ op: 'set_slot', slide: slideId, slot: 'body', markdown: 'あ'.repeat(4990) }],
  })
  await openSlides(ume, id)
  await option(ume.page, 2).click()
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('Control+End')
  // うめが全部（4,990 字）を消す（取り消しの記録に入る）。
  await ume.page.keyboard.press('ControlOrMeta+a')
  await ume.page.keyboard.press('Backspace')
  await expect.poll(async () => slot(await read(ume.page, id), 2, 'body')).not.toContain('あ')
  // エージェントが 100 字を書く。
  const deck1 = await read(ume.page, id)
  const res = await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck1.version,
    ops: [{ op: 'set_slot', slide: slideId, slot: 'body', markdown: 'い'.repeat(100) }],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await expect(field(ume.page, 2, '本文')).toContainText('いいい')
  const connections = ume.connections()
  // うめが取り消す → 戻すと 5,090 字になるので、行わない。
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('ControlOrMeta+z')
  await expect(ume.page.getByText('1つの欄は 5000 字までです。')).toBeVisible()
  await ume.page.waitForTimeout(300)
  expect([...slot(await read(ume.page, id), 2, 'body').trim()].length).toBe(100)
  expect(ume.connections()).toBe(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  await done(ume)
})
