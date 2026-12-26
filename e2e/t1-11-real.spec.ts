import { type Browser, type BrowserContext, type Page, expect, firefox, type Locator, test } from '@playwright/test'
import { editorText } from './fixtures/doc-api'
import { watchBoard } from '../packages/web/src/board/room-watch'

// 段1の通しの確かめ（T1-11）。**偽の API を使わない**: 本物の Worker（src/index.ts の app・部屋・権限・共有・
// 公開リンク・設定）を、手元の workerd（wrangler dev）で動かし、その前に作り物の Access のログインだけを置く
// （packages/api/test/workerd/fixtures/local-login-worker.mjs。playwright.config.ts の2つ目のサーバー）。
// 1行ずつ確かめるもの: 成功の条件2（2つのブラウザーで、互いのカーソル）、対応表 C1〜C8・C10・C11・D17・D18a、
// 直しの一覧 22（本物の T1-5a の経路で、一覧・ごみ箱・戻す）。
// 写真は `T1_11_SHOTS=<置き場>` を付けたときだけ撮る（報告に並べる）。

import { REAL } from './fixtures/ports'
const SHOTS = process.env.T1_11_SHOTS

interface Person {
  email: string
  name: string
}
const OWNER: Person = { email: 'ume@local.invalid', name: 'うめ' } // BOOTSTRAP_OWNER_EMAIL（組織の owner）
const HARUKA: Person = { email: 'haruka@local.invalid', name: 'はるか' }
const MIO: Person = { email: 'mio@local.invalid', name: 'みお' }

test.use({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })
test.describe.configure({ mode: 'serial' })

interface Side {
  context: BrowserContext
  page: Page
  id: string
  problems: string[]
}

async function signIn(browser: Browser, who: Person): Promise<Side> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    // 見られない文書を開いたときの 404 と、D17 でわざと断らせる 403 は、正しい答え（ブラウザーが記録に出すだけ）。
    if (msg.type() === 'error' && !/status of (403|404)\b/.test(msg.text())) problems.push(msg.text())
  })
  await page.goto(`${REAL}/__local/login?as=${encodeURIComponent(who.email)}&name=${encodeURIComponent(who.name)}&to=/`)
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()) as { user: { id: string } })
  return { context, page, id: me.user.id, problems }
}

/** 本物の API を、その人のログインで呼ぶ（画面の外から状態を確かめるときだけ）。 */
async function api(side: Side, method: string, path: string, body?: unknown) {
  return side.page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let json: unknown = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json: json as Record<string, unknown> }
    },
    { method, path, body },
  )
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** 一覧のタイルから作り、上の帯で題を付ける。作ったものの ID を返す。 */
async function create(side: Side, kind: '文書' | 'ホワイトボード', title: string): Promise<string> {
  const { page } = side
  await page.goto(`${REAL}/`)
  await page.getByRole('button', { name: new RegExp(`^${kind}`) }).click()
  await expect(page).toHaveURL(kind === '文書' ? /\/d\/[^/]+$/ : /\/b\/[^/]+$/)
  const id = new URL(page.url()).pathname.split('/').pop() as string
  const untitled = kind === '文書' ? '無題の文書' : '無題のボード'
  await page.getByRole('button', { name: new RegExp(untitled) }).click()
  await page.getByRole('menuitem', { name: '名前を変える' }).click()
  await page.getByRole('textbox', { name: '題' }).fill(title)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible()
  return id
}

async function openShare(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '共有', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '共有' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('共有の様子を読み込み中…')).toHaveCount(0)
  return dialog
}

/**
 * メールで人を足す。TM-2 から、メールで足すと招待になる（相手が利用者でも、答えは同じ）。招かれた人が、自分のログインで
 * 招待のリンクを開いて受けると、共有になる（確かめ済みのメールが同じ人だけ）。
 */
async function shareWith(page: Page, who: Person, role: '閲覧できる' | 'コメントできる' | '編集できる', invitee: Side) {
  const dialog = await openShare(page)
  await dialog.getByRole('textbox', { name: '足す人のメールアドレス' }).fill(who.email)
  if (role !== '編集できる') {
    await dialog
      .getByRole('button', { name: /の役割: / })
      .first()
      .click()
    await page
      .getByRole('menuitemradio', { name: role })
      .or(page.getByRole('menuitem', { name: role }))
      .click()
  }
  await expect(dialog.getByRole('button', { name: '足す', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: '足す', exact: true }).click()
  await expect(dialog.getByText('招待中（メール）').first()).toBeVisible()
  const link = await dialog.getByRole('textbox', { name: '招待のリンク' }).inputValue()
  expect(link).toMatch(/\/invite#/)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await invitee.page.goto(link)
  await invitee.page.getByRole('button', { name: '招待を受ける' }).first().click()
  await expect(invitee.page.getByRole('heading', { level: 1, name: '招待を受けました。' })).toBeVisible()
  // 持ち主の窓では、招待中の行が、名前の行に替わる。
  const again = await openShare(page)
  await expect(again.getByText(who.name)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(again).toBeHidden()
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
// T2a-5: 本文はエディターになった。値は、相手のカーソルの札を除いた本文の文字で見る。
const text = (page: Page) => editorText(page)
const board = (page: Page) => page.getByRole('region', { name: 'ホワイトボード' })

// -------------------------------------------------------------------------------------------------
// 成功の条件2: 空の文書と空のボードを作り、共有し、2人が別々のブラウザー（Chromium と Firefox）で同時に開いて、
// 互いのカーソルと名前が見える。C3（上の帯と「一覧に戻る」）もここで見る。
// WebKit は、この機械（macOS 26）で Playwright の WebKit が起動直後に落ちる（Segmentation fault）ため、Firefox にした。
// -------------------------------------------------------------------------------------------------
test('condition 2: an empty document and an empty board, shared, opened at once in Chromium and Firefox; each sees the other’s cursor and name', async ({
  browser,
}) => {
  const other = await firefox.launch()
  try {
    const owner = await signIn(browser, OWNER)
    const haruka = await signIn(other, HARUKA)

    // 文書
    const doc = await create(owner, '文書', '条件2の文書')
    // C3: 上の帯（題のメニュー、人のアイコン、コメント、共有）と「一覧に戻る」。
    await expect(owner.page.getByRole('link', { name: '一覧に戻る' })).toBeVisible()
    await expect(owner.page.getByRole('button', { name: /条件2の文書（題のメニュー）/ })).toBeVisible()
    await expect(owner.page.getByRole('button', { name: /コメント/ }).first()).toBeVisible()
    await expect(owner.page.getByRole('button', { name: '共有', exact: true })).toBeVisible()
    await shareWith(owner.page, HARUKA, '編集できる', haruka)

    await haruka.page.goto(`${REAL}/d/${doc}`)
    await expect(body(haruka.page)).toBeEditable()
    await body(owner.page).click()
    await owner.page.keyboard.type('Chromium から打ちました。')
    await expect.poll(() => text(haruka.page)).toBe('Chromium から打ちました。')
    await body(haruka.page).click()
    await haruka.page.keyboard.press('End')
    await haruka.page.keyboard.type('Firefox から続けました。')
    await expect.poll(() => text(owner.page)).toBe('Chromium から打ちました。Firefox から続けました。')
    await expect(owner.page.locator(`[data-cursor="${haruka.id}"]`)).toContainText('はるか')
    await expect(haruka.page.locator(`[data-cursor="${owner.id}"]`)).toContainText('うめ')
    await expect(owner.page.getByRole('img', { name: '開いている人: はるか' })).toBeVisible()
    await expect(haruka.page.getByRole('img', { name: '開いている人: うめ' })).toBeVisible()
    await shot(owner.page, 'T1-11_01_文書_Chromium_うめ')
    await shot(haruka.page, 'T1-11_02_文書_Firefox_はるか')

    // C3: 「一覧に戻る」で一覧へ。
    await owner.page.getByRole('link', { name: '一覧に戻る' }).click()
    await expect(owner.page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()

    // ボード
    const boardId = await create(owner, 'ホワイトボード', '条件2のボード')
    await shareWith(owner.page, HARUKA, '編集できる', haruka)
    // T3a-5 から、ボードは描く部品（Excalidraw）。相手のカーソルは描く部品の絵の中に、部屋が入れた名前つきで出る
    // （絵の中は読めないので、部屋から届いたカーソルの状態で見る。名前の出方は e2e/board-sync の写真）。
    const pointers = { owner: [] as unknown[], haruka: [] as unknown[] }
    for (const [side, list] of [
      [owner, pointers.owner],
      [haruka, pointers.haruka],
    ] as const) {
      side.page.on('websocket', (ws) => {
        const watch = watchBoard()
        ws.on('framereceived', (f) => {
          watch.frame('in', typeof f.payload === 'string' ? f.payload : new Uint8Array(f.payload))
          list.splice(0, list.length, ...watch.peers.values())
        })
      })
    }
    await haruka.page.goto(`${REAL}/b/${boardId}`)
    await owner.page.reload()
    for (const side of [owner, haruka]) {
      await expect(board(side.page).locator('canvas.excalidraw__canvas.interactive')).toBeVisible({ timeout: 20_000 })
    }
    await expect(owner.page.getByRole('img', { name: '開いている人: はるか' })).toBeVisible()
    await expect(haruka.page.getByRole('img', { name: '開いている人: うめ' })).toBeVisible()
    const box = await board(owner.page).boundingBox()
    const hbox = await board(haruka.page).boundingBox()
    if (!box || !hbox) throw new Error('the board has no box')
    await owner.page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2 - 120)
    await owner.page.mouse.move(box.x + box.width / 2 - 180, box.y + box.height / 2 - 100)
    await haruka.page.mouse.move(hbox.x + hbox.width / 2 + 160, hbox.y + hbox.height / 2 + 90)
    await haruka.page.mouse.move(hbox.x + hbox.width / 2 + 170, hbox.y + hbox.height / 2 + 100)
    const named = (list: unknown[], name: string) =>
      list.some((s) => {
        const st = s as { user?: { name?: string }; pointer?: { x?: unknown } | null }
        return st.user?.name === name && typeof st.pointer?.x === 'number'
      })
    await expect.poll(() => named(pointers.haruka, 'うめ')).toBe(true)
    await expect.poll(() => named(pointers.owner, 'はるか')).toBe(true)
    await shot(owner.page, 'T1-11_03_ボード_Chromium_うめ')
    await shot(haruka.page, 'T1-11_04_ボード_Firefox_はるか')

    expect(owner.problems).toEqual([])
    expect(haruka.problems).toEqual([])
    await owner.context.close()
    await haruka.context.close()
  } finally {
    await other.close()
  }
})

// -------------------------------------------------------------------------------------------------
// C1（一覧とタイル）、C2（フォルダ・スター〈前の名前はピン留め〉・検索）、C8（複製と元の記録）、直しの一覧 22（ごみ箱と戻す）。
// -------------------------------------------------------------------------------------------------
test('C1, C2, C8 and fix 22: tiles, folders, pins, search, duplicate (source kept), trash and restore on the real API', async ({
  browser,
}) => {
  const owner = await signIn(browser, OWNER)
  const { page } = owner
  const title = '一覧の確かめ（本物の経路）'
  const id = await create(owner, '文書', title)
  await body(page).click()
  await page.keyboard.type('一覧の確かめの本文')
  await expect(page.getByText('保存済み')).toBeVisible()

  // C1: 一覧に、種類の絵と題のカード。
  await page.getByRole('link', { name: '一覧に戻る' }).click()
  // 複製は同じ題になるので、カードは元の ID への道で探す。
  const card = page.locator('article', { has: page.locator(`a[href$="/d/${id}"]`) })
  await expect(card).toBeVisible()
  await shot(page, 'T1-11_10_一覧')

  // C2 フォルダ: 作って、カードを移す。
  await page.getByRole('button', { name: 'フォルダを作る' }).click()
  await page.getByRole('dialog', { name: 'フォルダを作る' }).getByLabel('フォルダの名前').fill('T1-11 のフォルダ')
  await page.getByRole('dialog', { name: 'フォルダを作る' }).getByRole('button', { name: '作る' }).click()
  await expect(page.getByText('フォルダ「T1-11 のフォルダ」を作りました')).toBeVisible()
  // 作ると、そのフォルダが開く（まだ空）。一覧に戻って、カードを移す。
  await expect(page.getByText('このフォルダは空です。')).toBeVisible()
  await page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: '一覧', exact: true }).click()
  await card.getByRole('button', { name: `${title} のメニュー` }).click()
  await page.getByRole('menuitem', { name: 'フォルダへ移す' }).click()
  const move = page.getByRole('dialog', { name: 'フォルダへ移す' })
  await move.getByText('T1-11 のフォルダ').click()
  await move.getByRole('button', { name: '移す' }).click()
  await expect(move).toBeHidden()
  await page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: 'T1-11 のフォルダ' }).click()
  // 横の「最近使ったもの」にも同じ題の道がある。カードは本体（main）で見る。
  await expect(page.getByRole('main').getByRole('link', { name: title })).toBeVisible()
  await shot(page, 'T1-11_11_フォルダの中')
  await page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: '一覧', exact: true }).click()

  // C2 スター（SPEC_projects T1。前の名前はピン留め）
  await card.getByRole('button', { name: `${title} のメニュー` }).click()
  await page.getByRole('menuitem', { name: 'スターを付ける' }).click()
  await expect(page.getByText('スターを付けました')).toBeVisible()
  // 横には「最近使ったもの」にも同じ題が出る。スターの節（見出しのすぐ後の一覧）で見る。
  await expect(
    page
      .getByTestId('nav-starred-heading')
      .locator('xpath=following-sibling::ul[1]')
      .getByRole('link', { name: title }),
  ).toBeVisible()

  // C2 検索: 題から探す。
  await page
    .getByRole('searchbox', { name: '題から探す' })
    .or(page.getByRole('textbox', { name: '題から探す' }))
    .fill('本物の経路')
  await expect(page.getByRole('link', { name: title }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: '条件2の文書', exact: true })).toHaveCount(0)
  await shot(page, 'T1-11_12_検索')
  await page
    .getByRole('searchbox', { name: '題から探す' })
    .or(page.getByRole('textbox', { name: '題から探す' }))
    .fill('')

  // C8 複製: 元を記録する。
  await card.getByRole('button', { name: `${title} のメニュー` }).click()
  await page.getByRole('menuitem', { name: '複製する' }).click()
  await expect(page.getByText(`「${title}」を複製しました`)).toBeVisible()
  const list = await api(owner, 'GET', '/api/artifacts?limit=100')
  const copy = (list.json.items as { id: string; title: string }[]).find((i) => i.id !== id && i.title.includes(title))
  if (!copy) throw new Error('the copy is not in the list')
  const copied = await api(owner, 'GET', `/api/artifacts/${copy.id}`)
  expect(copied.json).toMatchObject({ copiedFrom: { artifactId: id }, title })
  // 直し L（SPEC v04 10.2a の1）: 元にまだ版が無くても（打った直後）、複製の前に部屋が今の中身を版にするので、
  // 写しには打った字がある（前は版0で空だった。T1-2b で本物の環境でも見つけた）。
  expect(copied.json).toMatchObject({ currentVersion: 1, copiedFrom: { version: 1 } })
  await page.goto(`${REAL}/d/${copy.id}`)
  await expect.poll(() => text(page)).toBe('一覧の確かめの本文')
  await shot(page, 'T1-11_14_複製_版が無い元から')
  await page.goto(`${REAL}/`)

  // 直しの一覧 22: ごみ箱へ → ごみ箱の一覧 → 戻す → 一覧に戻る（本物の T1-5a の経路）。
  await card.getByRole('button', { name: `${title} のメニュー` }).click()
  await page.getByRole('menuitem', { name: 'ごみ箱へ' }).click()
  await expect(page.getByText(`「${title}」をごみ箱へ入れました`)).toBeVisible()
  await expect(card).toHaveCount(0)
  await page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: 'ごみ箱' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'ごみ箱' })).toBeVisible()
  await shot(page, 'T1-11_13_ごみ箱')
  await page.getByRole('button', { name: `${title} を戻す` }).click()
  await expect(page.getByText(`「${title}」を戻しました`)).toBeVisible()
  await page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: '一覧', exact: true }).click()
  await expect(card).toBeVisible()
  expect((await api(owner, 'GET', `/api/artifacts/${id}`)).status).toBe(200)

  expect(owner.problems).toEqual([])
  await owner.context.close()
})

// -------------------------------------------------------------------------------------------------
// C5（最初は本人だけ）、C6・D17（役割）、D18a（指名・組織の全員・リンク）、C4（共有のメニュー: 版、相手、
// リンクのコピー）、C7（外の人への表示）、C10・C11（外部共有のオンオフで公開リンクが止まり、再開する）。
// -------------------------------------------------------------------------------------------------
test('C4–C7, C10, C11, D17, D18a: only me at first, roles, named people, the whole organization, a public link and the external sharing switch', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const owner = await signIn(browser, OWNER)
  const haruka = await signIn(browser, HARUKA)
  const mio = await signIn(browser, MIO)
  const title = '共有の確かめ'
  const id = await create(owner, '文書', title)
  await body(owner.page).click()
  await owner.page.keyboard.type('版1の中身')
  await expect(owner.page.getByText('保存済み')).toBeVisible()

  // C5: 作った直後は本人だけ。ほかの人の一覧に出ず、開けない。
  for (const other of [haruka, mio]) {
    const listed = await api(other, 'GET', '/api/artifacts?limit=100')
    expect((listed.json.items as { id: string }[]).map((i) => i.id)).not.toContain(id)
    await other.page.goto(`${REAL}/d/${id}`)
    await expect(other.page.getByRole('heading', { name: 'この文書は見られません' })).toBeVisible()
  }
  await shot(mio.page, 'T1-11_20_C5_見られない')

  // D18a 指名 ＋ C6・D17: はるかに「閲覧」→ 読むだけ。
  await shareWith(owner.page, HARUKA, '閲覧できる', haruka)
  await haruka.page.goto(`${REAL}/d/${id}`)
  await expect.poll(() => text(haruka.page)).toBe('版1の中身')
  await expect(body(haruka.page)).not.toBeEditable()
  await expect(haruka.page.getByText('閲覧のみ').first()).toBeVisible()
  await expect(haruka.page.getByRole('button', { name: '共有', exact: true })).toHaveCount(0)
  await shot(haruka.page, 'T1-11_21_C6_閲覧')
  // 共有されたもの（タブ）に出る。
  await haruka.page.goto(`${REAL}/`)
  await haruka.page.getByRole('tab', { name: '共有されたもの' }).click()
  await expect(haruka.page.getByRole('main').getByRole('link', { name: title })).toBeVisible()

  // C6: 「コメント」に変える → コメントはできるが、本文は打てない。
  const roleIn = async (role: '閲覧できる' | 'コメントできる' | '編集できる') => {
    const dialog = await openShare(owner.page)
    await dialog.getByRole('button', { name: `${HARUKA.name} の役割: `, exact: false }).click()
    await owner.page
      .getByRole('menuitemradio', { name: role })
      .or(owner.page.getByRole('menuitem', { name: role }))
      .click()
    await expect(dialog.getByRole('button', { name: `${HARUKA.name} の役割: ${role}` })).toBeVisible()
    await owner.page.keyboard.press('Escape')
  }
  await roleIn('コメントできる')
  await haruka.page.goto(`${REAL}/d/${id}`)
  await expect(haruka.page.getByText('コメントできます').first()).toBeVisible()
  await expect(body(haruka.page)).not.toBeEditable()
  const thread = await api(haruka, 'POST', `/api/artifacts/${id}/threads`, {
    anchor: { kind: 'doc' },
    body: 'コメントの人として書きました',
  })
  expect([200, 201]).toContain(thread.status)
  await shot(haruka.page, 'T1-11_22_C6_コメント')

  // C6: 「編集」に変える → 打てる。D17: 編集の人は、名前の変更と削除ができない（オーナーだけ）。
  await roleIn('編集できる')
  await haruka.page.goto(`${REAL}/d/${id}`)
  await expect(body(haruka.page)).toBeEditable()
  await haruka.page.getByRole('button', { name: new RegExp(`${title}（題のメニュー）`) }).click()
  await expect(haruka.page.getByRole('menuitem', { name: '名前を変える' })).toHaveCount(0)
  await haruka.page.keyboard.press('Escape')
  const meta = (await api(owner, 'GET', `/api/artifacts/${id}`)).json as { metaRev: number }
  expect(
    (await api(haruka, 'PATCH', `/api/artifacts/${id}`, { metaRev: meta.metaRev, title: '乗っ取り' })).status,
  ).toBe(403)
  expect((await api(haruka, 'DELETE', `/api/artifacts/${id}`)).status).toBe(403)
  await shot(haruka.page, 'T1-11_23_D17_編集の人の題のメニュー')

  // D18a 組織の全員: みお（指名していない組織の人）が開ける（閲覧）。
  const audience = async (label: RegExp) => {
    const dialog = await openShare(owner.page)
    await dialog.getByRole('radio', { name: label }).check()
    await dialog.getByRole('button', { name: 'この設定にする' }).click()
    return dialog
  }
  let dialog = await audience(/組織の全員/)
  await expect(owner.page.getByText('見られる人を「組織の全員」にしました')).toBeVisible()
  await owner.page.keyboard.press('Escape')
  await mio.page.goto(`${REAL}/d/${id}`)
  await expect.poll(() => text(mio.page)).toMatch(/版1の中身/)
  await expect(body(mio.page)).not.toBeEditable()

  // D18a リンク ＋ C4: 見せる版を「今の中身を新しい版にして見せる」で固定し、URL をコピー。
  dialog = await audience(/リンクを知っている人/)
  const url = await dialog.getByRole('textbox', { name: '公開リンクの URL' }).inputValue()
  expect(url).toMatch(/\/s#[A-Za-z0-9_-]{43}$/) // 新しい形（T2b-8）
  await expect(dialog.getByText('この URL は、持ち主だけが、あとでこの窓からもう一度コピーできます。')).toBeVisible()
  await shot(owner.page, 'T1-11_24_C4_共有のメニュー_リンク')
  // C4 リンクのコピー（オーナーが開ける人向けのリンク）。
  await owner.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: REAL })
  await dialog.getByRole('button', { name: 'リンクをコピー' }).first().click()
  await expect(owner.page.getByText('コピーしました').first()).toBeVisible()
  // C4 版の選択: 「今の中身を新しい版にして見せる」で固定する。
  await dialog.getByRole('button', { name: '版を選ぶ' }).click()
  await dialog.getByRole('button', { name: 'リンクで見せる版' }).click()
  await owner.page
    .getByRole('menuitem', { name: '今の中身を新しい版にして見せる' })
    .or(owner.page.getByRole('menuitemradio', { name: '今の中身を新しい版にして見せる' }))
    .or(owner.page.getByRole('option', { name: '今の中身を新しい版にして見せる' }))
    .click()
  await expect(dialog.getByText(/いまは 版 \d+/).first()).toBeVisible()
  await shot(owner.page, 'T1-11_25_C4_見せる版')
  await dialog.getByRole('button', { name: '共有を閉じる' }).click()
  await expect(dialog).toBeHidden()
  // 固定の後に書き足す（公開リンクには出ない）。
  await body(owner.page).click()
  await owner.page.keyboard.press('End')
  await owner.page.keyboard.type('。固定の後の追記')
  await expect(owner.page.getByText('保存済み')).toBeVisible()

  // C7: 組織の外の人（ログインしていない）が開く → 「未検証の内容」の表示と、読むだけの本文。
  const outsider = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })
  const anon = await outsider.newPage()
  await anon.goto(url)
  await expect(anon.getByRole('note')).toHaveText('利用者が作った未検証の内容です。運営は中身を確かめていません。')
  await expect(anon.getByText('版1の中身')).toBeVisible()
  await expect(anon.getByText(/固定の後の追記/)).toHaveCount(0)
  await shot(anon, 'T1-11_26_C7_公開リンク')

  // C10・C11: 管理者が外部共有を切ると、公開リンクは止まる。入れ直すと、同じリンクが戻る。
  const toggle = async (on: boolean) => {
    await owner.page.goto(`${REAL}/settings?tab=rules`)
    const sw = owner.page.getByRole('switch', { name: '外部共有' })
    await expect(sw).toBeVisible()
    if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', String(on))
  }
  await toggle(false)
  await shot(owner.page, 'T1-11_27_C10_外部共有オフ')
  await anon.reload()
  await expect(anon.getByRole('heading', { level: 1, name: 'このリンクは使えません' })).toBeVisible()
  await shot(anon, 'T1-11_28_C11_止まったリンク')
  await owner.page.goto(`${REAL}/d/${id}`)
  dialog = await openShare(owner.page)
  // リンクがある文書では「止まっています」と出る（新しく作れない旨の文は、リンクが無いとき）。
  await expect(owner.page.getByText(/公開リンクと、組織の外の人への共有は、止まっています/).first()).toBeVisible()
  await shot(owner.page, 'T1-11_29_C11_共有のメニュー_止まっている')
  await dialog.getByRole('button', { name: '共有を閉じる' }).click()
  await toggle(true)
  await anon.reload()
  await expect(anon.getByText('版1の中身')).toBeVisible()
  await expect(anon.getByRole('note')).toBeVisible()

  for (const side of [owner, haruka, mio]) expect(side.problems).toEqual([])
  await outsider.close()
  for (const side of [owner, haruka, mio]) await side.context.close()
})
