import { existsSync, mkdirSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { installFrameApi } from './fixtures/artifact-api'
import { api, REAL } from './fixtures/board'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 多言語の見た目（SPEC_i18n_v01 の TI-3。4.2 の V1・V3・V4・V5、2章の S3・S4）を、本物の Chromium で確かめる。
//
// - S3: 主な画面（一覧、文書、ボード、シート、スライド、ページ、設定、共有の窓、承認、同意、公開リンク、招待）を、幅 320px と
//   1280px で開き、横にはみ出さないこと（ページが横に流れない。main と開いた窓の中の部品が、画面の外へ出ていない。ただし、
//   中で横に流れる箱の中に収まっているものは、はみ出しではない）。
//   (a) 長くした見本の言語: 英語の画面の、見える文と aria-label・placeholder の全部を、テストの中だけで 1.4 倍に伸ばす
//       （語ごとに字を足す。長い語が増えるので、ドイツ語の長い語の代わりにもなる）。製品のコードには口を足さない。
//   (b) ドイツ語の辞書（packages/web/src/i18n/locales/de。ベータの訳）。
// - S4: <html lang> が zh-Hans・zh-Hant・ko のとき、本文と題の書体の並びが Inter の次に、その言語の書体。日本語は今のまま。
//   漢字に当たった書体（Chromium の CDP が返す、端末の書体の名前）が、日本語の書体（Noto Sans JP）でない。
// - A4: 足元の言語の切り替え（公開リンク・同意・招待）が、キーボードで届き、24px 以上で、各項目に lang。
// - 写真は `I18N_SCREENSHOTS=<置き場>` を付けたときだけ撮る（一覧と文書の日本語・英語・中国語・韓国語を 1280px、見本の言語と
//   ドイツ語を 320px）。

const WIDTHS = [320, 1280] as const
const SHOTS = process.env.I18N_SCREENSHOTS
const HAS_DE = existsSync(new URL('../packages/web/src/i18n/locales/de/index.ts', import.meta.url))

/** 長くした見本の言語。ページの始めから、文と属性を伸ばし続ける（React が描き直した所も、見張って伸ばし直す）。 */
function stretchScript() {
  const FILL = 'ā'
  const seen = new WeakMap<Node, string>()
  const seenAttr = new WeakMap<Element, Record<string, string>>()
  const ATTRS = ['aria-label', 'placeholder']
  // 利用者の中身（文書の本文、入力欄、シートのセル、ボードの絵、ページの枠）は伸ばさない。画面の言葉だけ。
  const SKIP =
    'script, style, noscript, textarea, input, svg, canvas, iframe, [contenteditable=""], [contenteditable="true"], .ProseMirror, [data-testid="sheet-grid"], [data-user-text]'
  const stretch = (s: string) => s.replace(/\p{L}+/gu, (w) => w + FILL.repeat(Math.ceil(w.length * 0.4)))
  const text = (node: Node) => {
    const value = node.nodeValue
    if (!value?.trim() || seen.get(node) === value) return
    const parent = node.parentElement
    if (!parent || parent.closest(SKIP)) return
    const next = stretch(value)
    seen.set(node, next)
    node.nodeValue = next
  }
  const attrs = (el: Element) => {
    if (el.closest('script, style, .ProseMirror')) return
    const done = seenAttr.get(el) ?? {}
    for (const name of ATTRS) {
      const value = el.getAttribute(name)
      if (!value?.trim() || done[name] === value) continue
      const next = stretch(value)
      done[name] = next
      el.setAttribute(name, next)
    }
    seenAttr.set(el, done)
  }
  const walk = (root: Node) => {
    if (root.nodeType === Node.TEXT_NODE) return text(root)
    if (root.nodeType !== Node.ELEMENT_NODE) return
    attrs(root as Element)
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    for (let n = it.nextNode(); n; n = it.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) text(n)
      else attrs(n as Element)
    }
  }
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') text(r.target)
      else if (r.type === 'attributes') attrs(r.target as Element)
      else for (const n of r.addedNodes) walk(n)
    }
  })
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  })
  document.addEventListener('DOMContentLoaded', () => walk(document.documentElement))
}

interface Overflow {
  screen: string
  width: number
  problems: string[]
}

/** 横のはみ出しを数える（ページの横の流れと、main・窓の中で、画面の外へ出て見えている部品）。 */
async function overflowOf(page: Page): Promise<string[]> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return page.evaluate(() => {
    const out: string[] = []
    const se = document.scrollingElement as HTMLElement
    if (se.scrollWidth > se.clientWidth) out.push(`page scrolls sideways: ${se.scrollWidth} > ${se.clientWidth}`)
    const vw = document.documentElement.clientWidth
    const inside = (r: DOMRect) => r.right <= vw + 1 && r.left >= -1
    const name = (el: Element) => {
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 4).join('.') : ''
      const slot = el.getAttribute('data-slot') ?? el.getAttribute('aria-label') ?? ''
      const label = (el.textContent ?? '').trim().slice(0, 40)
      return `<${el.tagName.toLowerCase()}${cls ? ` .${cls}` : ''}${slot ? ` [${slot}]` : ''}> "${label}"`
    }
    const bad: Element[] = []
    const regions = document.querySelectorAll('main, header, nav, [role="dialog"], [role="alertdialog"], footer')
    for (const region of regions) {
      for (const el of region.querySelectorAll('*')) {
        if (bad.some((b) => b.contains(el))) continue
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0 || inside(r)) continue
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.position === 'fixed') continue
        // 中で横に流れる箱（または切る箱）の中に収まっているなら、はみ出しではない。
        let clipped = false
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (s.overflowX !== 'visible' && inside(a.getBoundingClientRect())) {
            clipped = true
            break
          }
        }
        if (!clipped) bad.push(el)
      }
    }
    for (const el of bad.slice(0, 8)) {
      const r = el.getBoundingClientRect()
      out.push(`${name(el)} spans ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`)
    }
    // V3: ボタン・タブ・道具の帯の言葉を「…」で切らない（切ると意味が変わる）。見えていて、実際に切れているものだけ。
    // 利用者の文（data-user-text。上の帯の題など。全文は title で見える）は画面の言葉ではないので、切ってよい。
    const controls = document.querySelectorAll(
      'button, [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="toolbar"] *',
    )
    for (const el of controls) {
      for (const part of [el, ...el.querySelectorAll('*')]) {
        if (part.closest('[data-user-text]')) continue
        const s = getComputedStyle(part)
        const r = part.getBoundingClientRect()
        if (s.textOverflow !== 'ellipsis' || r.width === 0 || part.scrollWidth <= part.clientWidth + 1) continue
        out.push(`${name(part)} is cut with an ellipsis (${part.scrollWidth} > ${part.clientWidth})`)
      }
    }
    return out
  })
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(150)
}

/** 確かめた画面を全部撮る置き場（`I18N_SCREENSHOTS_ALL=<置き場>`。目で見て確かめるとき）。 */
const SHOTS_ALL = process.env.I18N_SCREENSHOTS_ALL

/** どの幅でも見る。窓が開いていれば、そのまま見る。 */
async function checkWidths(page: Page, screen: string, found: Overflow[], height = 800) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height })
    await settle(page)
    const problems = await overflowOf(page)
    if (problems.length) found.push({ screen, width, problems })
    if (SHOTS_ALL) {
      mkdirSync(SHOTS_ALL, { recursive: true })
      const lang = await page.evaluate(() => document.documentElement.lang)
      await page.screenshot({ path: `${SHOTS_ALL}/${lang}-${screen.replaceAll(' ', '-')}-${width}.png` })
    }
  }
}

type Mode = 'stretched' | 'de'
const LOCALE: Record<Mode, string> = { stretched: 'en-US', de: 'de-DE' }

/** 本物の Worker（2つ目のサーバー）に、その言語の端末でログインする。 */
/** 写真のための、辞書のある言語の端末の言語（S4 は中国語と韓国語の画面の絵）。 */
const SHOT_LOCALE = { ja: 'ja-JP', en: 'en-US', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', ko: 'ko-KR' } as const
type ShotMode = keyof typeof SHOT_LOCALE

async function enter(browser: Browser, mode: Mode | ShotMode, email: string) {
  const locale = mode === 'stretched' || mode === 'de' ? LOCALE[mode] : SHOT_LOCALE[mode]
  const context = await browser.newContext({ locale, viewport: { width: 1280, height: 800 } })
  if (mode === 'stretched') await context.addInitScript(stretchScript)
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  await page.goto(`${REAL}/__local/login?as=${encodeURIComponent(email)}&name=${encodeURIComponent('Ume')}&to=/`)
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 20_000 })
  return { context, page, problems }
}

async function createAll(page: Page) {
  const doc = await api<{ id: string }>(page, 'POST', '/api/artifacts', { kind: 'doc', title: 'Quarterly report' })
  expect(doc.status).toBe(201)
  const read = await api<{ version: number }>(page, 'GET', `/api/docs/${doc.json.id}`)
  const edit = await api(page, 'POST', `/api/docs/${doc.json.id}/edit`, {
    base_version: read.json.version,
    ops: [
      {
        op: 'insert_after',
        after: null,
        markdown:
          '## Summary\n\nWe counted the stock in three shops over two weeks. About one in ten items did not match the books.\n\n- Most gaps came from deliveries entered late.\n- Returns were sometimes counted twice.',
      },
    ],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  const board = await api<{ id: string }>(page, 'POST', '/api/artifacts', { kind: 'board', title: 'Ideas board' })
  const sheet = await api<{ id: string }>(page, 'POST', '/api/sheets', {
    title: 'Budget',
    sheets: [
      {
        values: [
          ['Item', 'Cost'],
          ['Rent', 1200],
          ['Travel', 300],
        ],
      },
    ],
  })
  const slides = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'Kick-off',
    slides: [
      { layout: 'title', slots: { title: 'Kick-off', subtitle: 'Plans for the next quarter' } },
      { layout: 'content', slots: { title: 'Goals', body: 'Ship the first version' } },
    ],
  })
  const pageRes = await api<{ id: string }>(page, 'POST', '/api/pages', {
    title: 'Landing page',
    format: 'html',
    source: '<h1>Hello</h1><p>A small page.</p>',
  })
  for (const r of [board, sheet, slides, pageRes]) expect(r.status, JSON.stringify(r.json)).toBe(201)
  return { doc: doc.json.id, board: board.json.id, sheet: sheet.json.id, slides: slides.json.id, page: pageRes.json.id }
}

async function signedInScreens(browser: Browser, mode: Mode, found: Overflow[]) {
  const { context, page, problems } = await enter(browser, mode, `i18n-${mode}@local.invalid`)
  const ids = await createAll(page)

  await page.goto(`${REAL}/`)
  await expect(page.locator('main h1').first()).toBeVisible()
  await expect(page.locator('main a[href^="/d/"]').first()).toBeVisible()
  await checkWidths(page, 'list', found)

  await page.goto(`${REAL}/d/${ids.doc}`)
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 20_000 })
  await checkWidths(page, 'doc', found)

  // 共有の窓（文書の上の「共有」。伸ばした名前も、頭は元の語のまま）。
  await page.setViewportSize({ width: 1280, height: 800 })
  await page
    .getByRole('button', { name: /^(Share|Teilen)/ })
    .first()
    .click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await checkWidths(page, 'share dialog', found)
  await page.keyboard.press('Escape')

  await page.goto(`${REAL}/b/${ids.board}`)
  await expect(page.locator('.board-canvas[data-board-ready]')).toBeVisible({ timeout: 20_000 })
  await checkWidths(page, 'board', found)

  await page.goto(`${REAL}/t/${ids.sheet}`)
  await expect(page.getByTestId('sheet-grid')).toBeVisible({ timeout: 30_000 })
  await checkWidths(page, 'sheet', found)

  await page.goto(`${REAL}/l/${ids.slides}`)
  await expect(page.getByRole('listbox').first()).toBeVisible({ timeout: 20_000 })
  await checkWidths(page, 'slides', found)

  await page.goto(`${REAL}/p/${ids.page}`)
  await expect(page.locator('.page-stage')).toBeVisible({ timeout: 20_000 })
  await checkWidths(page, 'page', found)

  await page.goto(`${REAL}/settings`)
  await expect(page.locator('main h1').first()).toBeVisible()
  await checkWidths(page, 'settings', found)

  expect(problems).toEqual([])
  await context.close()
}

const PUBLIC_VIEW = {
  title: 'Stock check report (November)',
  kind: 'doc',
  content: {
    type: 'text',
    text: 'We counted the stock in three shops over two weeks. About one in ten items did not match the books.',
  },
  savedAt: new Date(Date.now() - 22 * 60_000).toISOString(),
  expiresAt: null,
  notice: 'unverified_user_content',
}

const CONSENT_VIEW = {
  kind: 'consent',
  handle: 'handle-e2e',
  client: { name: 'Claude Code', domain: null },
  redirectHost: '127.0.0.1',
  redirectIsLoopback: true,
  scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
  person: { name: 'Haruka', email: 'haruka@example.com' },
  expiresAt: Date.now() + 600_000,
}

const APPROVAL = {
  id: 'ap-e2e',
  state: 'pending',
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'doc-1', title: 'Plan for next year', kind: 'doc' },
  requester: { via: 'oauth', agentName: 'Helper Agent', onBehalfOf: 'Ume' },
  change: {
    kind: 'add',
    subject: { type: 'link', name: null, email: null, shortId: null, outsider: true },
    after: { role: 'viewer', version: 'current', expiresAt: '2026-12-31T14:59:00.000Z' },
  },
  baseMetaRev: 3,
  currentMetaRev: 3,
  changeHash: 'c'.repeat(64),
  createdAt: '2026-11-25T01:00:00.000Z',
  expiresAt: '2026-11-26T01:00:00.000Z',
  decidedAt: null,
}

async function consentData(page: Page) {
  await page.addInitScript((data) => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.getElementById('oauth-consent-data')) return
      const el = document.createElement('script')
      el.type = 'application/json'
      el.id = 'oauth-consent-data'
      el.textContent = JSON.stringify(data)
      document.head.appendChild(el)
    })
  }, CONSENT_VIEW)
}

async function inviteApi(page: Page) {
  const invitation = {
    id: 'inv-7',
    kind: 'artifact',
    role: 'editor',
    state: 'pending',
    invitedBy: { id: 'u-ume', name: 'Ume' },
    createdAt: '2026-11-28T00:00:00.000Z',
    expiresAt: '2026-12-12T00:00:00.000Z',
  }
  const target = { type: 'artifact', artifactId: 'd-report', artifactKind: 'doc', title: 'Stock check report' }
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/config') return route.continue()
    // 開いた印（左のメニューの「最近使ったもの」）。本物は 204（routes/artifacts.ts）。
    if (route.request().method() === 'PUT' && /^\/api\/artifacts\/[^/]+\/opened$/.test(url.pathname)) {
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/api/invitations/mine') {
      return route.fulfill({
        json: { items: [{ ...invitation, id: 'inv-8', kind: 'org', role: 'member' }], emailVerified: true },
      })
    }
    if (url.pathname === '/api/invitations/open') return route.fulfill({ json: { invitation, target } })
    return route.fulfill({ status: 404, json: { error: 'not_found' } })
  })
}

async function preLoginScreens(browser: Browser, mode: Mode, found: Overflow[]) {
  const context = await browser.newContext({ locale: LOCALE[mode], viewport: { width: 1280, height: 800 } })
  if (mode === 'stretched') await context.addInitScript(stretchScript)
  const page = await context.newPage()

  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await checkWidths(page, 'public link', found)

  await page.unrouteAll()
  await page.route('**/api/approvals/**', (route) => route.fulfill({ json: { approval: APPROVAL } }))
  await page.goto('/approvals/ap-e2e')
  await expect(page.locator('main h1').first()).toBeVisible()
  await checkWidths(page, 'approval', found)

  await page.unrouteAll()
  await inviteApi(page)
  await page.goto('/invite#Iv3_example-token-only-shown-once-k3f9a71xy')
  await expect(page.locator('[data-slot="invite"] h1')).toBeVisible()
  await expect(page.locator('[data-slot="invite"] ul li').first()).toBeVisible()
  await checkWidths(page, 'invite', found)

  await page.unrouteAll()
  await consentData(page)
  await page.goto('/consent')
  await expect(page.locator('[data-slot="consent"] form')).toBeVisible()
  await checkWidths(page, 'consent', found)
  await context.close()
}

const report = (found: Overflow[]) =>
  found.map((f) => `${f.screen} @${f.width}px\n    ${f.problems.join('\n    ')}`).join('\n')

for (const mode of ['stretched', 'de'] as const) {
  const label = mode === 'stretched' ? 'English stretched to 1.4×' : 'German'
  test.describe(`no sideways overflow at 320px and 1280px (${label})`, () => {
    test.skip(mode === 'de' && !HAS_DE, 'ドイツ語の辞書がまだ無い（TI-4 で出来る）')

    test('signed-in screens: list, doc, share dialog, board, sheet, slides, page, settings', async ({
      browser,
      browserName,
    }) => {
      test.skip(browserName !== 'chromium', '幅の確かめは Chromium だけ（書体の当たり方が同じ所で比べる）')
      test.setTimeout(240_000)
      const found: Overflow[] = []
      await signedInScreens(browser, mode, found)
      expect(found, report(found)).toEqual([])
    })

    test('screens without the me menu: public link, approval, invitation, consent', async ({
      browser,
      browserName,
    }) => {
      test.skip(browserName !== 'chromium', '幅の確かめは Chromium だけ')
      test.setTimeout(120_000)
      const found: Overflow[] = []
      await preLoginScreens(browser, mode, found)
      expect(found, report(found)).toEqual([])
    })
  })
}

test.describe('font stacks per language (S4)', () => {
  test.use({ locale: 'ja-JP' })

  const STACKS: [string, RegExp][] = [
    ['zh-Hans', /^"?Inter"?, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif$/],
    ['zh-Hant', /^"?Inter"?, "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif$/],
    ['ko', /^"?Inter"?, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif$/],
  ]

  test('Chinese and Korean put their own Han fonts after Inter; Japanese stays Inter then Noto Sans JP', async ({
    page,
    browserName,
  }) => {
    await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const fonts = () =>
      page.evaluate(() => ({
        lang: document.documentElement.lang,
        body: getComputedStyle(document.body).fontFamily,
        heading: getComputedStyle(document.querySelector('h1') as Element).fontFamily,
        wordBreak: getComputedStyle(document.body).wordBreak,
        wrap: getComputedStyle(document.body).overflowWrap,
      }))
    const ja = await fonts()
    expect(ja.lang).toBe('ja')
    expect(ja.body).toMatch(/^"?Inter"?, "Noto Sans JP", "Hiragino Sans", "Yu Gothic UI", sans-serif$/)
    expect(ja.heading).toBe(ja.body)
    // 日本語と英語の画面は、行の折り方も今のまま。
    expect(ja.wordBreak).toBe('normal')
    expect(ja.wrap).toBe('normal')

    for (const [lang, stack] of STACKS) {
      await page.evaluate((l) => {
        document.documentElement.lang = l
      }, lang)
      const got = await fonts()
      expect(got.body, lang).toMatch(stack)
      expect(got.heading, lang).toMatch(stack)
      expect(got.wrap, lang).toBe('anywhere')
      expect(got.wordBreak, lang).toBe(lang === 'ko' ? 'keep-all' : 'normal')
    }

    // 漢字に当たった書体が、日本語の書体（自分の所から配る Noto Sans JP）でない（Chromium の CDP で、描いた書体の名前を見る）。
    if (browserName === 'chromium') {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      // その言語で使う字形の漢字（簡体字・繁体字・韓国の漢字の範囲）。骨・直・海は、日本と中国で形が違う字。
      const PROBE: Record<string, string> = {
        ja: '骨直海',
        'zh-Hans': '骨直海关',
        'zh-Hant': '骨直海關',
        ko: '骨直海韓',
      }
      const used = async (lang: string) => {
        await page.evaluate(
          ([l, probe]) => {
            document.documentElement.lang = l as string
            document.getElementById('han-probe')?.remove()
            const p = document.createElement('p')
            p.id = 'han-probe'
            p.textContent = probe as string
            document.querySelector('main')?.append(p)
          },
          [lang, PROBE[lang]],
        )
        await page.evaluate(() => document.fonts.ready)
        const { root } = await cdp.send('DOM.getDocument')
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#han-probe' })
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
        return fonts.map((f) => f.familyName)
      }
      const jaFonts = await used('ja')
      expect(jaFonts.join(), 'ja').toContain('Noto Sans JP')
      for (const [lang] of STACKS) {
        const names = await used(lang)
        console.log(`S4 ${lang}: Han drawn with ${names.join(', ')}`)
        expect(names.length, lang).toBeGreaterThan(0)
        expect(names.join(), lang).not.toMatch(/Noto Sans JP|Hiragino|Yu Gothic/)
      }
    }
  })

  test('a language-menu item with its own lang uses that language’s stack', async ({ page }) => {
    await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const family = await page.evaluate(() => {
      const span = document.createElement('span')
      span.lang = 'ko'
      span.textContent = '한국어'
      document.querySelector('main')?.append(span)
      return getComputedStyle(span).fontFamily
    })
    expect(family).toMatch(/^"?Inter"?, "Apple SD Gothic Neo"/)
  })
})

test.describe('language switcher in the footer (A4)', () => {
  test.use({ locale: 'ja-JP' })

  test('public link, consent and invitation: reachable by keyboard, 24px or larger, each item has lang; choosing reloads in that language', async ({
    page,
  }) => {
    const check = async () => {
      const footer = page.locator('[data-slot="language-footer"]')
      await expect(footer).toBeVisible()
      const nav = footer.getByRole('navigation', { name: '言葉' })
      const items = nav.getByRole('button')
      // 辞書のある言語の全部（4.1 の 10）。頭は日本語と英語。
      await expect(items).toHaveCount(10)
      expect(await items.evaluateAll((els) => els.map((el) => el.getAttribute('lang')))).toEqual([
        'ja',
        'en',
        'zh-Hans',
        'zh-Hant',
        'ko',
        'es',
        'fr',
        'de',
        'pt-BR',
        'id',
      ])
      await expect(items.nth(0)).toHaveAttribute('lang', 'ja')
      await expect(items.nth(0)).toHaveAttribute('aria-current', 'true')
      await expect(items.nth(1)).toHaveAttribute('lang', 'en')
      await expect(items.nth(1)).toHaveText('English')
      for (const box of await Promise.all([...Array(10).keys()].map((i) => items.nth(i).boundingBox()))) {
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(24)
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(24)
      }
      // キーボードだけで届く。
      let reached = false
      await page.locator('body').focus()
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press('Tab')
        reached = await items.nth(1).evaluate((el) => el === document.activeElement)
      }
      expect(reached).toBe(true)
    }

    await installFrameApi(page, { publicView: PUBLIC_VIEW })
    await page.goto('/s/Xq3_example')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await check()
    // 選ぶと、この端末に残して読み直す（英語で描き直す）。
    await page.keyboard.press('Enter')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByText('View only')).toBeVisible()
    await page.evaluate(() => localStorage.clear())

    await page.unrouteAll()
    await consentData(page)
    await page.goto('/consent')
    await expect(page.locator('[data-slot="consent"] form')).toBeVisible()
    await check()

    await page.unrouteAll()
    await inviteApi(page)
    await page.goto('/invite#Iv3_example-token-only-shown-once-k3f9a71xy')
    await expect(page.locator('[data-slot="invite"] h1')).toBeVisible()
    await check()
  })
})

test('screenshots for the TI-3 report (only with I18N_SCREENSHOTS)', async ({ browser, browserName }) => {
  test.skip(!SHOTS || browserName !== 'chromium', 'I18N_SCREENSHOTS が無いときは撮らない')
  test.setTimeout(180_000)
  const dir = SHOTS as string
  mkdirSync(dir, { recursive: true })
  const shot = async (page: Page, name: string) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
    await settle(page)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  for (const mode of Object.keys(SHOT_LOCALE) as ShotMode[]) {
    const { context, page } = await enter(browser, mode, `i18n-shot-${mode.toLowerCase()}@local.invalid`)
    const ids = await createAll(page)
    await page.goto(`${REAL}/`)
    await expect(page.locator('main a[href^="/d/"]').first()).toBeVisible()
    await shot(page, `TI-3_01_list_${mode}_1280`)
    await page.goto(`${REAL}/d/${ids.doc}`)
    await expect(page.locator('.ProseMirror')).toContainText('Summary', { timeout: 20_000 })
    await shot(page, `TI-3_02_doc_${mode}_1280`)
    await context.close()
  }
  const { context, page } = await enter(browser, 'stretched', 'i18n-shot-stretched@local.invalid')
  const ids = await createAll(page)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(`${REAL}/`)
  await expect(page.locator('main a[href^="/d/"]').first()).toBeVisible()
  await shot(page, 'TI-3_03_list_stretched_320')
  await page.goto(`${REAL}/d/${ids.doc}`)
  await expect(page.locator('.ProseMirror')).toContainText('Summary', { timeout: 20_000 })
  await shot(page, 'TI-3_04_doc_stretched_320')
  await page.goto(`${REAL}/settings`)
  await expect(page.locator('main h1').first()).toBeVisible()
  await shot(page, 'TI-3_05_settings_stretched_320')
  await context.close()

  const de = await enter(browser, 'de', 'i18n-shot-de@local.invalid')
  await createAll(de.page)
  await de.page.setViewportSize({ width: 320, height: 720 })
  await de.page.goto(`${REAL}/`)
  await expect(de.page.locator('main a[href^="/d/"]').first()).toBeVisible()
  await shot(de.page, 'TI-3_06_list_de_320')
  await de.page.goto(`${REAL}/settings`)
  await expect(de.page.locator('main h1').first()).toBeVisible()
  await shot(de.page, 'TI-3_07_settings_de_320')
  await de.context.close()
})
