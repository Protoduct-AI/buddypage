import { type Browser, chromium, expect, firefox, type Page, test } from '@playwright/test'
import { editorText, OWNER, openAs, sharedArtifact, watchErrors } from './fixtures/doc-api'

// T2a-5: 大きい文書の画面（SPEC v05 の条件 d、5章）。
// - 2 MiB を超える（または 5,000 ブロックを超える）文書は、読むだけで開き、「編集する」を押してから編集できる。
// - 見えていないブロックの配置を CSS（content-visibility: auto）で省く。ページ内の検索・飛び先・印刷への影響を見る。
// 文書は、部屋の代わり（room-relay）に、約 2.2 MiB（3,000 段落。ブロックの数の上限より少ない）で作る。
// 開くまでの時間を記録する（結果の文書に書く。手元の端末の数字）。

test.use({ locale: 'ja-JP' })

const PARAS = 3000
const LINE = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(5)
const markdown =
  Array.from({ length: PARAS }, (_, i) => `段落${i}。${LINE}`).join('\n\n') + '\n\n最後の段落にだけある言葉です。\n'

async function openLarge(browser: Browser, role: 'owner' | 'viewer' = 'owner') {
  const shared = sharedArtifact('doc', [], { markdown })
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, OWNER)
  if (role === 'viewer') shared.members.push({ person: OWNER, role: 'viewer' })
  const started = Date.now()
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(page.getByRole('textbox', { name: '本文' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('最後の段落にだけある言葉です。')).toBeAttached({ timeout: 30_000 })
  const openMs = Date.now() - started
  return { shared, page, context, problems, openMs }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

for (const name of ['chromium', 'firefox'] as const) {
  test.describe(name, () => {
    let browser: Browser
    test.beforeAll(async () => {
      browser = await (name === 'chromium' ? chromium.launch() : firefox.launch())
    })
    test.afterAll(async () => {
      await browser?.close()
    })

    test('a document over 2 MiB opens read-only with "編集する"; after pressing it, typing works and is saved', async () => {
      const { shared, page, context, problems, openMs } = await openLarge(browser)
      expect(shared.relay.bytes).toBeGreaterThan(2 * 1024 * 1024)
      console.log(
        `[doc-large] ${name}: opened ${PARAS + 1} blocks, ${(shared.relay.bytes / 1024 / 1024).toFixed(2)} MiB, in ${openMs} ms`,
      )
      await expect(page.getByText('大きい文書なので、読むだけで開きました')).toBeVisible()
      await expect(page.getByText(/Chrome 系のブラウザーでは、打つのが遅くなることがあります/)).toBeVisible()
      await expect(body(page)).not.toBeEditable()
      await page.getByRole('button', { name: '編集する' }).click()
      await expect(body(page)).toBeEditable()
      await expect(page.getByText('大きい文書なので、読むだけで開きました')).toHaveCount(0)
      // 末尾に打つ（ブラウザーの End ではなく、エディターの末尾へ）。
      await page.evaluate(() => {
        // biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
        ;(document.querySelector('.ProseMirror') as any).editor.commands.focus('end')
      })
      const t0 = Date.now()
      await page.keyboard.type('追記')
      await expect.poll(() => shared.relay.text.endsWith('最後の段落にだけある言葉です。追記')).toBe(true)
      console.log(`[doc-large] ${name}: 2 keys reached the room in ${Date.now() - t0} ms`)
      expect(problems).toEqual([])
      await context.close()
    })

    test('content-visibility: blocks off screen skip layout; find-in-page and jumping still work; print draws all', async () => {
      const { page, context } = await openLarge(browser)
      const first = body(page).locator(':scope > p').first()
      expect(await first.evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('auto')
      // ページ内の検索（ブラウザーの window.find。画面の外のブロックの中も探せる）。
      expect(
        await page.evaluate(() => (window as unknown as { find(s: string): boolean }).find('最後の段落にだけある言葉')),
      ).toBe(true)
      // 飛び先（目次のリンクの代わりに、末尾のブロックへ scrollIntoView）。画面の外のブロックの高さは、描くまで
      // 見積もり（contain-intrinsic-size）なので、1回の飛びでは、描いた後に少しずれることがある（Firefox で3回中1回）。
      // 描いた後にもう1度飛べば、見える所に来る（目次を作るときは、この2回の飛びにする。結果の文書に書いた）。
      const last = body(page).locator(':scope > p').last()
      await last.evaluate(
        (el) =>
          new Promise<void>((done) => {
            el.scrollIntoView({ block: 'center' })
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                el.scrollIntoView({ block: 'center' })
                done()
              }),
            )
          }),
      )
      await expect(last).toBeInViewport()
      // 印刷では全部を描く。
      await page.emulateMedia({ media: 'print' })
      expect(await first.evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('visible')
      await page.emulateMedia({ media: 'screen' })
      await context.close()
    })
  })
}

test('a small document opens editable at once (no read-only notice)', async ({ browser }) => {
  const shared = sharedArtifact('doc', [], { markdown: '短い文書です。\n' })
  const context = await browser.newContext({ locale: 'ja-JP' })
  const page = await context.newPage()
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).toBeEditable()
  await expect(page.getByText('大きい文書なので、読むだけで開きました')).toHaveCount(0)
  expect(await editorText(page)).toBe('短い文書です。')
  // ふつうの文書には content-visibility を付けない（相手のカーソルの名前の札が、段落の上で切れないように）。
  expect(
    await body(page)
      .locator(':scope > p')
      .first()
      .evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe('visible')
  await context.close()
})
