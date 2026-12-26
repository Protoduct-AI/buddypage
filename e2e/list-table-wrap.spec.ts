import { expect, type Page, test } from '@playwright/test'
import { type FakeItem, installListApi, ME, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 一覧のリスト表示で、短い言葉の列（フォルダ・見られる人）が、文字の途中で折り返さないこと。
// 本番の不具合（2026-12-24）: 題が長いと、表が「フォルダなし」「自分だけ」の列を縮め、最後の1文字だけが次の行に落ちていた。

const NOW = new Date('2026-12-24T11:48:00+09:00')
const LONG = 'とても長い題の見本。開店の準備で決めたことと、まだ決まっていないことを、順番に全部まとめた文書の写し'

function items(): FakeItem[] {
  return sampleItems().map(
    (item, i) =>
      ({
        ...item,
        title: i % 2 ? `${LONG} ${i}` : item.title,
        folderId: i === 1 ? item.folderId : null,
        sharing: 'private',
        lastEditedBy: { kind: 'agent', userId: ME.id, name: ME.name, avatarUrl: null, agentName: 'Helper Bot' },
        lastEditedAt: new Date('2026-12-24T06:04:00+09:00').toISOString(),
      }) as FakeItem,
  )
}

/** 行ごとに、指した列の文字が何行に分かれて描かれているか。 */
const lines = (page: Page, text: string) =>
  page.evaluate((text) => {
    const found: number[] = []
    for (const td of Array.from(document.querySelectorAll('main tbody td'))) {
      const it = document.createTreeWalker(td, NodeFilter.SHOW_TEXT)
      for (let n = it.nextNode(); n; n = it.nextNode()) {
        if (n.nodeValue !== text || td.getBoundingClientRect().width === 0) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        found.push(new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size)
      }
    }
    return found
  }, text)

for (const width of [600, 900, 1000, 1180, 1440, 1920])
  test(`リスト表示: 短い言葉が途中で折り返さない（幅 ${width}）`, async ({ browser }) => {
    const context = await browser.newContext({
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      viewport: { width, height: 900 },
    })
    const page = await context.newPage()
    await page.clock.setFixedTime(NOW)
    await installListApi(page, { items: items(), folders: SAMPLE_FOLDERS })
    await page.goto('/')
    await page.getByRole('button', { name: 'リスト表示' }).click()
    await expect(page.locator('main tbody tr').first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/list-${width}.png` })
    const share = await lines(page, '自分だけ')
    expect(share.length).toBeGreaterThan(0)
    expect(new Set(share)).toEqual(new Set([1]))
    if (width >= 1000) {
      const folder = await lines(page, 'フォルダなし')
      expect(folder.length).toBeGreaterThan(0)
      expect(new Set(folder)).toEqual(new Set([1]))
    }
    // 題の列も、読めないほど細くならない。
    const title = await page.locator('main tbody th').first().boundingBox()
    expect(title?.width ?? 0).toBeGreaterThan(150)
    await context.close()
  })
