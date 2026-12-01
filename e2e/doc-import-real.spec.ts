// T2b-11: 取り込み（Markdown・Word → 新しい文書）を、本物の Worker（本物の部屋・D1・R2。2つ目のサーバー）で通して確かめる。
// - 一覧の「取り込む」から開く窓。取り込みの部品（mammoth）は、ファイルを選んだ時にだけ読み込む。
// - スクリプト入りの HTML を含む Word、文字に HTML の形がある Word、危ないリンクで、本体の画面に何も起きない。
// - 画像は添付に上がり、文書に出る。落としたものは、窓の中に一覧で出る。
// - 5 MiB を越えるもの・zip 爆弾・壊れたファイルは、何も作らずに断る。外への通信は無い。
// - キーボードだけで開け、Esc で閉じると、焦点が押したタイルへ戻る。
// 見本のファイルは、テストの中でメモリーに作る（ディスクに書かない）。窓の絵は test-results/t2b11-*（報告に使う）。
import { expect, type Page, test } from '@playwright/test'
import { hyperlink, imageRel, linkRel, makeDocx, para, picture, PNG } from '../packages/web/src/doc/import/testing'
import { api, REAL, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const OUT = 'test-results/t2b11'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** 悪い部品の入った Word（埋めた HTML にスクリプト、文字に HTML の形、危ないリンク、画像、EMF）。 */
function nastyDocx(): Buffer {
  return Buffer.from(
    makeDocx({
      body:
        para('週の報告', 'Title') +
        para('本文の段落。<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>') +
        hyperlink('rL1', '危ないリンク') +
        hyperlink('rL2', '良いリンク') +
        picture('rI1', '青い四角') +
        picture('rI2', 'EMF の絵') +
        '<w:altChunk r:id="rA"/>',
      rels:
        linkRel('rL1', 'javascript:window.__pwned=3') +
        linkRel('rL2', 'https://example.com/') +
        imageRel('rI1', 'media/a.png') +
        imageRel('rI2', 'media/b.emf') +
        '<Relationship Id="rA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="x.html"/>',
      files: {
        'word/media/a.png': PNG,
        'word/media/b.emf': new Uint8Array([1, 0, 0, 0, 0x20, 0x45, 0x4d, 0x46]),
        'word/x.html':
          '<html><body><script>window.__pwned=4</script><img src=x onerror="window.__pwned=5">埋めた HTML</body></html>',
      },
    }),
  )
}

async function openImport(page: Page) {
  await page.getByRole('button', { name: /^取り込む/ }).click()
  const dialog = page.getByRole('dialog', { name: 'ファイルから取り込む' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function choose(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer })
}

const docCount = async (page: Page) =>
  (await api<{ items: unknown[] }>(page, 'GET', '/api/artifacts?filter=all&kind=doc')).json.items.length

test('Word と Markdown から文書を作る。悪い部品は動かず入らず、落としたものを一覧で見せる。上限を越えるものは断る', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME)
  const p = ume.page
  const created: string[] = []
  await p.evaluate(() => {
    ;(window as unknown as { __pwned: number }).__pwned = 0
  })
  const scripts: string[] = []
  p.on('request', (r) => {
    if (r.resourceType() === 'script') scripts.push(new URL(r.url()).pathname)
  })
  const before = await p.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))
  const runChunk = (names: string[]) => names.filter((n) => /\/assets\/run-[^/]+\.js$/.test(n))
  expect(runChunk(before)).toEqual([])

  // キーボードだけで開く（タイルへ焦点を移して Enter）。Esc で閉じると、焦点がタイルへ戻る。
  const tile = p.getByRole('button', { name: /^取り込む/ })
  await tile.focus()
  await p.keyboard.press('Enter')
  const dialog = p.getByRole('dialog', { name: 'ファイルから取り込む' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'ファイルを選ぶ' })).toBeVisible()
  // 窓を開いただけでは、取り込みの部品を読み込まない。
  expect(runChunk(scripts)).toEqual([])
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${OUT}-dialog.png` })
  await p.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(tile).toBeFocused()

  const start = await docCount(p)

  // 上限を越えるもの・zip 爆弾・壊れたもの: 何も作らずに断る（窓はそのまま）。
  await openImport(p)
  await choose(p, '大きい.md', 'text/markdown', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))
  await expect(dialog.getByRole('alert')).toHaveText('5 MB を越えるファイルは取り込めません。')
  const bomb = Buffer.from(
    makeDocx({ body: para('x'), files: { 'word/media/zero.bin': new Uint8Array(60 * 1024 * 1024) } }),
  )
  expect(bomb.length).toBeLessThan(1024 * 1024)
  await choose(p, '爆弾.docx', DOCX, bomb)
  await expect(dialog.getByRole('alert')).toHaveText('展開すると大きすぎるため、取り込めません（50 MB まで）。')
  await choose(p, '壊れた.docx', DOCX, Buffer.from('PK\u0003\u0004 not really a zip'))
  await expect(dialog.getByRole('alert')).toHaveText('ファイルを読めませんでした。壊れているか、形が違います。')
  expect(await docCount(p)).toBe(start)

  // Word: 悪い部品入り。窓の中に、落としたものの一覧。
  await choose(p, '報告.docx', DOCX, nastyDocx())
  const done = dialog.getByRole('heading', { name: '「週の報告」を作りました' })
  await expect(done).toBeVisible({ timeout: 20_000 })
  await expect(done).toBeFocused()
  // 取り込みの部品は、ファイルを選んだ時に1度だけ読み込んだ。
  expect(runChunk(scripts).length).toBe(1)
  const list = dialog.getByRole('list', { name: '次のものは、そのままでは入れませんでした:' })
  await expect(list).toContainText('危ないリンク 1 個のリンクを外しました')
  await expect(list).toContainText('使えない形式の画像 1 枚を入れませんでした')
  await expect(list).toContainText('Word の書式・部品')
  await p.screenshot({ path: `${OUT}-result.png` })
  await dialog.getByRole('button', { name: '文書を開く' }).click()
  await expect(p).toHaveURL(/\/d\/[^/]+$/)
  const wordId = new URL(p.url()).pathname.split('/').pop() as string
  created.push(wordId)
  const editor = p.locator('.doc-editor .ProseMirror')
  await expect(editor).toContainText(
    '本文の段落。<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
  )
  await expect(editor).not.toContainText('埋めた HTML')
  await expect(editor.locator('a[href="https://example.com/"]')).toHaveText('良いリンク')
  await expect(editor.locator('a[href^="javascript"]')).toHaveCount(0)
  await expect(editor).toContainText('危ないリンク')
  // 画像は添付に上がって、出る（本物の R2）。
  await expect
    .poll(
      () =>
        p
          .locator('.doc-editor figure.doc-image img')
          .evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length),
      { timeout: 10_000 },
    )
    .toBe(1)
  const images = await api<{ images: unknown[] }>(p, 'GET', `/api/artifacts/${wordId}/attachments`)
  expect(images.json.images.length).toBe(1)
  // 本体の画面では、何も動いていない。
  expect(await p.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0)
  await p.screenshot({ path: `${OUT}-opened.png` })

  // Markdown: 落としたものが無ければ、すぐ開く（題は頭の #）。
  await p.goto(`${REAL}/`)
  await p.evaluate(() => {
    ;(window as unknown as { __pwned: number }).__pwned = 0
  })
  await openImport(p)
  const md = `# 打ち合わせのメモ\n\n- 決めたこと\n- 次にすること\n\n| 項目 | 数 |\n| --- | --: |\n| りんご | 3 |\n\n![四角](data:image/png;base64,${Buffer.from(PNG).toString('base64')})\n`
  await choose(p, 'memo.md', 'text/markdown', Buffer.from(md))
  await expect(p).toHaveURL(/\/d\/[^/]+$/, { timeout: 20_000 })
  created.push(new URL(p.url()).pathname.split('/').pop() as string)
  const memo = await api<{ title: string }>(p, 'GET', `/api/artifacts/${created.at(-1)}`)
  expect(memo.json.title).toBe('打ち合わせのメモ')
  await expect(p.locator('.doc-editor table')).toHaveCount(1)
  await expect
    .poll(() =>
      p
        .locator('.doc-editor figure.doc-image img')
        .evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length),
    )
    .toBe(1)

  // Markdown の HTML とスクリプトは、文字のまま（動かない）。
  await p.goto(`${REAL}/`)
  await openImport(p)
  await choose(
    p,
    'html.md',
    'text/markdown',
    Buffer.from(
      '<script>window.__pwned=6</script>\n\n<img src=x onerror="window.__pwned=7">\n\n[x](javascript:window.__pwned=8)\n',
    ),
  )
  await expect(dialog.getByRole('heading', { name: '「html」を作りました' })).toBeVisible({ timeout: 20_000 })
  await expect(dialog.getByRole('list')).toContainText('危ないリンク 1 個')
  await expect(dialog.getByRole('list')).toContainText('文書に無い書き方')
  await dialog.getByRole('button', { name: '文書を開く' }).click()
  await expect(p).toHaveURL(/\/d\/[^/]+$/)
  created.push(new URL(p.url()).pathname.split('/').pop() as string)
  await expect(p.locator('.doc-editor .ProseMirror')).toContainText('<script>window.__pwned=6</script>')
  expect(await p.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0)

  expect(await docCount(p)).toBe(start + 3)
  expect(ume.external).toEqual([])
  expect(ume.problems).toEqual([])

  // 後始末。
  for (const id of created) expect((await api(p, 'DELETE', `/api/artifacts/${id}`)).status).toBeLessThan(300)
  await ume.context.close()
})
