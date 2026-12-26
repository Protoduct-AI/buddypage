// TE-3（SPEC_doc_rich_v01 4.1〜4.4。S4 の画面、S5、S9）: 本物の Worker（部屋・D1・R2）で、画面から囲み・キャプション・
// 画像の横並び・表の中の画像を入れて直す。キーボードだけで、囲みの種類と並びの順を変えられる（S9）。部屋が受けた中身を
// 読み直して確かめる（決まりに合わない形なら、部屋が断り、読み直すと消えている）。
import { type Browser, expect, type Page, test } from '@playwright/test'

import { keepFormatBarOpen } from './fixtures/doc-api'
import { REAL } from './fixtures/ports'
const OWNER = { email: 'kaede@local.invalid', name: 'かえで' }

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function signIn(browser: Browser, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport })
  // 書式の帯は既定で閉じる（main e832ef7f）。帯の道具を試すので、開いた形から始める。
  await keepFormatBarOpen(context)
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  await page.goto(
    `${REAL}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: '文書の道具' })
const bubble = (page: Page) => page.getByRole('toolbar', { name: '選んだ文字の道具' })
const menusClosed = (page: Page) => expect(page.locator('[role="menu"]')).toHaveCount(0)
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return el?.getAttribute('aria-label') ?? el?.textContent?.trim() ?? ''
  })

/** 焦点が名前 `name` の項目に来るまで `key` を押す。1回押すごとに焦点が移るのを待つ（待たずに続けて押すと、Radix のメニューは押した分を落とす）。 */
async function focusBy(page: Page, key: 'ArrowDown' | 'ArrowRight', name: string, max: number) {
  if (key === 'ArrowDown')
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('role') ?? ''))
      .toMatch(/^menuitem/)
  for (let i = 0; i < max; i++) {
    const before = await focusedName(page)
    if (before === name) break
    await page.keyboard.press(key)
    await expect.poll(() => focusedName(page)).not.toBe(before)
  }
  expect(await focusedName(page)).toBe(name)
}

/** 並びの中の画像の代替の文字（順に）。 */
const rowAlts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>('.doc-editor .doc-gallery figure.doc-image img')].map((i) => i.alt),
  )

async function makePng(page: Page, color: string, label: string): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([c, text]) => {
      const canvas = document.createElement('canvas')
      canvas.width = 360
      canvas.height = 240
      const g = canvas.getContext('2d') as CanvasRenderingContext2D
      g.fillStyle = c
      g.fillRect(0, 0, 360, 240)
      g.fillStyle = '#ffffff'
      g.font = 'bold 40px sans-serif'
      g.fillText(text, 32, 130)
      return canvas.toDataURL('image/png')
    },
    [color, label] as const,
  )
  return Buffer.from(dataUrl.split(',')[1]!, 'base64')
}

/** 部屋が持つ中身（doc_read と同じ HTTP の経路で読んだ Markdown）。読めなければ落とす（黙って飛ばさない）。 */
async function roomMarkdown(page: Page, id: string): Promise<string> {
  const read = await page.evaluate(async (docId) => {
    const res = await fetch(`/api/docs/${docId}`)
    return { status: res.status, json: (await res.json()) as { markdown?: string } }
  }, id)
  expect(read.status, JSON.stringify(read.json)).toBe(200)
  return read.json.markdown ?? ''
}

test('callouts, captions, image rows and an image in a cell from the screen; kind and order by keyboard only', async ({
  browser,
}) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: '表現の道具' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  await a.page.keyboard.type('本番の前に控えを取る。')

  // 1) キーボードだけ: Alt+F10 で帯へ → 右の矢印で「囲み」 → Enter → 下の矢印で「警告」 → Enter。
  await a.page.keyboard.press('Alt+F10')
  await focusBy(a.page, 'ArrowRight', '囲み', 30)
  await a.page.keyboard.press('Enter')
  // キーで開くと Radix が最初の項目へ焦点を置く。それを待ってから ↓（focusBy が待つ）。
  await expect(a.page.getByRole('menuitemradio', { name: 'メモ' })).toBeFocused()
  await focusBy(a.page, 'ArrowDown', '警告', 6)
  await a.page.keyboard.press('Enter')
  await menusClosed(a.page)
  const callout = a.page.locator('.doc-editor .doc-callout[data-callout="warning"]')
  await expect(callout).toHaveCount(1)
  await expect(callout.locator('.doc-callout-name')).toHaveText('警告')
  await expect(callout).toHaveAttribute('role', 'note')
  // 焦点は本文に戻り、続けて打てる。
  await a.page.keyboard.type('今日中に。')
  await expect(callout).toContainText('本番の前に控えを取る。今日中に。')
  // 色は表計算の黄の地（明るい画面）。
  const wash = await callout.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(wash).not.toBe('rgba(0, 0, 0, 0)')
  // 種類をキーボードだけで替える（「ヒント」）。
  await a.page.keyboard.press('Alt+F10')
  await focusBy(a.page, 'ArrowRight', '囲み', 30)
  await a.page.keyboard.press('Enter')
  await expect(a.page.getByRole('menuitemradio', { name: '警告' })).toHaveAttribute('aria-checked', 'true')
  // Home で先頭（メモ）へ、下の矢印でヒントへ（開いた時の焦点の位置に頼らない）。
  await expect
    .poll(() => a.page.evaluate(() => document.activeElement?.getAttribute('role') ?? ''))
    .toMatch(/^menuitem/)
  await a.page.keyboard.press('Home')
  await expect.poll(() => focusedName(a.page)).toBe('メモ')
  await focusBy(a.page, 'ArrowDown', 'ヒント', 6)
  await a.page.keyboard.press('Enter')
  await menusClosed(a.page)
  await expect(a.page.locator('.doc-editor .doc-callout[data-callout="tip"]')).toHaveCount(1)

  // 2) 囲みの後ろに段落を作って、「画像の並び」で3枚を選ぶ → 1つの並び（3列）。
  await body(a.page).focus()
  await a.page.keyboard.press('ArrowDown')
  await a.page.keyboard.press('Enter')
  await a.page.keyboard.press('Enter')
  const files = [
    { name: 'ホーム.png', mimeType: 'image/png', buffer: await makePng(a.page, '#1f6feb', 'Home') },
    { name: '一覧.png', mimeType: 'image/png', buffer: await makePng(a.page, '#2da44e', 'List') },
    { name: '設定.png', mimeType: 'image/png', buffer: await makePng(a.page, '#bf3989', 'Settings') },
  ]
  await toolbar(a.page)
    .getByRole('button', { name: /そのほかの道具/ })
    .click()
  const chooser = a.page.waitForEvent('filechooser')
  await a.page.getByRole('menuitem', { name: '画像の並び' }).click()
  await (await chooser).setFiles(files)
  await expect.poll(() => rowAlts(a.page), { timeout: 20_000 }).toEqual(['ホーム', '一覧', '設定'])
  await expect(a.page.locator('.doc-editor .doc-gallery')).toHaveAttribute('data-cols', '3')

  // 3) 並びの1枚めを選ぶ → 浮く帯の「並び」 → キーボードで「後ろへ」、列を 2 に。
  await a.page.locator('.doc-editor .doc-gallery figure.doc-image').first().click()
  await expect(bubble(a.page)).toBeVisible()
  await expect(bubble(a.page).getByRole('button', { name: '代替の文字' })).toBeVisible()
  await bubble(a.page).getByRole('button', { name: /並び/ }).focus()
  await a.page.keyboard.press('Enter')
  await expect(a.page.getByText('3 枚のうち 1 枚め')).toBeVisible()
  await focusBy(a.page, 'ArrowDown', '後ろへ', 6)
  await a.page.keyboard.press('Enter')
  await menusClosed(a.page)
  await expect.poll(() => rowAlts(a.page)).toEqual(['一覧', 'ホーム', '設定'])
  // 選んだ画像は動いた画像のまま。もう一度開いて列を 2 に（キーボード）。
  await bubble(a.page).getByRole('button', { name: /並び/ }).focus()
  await a.page.keyboard.press('Enter')
  await expect(a.page.getByText('3 枚のうち 2 枚め')).toBeVisible()
  await focusBy(a.page, 'ArrowDown', '2 列', 12)
  await a.page.keyboard.press('Enter')
  await menusClosed(a.page)
  await expect(a.page.locator('.doc-editor .doc-gallery')).toHaveAttribute('data-cols', '2')

  // 4) キャプション（キーボードだけ）: 浮く帯の「キャプション」 → Enter → 打って Enter → 画像の下に出る。焦点は本文へ戻る。
  await bubble(a.page).getByRole('button', { name: 'キャプション' }).focus()
  await a.page.keyboard.press('Enter')
  const input = a.page.getByTestId('image-caption-input')
  await expect(input).toBeFocused()
  await a.page.keyboard.type('最初に開く画面')
  await a.page.keyboard.press('Enter')
  await expect(a.page.getByTestId('image-caption-popover')).toHaveCount(0)
  await expect(a.page.locator('.doc-editor .doc-gallery figcaption').first()).toHaveText('最初に開く画面')

  // 5) 表のセルに画像: 並びの後ろに表を入れ、1つめのセルで「画像」。
  // 画像を選んだまま表を入れると、その画像が表に置き換わる（選んだものを置き換えるふつうの動き）。最後の段落を押してから。
  await a.page.locator('.doc-editor .ProseMirror > p').last().click()
  await expect.poll(() => a.page.evaluate(() => getSelection()?.anchorNode?.nodeName ?? '')).not.toBe('')
  await expect(a.page.locator('.doc-editor .doc-gallery figure.doc-image')).toHaveCount(3)
  await toolbar(a.page).getByRole('button', { name: '表', exact: true }).click()
  await a.page.getByRole('menuitem', { name: '表を入れる（3行3列）' }).click()
  await menusClosed(a.page)
  await a.page.locator('.doc-editor table td, .doc-editor table th').first().click()
  const cellChooser = a.page.waitForEvent('filechooser')
  await toolbar(a.page).getByRole('button', { name: '画像', exact: true }).click()
  await (await cellChooser).setFiles({
    name: 'セル.png',
    mimeType: 'image/png',
    buffer: await makePng(a.page, '#57606a', 'Cell'),
  })
  await expect(a.page.locator('.doc-editor table :is(td, th) figure.doc-image img')).toHaveCount(1, { timeout: 20_000 })

  // 6) 部屋が受けた中身: 読み直すと、囲み・並び（2列、キャプション）・セルの画像が残っている。
  await a.page.waitForTimeout(500)
  await a.page.reload()
  await expect(body(a.page)).toBeEditable()
  await expect(a.page.locator('.doc-editor .doc-callout[data-callout="tip"]')).toHaveCount(1)
  await expect.poll(() => rowAlts(a.page)).toEqual(['一覧', 'ホーム', '設定'])
  await expect(a.page.locator('.doc-editor .doc-gallery')).toHaveAttribute('data-cols', '2')
  await expect(a.page.locator('.doc-editor .doc-gallery figcaption')).toHaveText(['最初に開く画面'])
  await expect(a.page.locator('.doc-editor table :is(td, th) figure.doc-image')).toHaveCount(1)
  const md = await roomMarkdown(a.page, created.id)
  expect(md).toContain('> [!TIP]')
  expect(md).toContain('"最初に開く画面"')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('typing [!NOTE] then Enter as the first line of a quote makes a note callout', async ({ browser }) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: '古い引用' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  // 引用の中で [!NOTE] だけを打って Enter → 囲みになる。
  await toolbar(a.page)
    .getByRole('button', { name: /そのほかの道具/ })
    .click()
  await a.page.getByRole('menuitemcheckbox', { name: '引用' }).click()
  await menusClosed(a.page)
  await a.page.keyboard.type('[!NOTE]')
  await a.page.keyboard.press('Enter')
  await a.page.keyboard.type('中身です')
  const note = a.page.locator('.doc-editor .doc-callout[data-callout="note"]')
  await expect(note).toHaveCount(1)
  await expect(note).toContainText('中身です')
  await expect(note).not.toContainText('[!NOTE]')
  expect(a.problems).toEqual([])
  await a.context.close()
})

// S4（SPEC 10 章）: 幅 320px（640px の画面を 200% に拡げたのと同じ幅）で、編集の画面・印刷・公開リンク・版の画面に、
// 囲み・並び（キャプションつき）・セルの画像が、横にはみ出さずに出る。
const NARROW = { width: 320, height: 720 }

/** 横にはみ出していない（字や画像が画面の外へ出て、横に巻かないと読めない形でない）。 */
async function noSideScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over).toBeLessThanOrEqual(1)
}

/** 囲み・並び・キャプション・セルの画像が `root` の中に見え、並びの画像が幅に収まる。 */
async function richShown(page: Page, root: string) {
  const scope = page.locator(root)
  await expect(scope.locator('[data-callout="warning"]').first()).toBeVisible({ timeout: 20_000 })
  await expect(scope.getByText('最初に開く画面').first()).toBeVisible()
  const width = page.viewportSize()!.width
  // 画像が読み込まれてから測る。
  await expect
    .poll(
      () =>
        scope.locator('img').evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length),
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(4)
  const boxes = await scope.locator('img').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect()
      return { left: r.left, right: r.right, loaded: (e as HTMLImageElement).naturalWidth > 0 }
    }),
  )
  expect(boxes.length).toBeGreaterThanOrEqual(4)
  for (const b of boxes) {
    expect(b.loaded).toBe(true)
    expect(b.left).toBeGreaterThanOrEqual(-1)
    expect(b.right).toBeLessThanOrEqual(width + 1)
  }
}

test('S4: at 320px (200% zoom) the editor, print (the ⌘P form), the public link and the version view show callouts, rows, captions and cell images without side scrolling', async ({
  browser,
}) => {
  const a = await signIn(browser, NARROW)
  const p = a.page
  const made = await p.evaluate(async () => {
    const res = await fetch('/api/docs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '狭い画面の表現', markdown: '始め' }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const id = made.json.id
  const ids: string[] = []
  for (const [color, label] of [
    ['#1f6feb', 'Home'],
    ['#2da44e', 'List'],
    ['#bf3989', 'Settings'],
    ['#57606a', 'Cell'],
  ] as const) {
    const png = await makePng(p, color, label)
    const up = await p.evaluate(
      async ([docId, b64]) => {
        const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
        const res = await fetch(`/api/artifacts/${docId}/attachments`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: bytes,
        })
        return { status: res.status, json: (await res.json()) as { id: string } }
      },
      [id, png.toString('base64')] as const,
    )
    expect(up.status, JSON.stringify(up.json)).toBe(201)
    ids.push(up.json.id)
  }
  const read = await p.evaluate(
    async (docId) => (await (await fetch(`/api/docs/${docId}`)).json()) as { version: number },
    id,
  )
  const markdown = [
    '> [!WARNING]',
    '> 本番の前に控えを取る。長い文が狭い画面で折り返されることを確かめるための、少し長めの一文です。',
    '',
    `![ホーム](attachment:${ids[0]} "最初に開く画面") ![一覧](attachment:${ids[1]}) ![設定](attachment:${ids[2]})`,
    '',
    '| 画面 | 説明 |',
    '| --- | --- |',
    `| ![セル](attachment:${ids[3]}) | セルの中の画像 |`,
  ].join('\n')
  const edit = await p.evaluate(
    async ([docId, version, md]) => {
      const res = await fetch(`/api/docs/${docId}/edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ base_version: version, ops: [{ op: 'insert_after', after: null, markdown: md }] }),
      })
      return { status: res.status, json: await res.json() }
    },
    [id, read.version, markdown] as const,
  )
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)

  // 1) 編集の画面。
  await p.goto(`${REAL}/d/${id}`)
  await expect(body(p)).toBeEditable()
  await expect(p.locator('.doc-editor .doc-gallery figure.doc-image')).toHaveCount(3)
  await expect(p.locator('.doc-editor table :is(td, th) figure.doc-image')).toHaveCount(1)
  await richShown(p, '.doc-editor')
  await noSideScroll(p)

  // 2) 印刷の見た目（⌘P の形。メニューからの PDF の書き出し doc/export/print.ts は通らず、TE-4 の範囲）。
  await p.emulateMedia({ media: 'print' })
  await richShown(p, '.doc-editor')
  await noSideScroll(p)
  await p.emulateMedia({ media: 'screen' })

  // 3) 版の画面（読むだけ）。
  const saved = await p.evaluate(async (docId) => {
    const res = await fetch(`/api/artifacts/${docId}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return { status: res.status, json: (await res.json()) as { versionNo: number } }
  }, id)
  expect(saved.status, JSON.stringify(saved.json)).toBe(201)
  await p.getByRole('button', { name: 'そのほかの操作' }).click()
  await p.getByRole('menuitem', { name: '版の履歴' }).click()
  const panel = p.getByRole('complementary', { name: '版の履歴' })
  await panel.getByRole('button', { name: new RegExp(`^版 ${saved.json.versionNo}（.+）を見る$`) }).click()
  const viewer = p.locator('[data-slot="version-viewer"]')
  await expect(viewer.locator('[data-slot="version-body"]')).toBeVisible({ timeout: 20_000 })
  await richShown(p, '[data-slot="version-body"]')
  await noSideScroll(p)
  await p.keyboard.press('Escape')

  // 4) 公開リンク（ログインしていない人、幅 320px）。
  const link = await p.evaluate(async (docId) => {
    const m = (await (await fetch(`/api/artifacts/${docId}`)).json()) as { metaRev: number }
    const res = await fetch(`/api/artifacts/${docId}/shares`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metaRev: m.metaRev, subject: { type: 'link' } }),
    })
    return (await res.json()) as { url: string }
  }, id)
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: NARROW })
  const pub = await visitor.newPage()
  await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByRole('heading', { level: 1, name: '狭い画面の表現' })).toBeVisible()
  await richShown(pub, 'main')
  await noSideScroll(pub)
  await visitor.close()

  expect(a.problems).toEqual([])
  await a.context.close()
})
