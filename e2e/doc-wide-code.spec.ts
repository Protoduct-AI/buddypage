import { type Browser, expect, type Page, test } from '@playwright/test'
import { installFrameApi } from './fixtures/artifact-api'
import { OWNER, openAs, sharedArtifact } from './fixtures/doc-api'

// 長い行のコードのかたまりと図のソースで、本文が横に広がらない（2026-12-07、本番の文書で見つけた不具合）。
// 本文を包むグリッドの列が中身の最小の幅（コードのいちばん長い行）まで広がり、本文ごとページが横に流れていた
// （1280px で 1586px、390px で 1330px）。コードのかたまりは、本文の列の幅に収まり、自分の中で横にスクロールする。

const PHONE = { width: 390, height: 844 }
const PC = { width: 1280, height: 900 }

const LONG = `const line = '${'とても長い行のコード '.repeat(40)}'`
const MD = `## 長い行\n\n本文の段落です。\n\n\`\`\`ts\n${LONG}\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  A[${'長い名前の箱 '.repeat(30)}] --> B[終わり]\n\`\`\`\n\n最後の段落です。\n`

const BLOCKS = [
  { type: 'paragraph', content: [{ type: 'text', text: '本文の段落です。' }] },
  { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: LONG }] },
]

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

/** 本文の幅が、本文を置く紙（article）の中に収まるか。コードのかたまりは自分の中でスクロールするか。 */
async function measure(page: Page, root: string) {
  return page.evaluate((sel) => {
    const rootEl = document.querySelector(sel) as HTMLElement
    const paper = rootEl.closest('article') as HTMLElement
    const pres = [...rootEl.querySelectorAll('pre')].filter((p) => p.getBoundingClientRect().width > 0)
    return {
      pageScroll: document.documentElement.scrollWidth - window.innerWidth,
      bodyRight: rootEl.getBoundingClientRect().right,
      paperRight: paper.getBoundingClientRect().right,
      pres: pres.map((p) => ({
        right: p.getBoundingClientRect().right,
        scrolls: p.scrollWidth > p.clientWidth + 1,
        overflow: getComputedStyle(p).overflowX,
      })),
    }
  }, root)
}

async function openDoc(browser: Browser, viewport: typeof PC) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport })
  const page = await context.newPage()
  const shared = sharedArtifact('doc', [], { markdown: MD })
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).toBeEditable()
  await expect(body(page).locator('pre')).toHaveCount(2)
  return { page, context }
}

for (const [name, viewport] of [
  ['wide screen', PC],
  ['narrow screen', PHONE],
] as const) {
  test(`${name}: long code and diagram source lines scroll inside their block; the body and the page do not widen`, async ({
    browser,
  }) => {
    const { page, context } = await openDoc(browser, viewport)
    const m = await measure(page, '.doc-editor .ProseMirror')
    expect(m.pageScroll).toBeLessThanOrEqual(1)
    expect(m.bodyRight).toBeLessThanOrEqual(m.paperRight + 1)
    expect(m.pres).toHaveLength(2)
    for (const pre of m.pres) {
      expect(pre.overflow).toBe('auto')
      expect(pre.scrolls).toBe(true)
      expect(pre.right).toBeLessThanOrEqual(m.paperRight + 1)
    }
    await context.close()
  })
}

for (const [name, content] of [
  ['one tab', { type: 'text', text: '本文', blocks: BLOCKS }],
  [
    'two tabs',
    {
      type: 'text',
      text: '本文',
      blocks: BLOCKS,
      tabs: [
        { title: '前半', blocks: BLOCKS },
        { title: '後半', blocks: BLOCKS },
      ],
    },
  ],
] as const) {
  test(`narrow screen, public read-only link (${name}): a long code line scrolls inside its block; the page does not widen`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: 'ja-JP', viewport: PHONE })
    const page = await context.newPage()
    await installFrameApi(page, {
      publicView: {
        title: '長い行のコード',
        kind: 'doc',
        content,
        savedAt: new Date().toISOString(),
        expiresAt: null,
        notice: 'unverified_user_content',
      },
    })
    await page.goto('/s/Xq3_example')
    const pres = page.locator('[data-slot="public-body"] pre')
    await expect(pres.first()).toBeVisible()
    const m = await measure(page, 'article')
    expect(m.pageScroll).toBeLessThanOrEqual(1)
    expect(m.bodyRight).toBeLessThanOrEqual(m.paperRight + 1)
    expect(m.pres.length).toBe(name === 'one tab' ? 1 : 2)
    for (const pre of m.pres) {
      expect(pre.scrolls).toBe(true)
      expect(pre.right).toBeLessThanOrEqual(PHONE.width + 1)
    }
    await context.close()
  })
}

for (const [name, viewport] of [
  ['wide screen', PC],
  ['narrow screen', PHONE],
] as const) {
  test(`${name}, an earlier version in the history: a long code line scrolls inside its block; the page does not widen`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: 'ja-JP', viewport })
    const page = await context.newPage()
    await installFrameApi(page, {
      versionContent: { 4: { type: 'doc', form: 'editor', skipped: 0, tabs: [{ title: '本文', blocks: BLOCKS }] } },
    })
    await page.goto('/d/d-report')
    await page.getByRole('button', { name: 'そのほかの操作' }).click()
    await page.getByRole('menuitem', { name: '版の履歴' }).click()
    const panel = page.getByRole('complementary', { name: '版の履歴' })
    await panel.getByRole('button', { name: /^版 4（.+）を見る$/ }).click()
    const root = '[data-slot="version-body"]'
    await expect(page.locator(`${root} pre`)).toBeVisible()
    const m = await measure(page, root)
    expect(m.pageScroll).toBeLessThanOrEqual(1)
    expect(m.pres).toHaveLength(1)
    expect(m.pres[0].scrolls).toBe(true)
    expect(m.pres[0].right).toBeLessThanOrEqual(viewport.width + 1)
    await context.close()
  })
}
