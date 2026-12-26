import { expect, type Page, test } from '@playwright/test'
import { installFrameApi } from './fixtures/artifact-api'

// 版の履歴の「見る」で、題の見出しが手描きの楕円で囲まれて見えた（2026-12-07、本番の 390px で見つけた）。
// 開いたときに焦点を移す題の見出し（tabIndex=-1）に、焦点の輪と、ボタンの丸み（見た目 C で 999px）がかかっていた。
// 見出しは読み上げの起点として焦点を受けるだけで、輪は出さない（設定・ごみ箱・招待・承認の見出しと同じ）。
// 操作できる部品（閉じる・戻すなど）の焦点の輪は、キーボードで今までどおり見える（WCAG 2.2 の 2.4.7）。
// 横から出る欄の見出し（版の履歴）の輪は残し、丸みは焦点の輪の丸み（--radius-focus）にする。

const PHONE = { width: 390, height: 844 }

const LONG_TITLE = '仕様：みんなで書く文書とホワイトボードの基盤 v03 ／ v02 ／ v01'

async function openHistory(page: Page) {
  await installFrameApi(page, {
    versionContent: {
      4: {
        type: 'doc',
        form: 'editor',
        skipped: 0,
        tabs: [
          { title: '本文', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '本文の段落です。' }] }] },
        ],
      },
    },
  })
  await page.goto('/d/d-report')
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: '版の履歴' }).click()
  return page.getByRole('complementary', { name: '版の履歴' })
}

/** いま焦点のある要素の、焦点の輪の見え方。 */
function focusedRing(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const s = getComputedStyle(el)
    return {
      tag: el.tagName,
      versionHeading: el.hasAttribute('data-version-heading'),
      panelHeading: el.getAttribute('data-panel-heading'),
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: s.outlineStyle,
      outlineWidth: Number.parseFloat(s.outlineWidth),
      boxShadow: s.boxShadow,
      radius: Number.parseFloat(s.borderTopLeftRadius),
    }
  })
}

test.use({ locale: 'ja-JP', viewport: PHONE })

test('keyboard: opening an earlier version moves focus to its title without a ring; the control before it still shows its ring', async ({
  page,
}) => {
  const panel = await openHistory(page)
  const view = panel.getByRole('button', { name: /^版 4（.+）を見る$/ })
  await view.focus()
  await page.keyboard.press('Enter')
  const heading = page.locator('[data-version-heading]')
  await expect(heading).toBeFocused()
  const onHeading = await focusedRing(page)
  expect(onHeading.versionHeading).toBe(true)
  expect(onHeading.outlineStyle).toBe('none')
  expect(onHeading.boxShadow).toBe('none')

  // 見出しの前の帯（版の名前・閉じる）の操作できる部品へ Shift+Tab で戻ると、輪が見える。
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator(':focus')).toHaveJSProperty('tagName', 'BUTTON')
  const prev = await focusedRing(page)
  expect(prev.focusVisible).toBe(true)
  expect(prev.outlineStyle !== 'none' || prev.boxShadow !== 'none').toBe(true)
})

test('pointer: opening an earlier version moves focus to its title without a ring', async ({ page }) => {
  const panel = await openHistory(page)
  await panel.getByRole('button', { name: /^版 4（.+）を見る$/ }).click()
  await expect(page.locator('[data-version-heading]')).toBeFocused()
  const ring = await focusedRing(page)
  expect(ring.outlineStyle).toBe('none')
  expect(ring.boxShadow).toBe('none')
})

test('a long title that wraps over several lines is not circled when focused', async ({ page }) => {
  const panel = await openHistory(page)
  await panel.getByRole('button', { name: /^版 4（.+）を見る$/ }).focus()
  await page.keyboard.press('Enter')
  const heading = page.locator('[data-version-heading]')
  await expect(heading).toBeFocused()
  // 本番の文書と同じ長さの題を入れ、何行にも折り返させる。
  await heading.evaluate((el, title) => {
    const last = el.lastChild
    if (last) last.textContent = title
  }, LONG_TITLE)
  const box = await heading.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThan(80)
  const ring = await focusedRing(page)
  expect(ring.outlineStyle).toBe('none')
  expect(ring.radius).toBe(0)
})

test('keyboard: the history panel heading keeps its ring, with the focus-ring corner (not a pill)', async ({
  page,
}) => {
  await installFrameApi(page)
  await page.goto('/d/d-report')
  const more = page.getByRole('button', { name: 'そのほかの操作' })
  await more.focus()
  await page.keyboard.press('Enter')
  const item = page.getByRole('menuitem', { name: '版の履歴' })
  await expect(item).toBeVisible()
  await item.focus()
  await page.keyboard.press('Enter')
  const heading = page.locator('[data-panel-heading="history"]')
  await expect(heading).toBeFocused()
  const ring = await focusedRing(page)
  expect(ring.focusVisible).toBe(true)
  expect(ring.outlineStyle).toBe('solid')
  expect(ring.outlineWidth).toBeGreaterThanOrEqual(2)
  expect(ring.radius).toBeLessThanOrEqual(8)
})
