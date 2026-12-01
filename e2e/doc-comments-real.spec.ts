// T2a-8: 本物の Worker（本物の部屋・D1。手元の workerd、2つ目のサーバー 8798）で、コメントのその場の配信を見る。
// 1つ目のタブで選んだ文字にコメントすると、同じ文書を開いている2つ目のタブに、読み直さずに印とスレッドが出る
// （経路が書けた後に部屋へ合図を送り、部屋が権限を聞き直してから接続に配る。画面の備えの読み直しは 60 秒なので、
// 数秒で出るのは合図による）。受け取る人ごとの権限で止めることは、packages/api/src/room/room-comments.test.ts。
import { type Browser, expect, type Page, test } from '@playwright/test'
import { editorText } from './fixtures/doc-api'

import { REAL } from './fixtures/ports'
const OWNER = { email: 'ume@local.invalid', name: 'うめ' }

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function signIn(browser: Browser) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/status of (403|404)\b/.test(msg.text())) problems.push(msg.text())
  })
  await page.goto(
    `${REAL}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const marked = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.doc-editor [data-comment-thread]')].map((n) => n.textContent).join(''),
  )

test('a comment on selected text reaches another open tab through the real room, without reloading', async ({
  browser,
}) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: 'コメントの配信' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  await a.page.keyboard.type('在庫の報告です。大事な言葉があります。')

  const b = await signIn(browser)
  await b.page.goto(`${REAL}/d/${created.id}`)
  await expect.poll(() => editorText(b.page)).toBe('在庫の報告です。大事な言葉があります。')

  // 1つ目のタブで「大事な言葉」を選んで、コメントする。
  await a.page.evaluate(() => {
    const root = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    const text = root.querySelector('p')?.firstChild as Text
    const at = text.data.indexOf('大事な言葉')
    const range = document.createRange()
    range.setStart(text, at)
    range.setEnd(text, at + '大事な言葉'.length)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
  })
  const bubble = a.page.getByRole('toolbar', { name: '選んだ文字の道具' })
  await bubble.getByRole('button', { name: 'コメント' }).click()
  await a.page.getByRole('textbox', { name: '選んだ文字へのコメント' }).fill('本物の部屋で届くか')
  await a.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect.poll(() => marked(a.page)).toBe('大事な言葉')
  // 投稿の後、焦点は頁の外（body）に落ちず、コメントの欄の見出しにある（TF-6）。
  await expect(a.page.getByRole('heading', { name: 'コメント', exact: true })).toBeFocused()

  // 2つ目のタブ: 読み直さずに、数秒で印が出る（備えの読み直しは 60 秒）。
  await expect.poll(() => marked(b.page), { timeout: 8000 }).toBe('大事な言葉')
  await b.page.getByRole('button', { name: 'コメントの欄を出す' }).click()
  await expect(b.page.getByRole('complementary').getByText('本物の部屋で届くか')).toBeVisible()

  // 1つ目のタブで、前に打つ。2つ目のタブでも、印は同じ文字のまま。
  // 人と同じく、本文の頭を押してキャレットを置く。前は、焦点を移した直後にスクリプトで頭へ選びを置いていたが、
  // ProseMirror は「焦点の直後 200 ミリ秒以内に頭へ戻った選び」をブラウザーの戻しとみなして前の選び（大事な言葉）に
  // 直すので、打った字が選びを置き換えていた（本文に焦点が無い所から移すと毎回起きる。TF-6）。
  await a.page.keyboard.press('Escape')
  const start = await a.page.evaluate(() => {
    const root = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    const text = root.querySelector('p')?.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 1)
    const box = range.getBoundingClientRect()
    return { x: box.left + 1, y: box.top + box.height / 2 }
  })
  await a.page.mouse.click(start.x, start.y)
  await expect(body(a.page)).toBeFocused()
  await a.page.keyboard.type('【速報】')
  await expect.poll(() => editorText(b.page)).toBe('【速報】在庫の報告です。大事な言葉があります。')
  await expect.poll(() => marked(b.page)).toBe('大事な言葉')
  expect(a.problems).toEqual([])
  expect(b.problems).toEqual([])
  await a.context.close()
  await b.context.close()
})
