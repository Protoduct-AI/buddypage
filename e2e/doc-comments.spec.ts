// 選んだ文字へのコメント（T2a-8。SPEC v05 の T2a-8 の行）。2人ぶんのブラウザーを、部屋の代わり（room-relay）と
// コメントの API の代わり（fixtures/doc-api.ts の answerComments）につなぐ。部屋が合図を送る相手を、受け取る人ごとの
// 権限で選ぶこと（下がったら止めること）は、本物の部屋のテスト（packages/api/src/room/room-comments.test.ts）が見る。
//
// 見ること:
// - コメントの役割の人が、選んだ文字にコメントできる（コメントだけの浮く帯）。書いても本文は変わらない。
// - 開いているほかの人に、読み直さずに出る（部屋の合図。10秒ごとの読み直しは無い）。
// - 印の前に打っても、印は同じ文字に付いたまま。その文字が消されたら、スレッドは「元の文字が消えました」と残る。
// - 持ち主は、ほかの人のコメントを消せる。
// - 閲覧の人には、コメントも印も出ない（一覧も読みに行かない）。
import { type Browser, expect, type Page, test } from '@playwright/test'
import {
  editorText,
  HARUKA,
  MIO,
  OWNER,
  openAs,
  type Person,
  type SharedArtifact,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const TEXT = '在庫の報告です。ここに大事な言葉があります。'

async function open(browser: Browser, shared: SharedArtifact, person: Person) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, person)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect.poll(() => editorText(page)).toBe(TEXT)
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const bubble = (page: Page) => page.getByRole('toolbar', { name: '選んだ文字の道具' })
const panel = (page: Page) => page.getByRole('complementary')
/** 本文の印の付いた文字（印が分かれて描かれても、つないで読む）。 */
const marked = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.doc-editor [data-comment-thread]')].map((n) => n.textContent).join(''),
  )

/** 本文の中の文字を選ぶ（読むだけの欄でも選べる。印の飾りで文字の節が分かれていても、つないで探す）。 */
async function selectText(page: Page, text: string) {
  await body(page).focus()
  await page.evaluate((target) => {
    const root = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
    const all = nodes.map((n) => n.data).join('')
    const at = all.indexOf(target)
    if (at < 0) throw new Error(`text not found: ${target}`)
    const locate = (offset: number, end: boolean) => {
      let seen = 0
      for (const node of nodes) {
        if (end ? offset <= seen + node.data.length : offset < seen + node.data.length)
          return { node, at: offset - seen }
        seen += node.data.length
      }
      throw new Error('offset out of range')
    }
    const from = locate(at, false)
    const to = locate(at + target.length, true)
    const range = document.createRange()
    range.setStart(from.node, from.at)
    range.setEnd(to.node, to.at)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, text)
}

/** 本文の、ある文字の前にカーソルを置いて打つ（打てる人）。 */
async function typeBefore(page: Page, before: string, text: string) {
  await selectText(page, before)
  // エディターが選びを読んでから（浮く帯が出てから）左へ。選びが畳まれた（帯が消えた）のを見てから打つ。
  // 左矢印は1回だけ押す（押し直さない）。選びが残れば、次に打つ文字が選んだ文字を置き換える（人の文字が消える）ので、
  // ここで落ちる。TF-E9: 欄が焦点を本文へ戻した直後に文書の頭で押すと、ProseMirror が前の選びを書き戻していた
  // （patches/prosemirror-view-1.43.1.patch で直した。doc-editor.spec.ts に確かめのテストがある）。
  await expect(bubble(page)).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => page.evaluate(() => window.getSelection()?.isCollapsed ?? false)).toBe(true)
  await expect(bubble(page)).toBeHidden()
  await page.keyboard.type(text)
}

test('a commenter comments on selected text; the owner sees it at once, and the mark follows the same characters', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'commenter' }], { markdown: `${TEXT}\n` })
  const owner = await open(browser, shared, OWNER)
  const mio = await open(browser, shared, MIO)
  const docBefore = shared.relay.text

  // コメントの人: 書式の帯は無く、浮く帯は「コメント」だけ。
  await selectText(mio.page, '大事な言葉')
  await expect(bubble(mio.page)).toBeVisible()
  await expect(bubble(mio.page).getByRole('button')).toHaveText(['コメント'])
  await bubble(mio.page).getByRole('button', { name: 'コメント' }).click()
  const draft = mio.page.getByTestId('comment-draft')
  await expect(draft.getByLabel('コメントを付けた文字')).toHaveText('大事な言葉')
  await expect(draft.getByRole('textbox', { name: '選んだ文字へのコメント' })).toBeFocused()
  await mio.page.keyboard.type('ここは言い換えたい')
  await draft.getByRole('button', { name: '投稿する' }).click()
  await expect(panel(mio.page).getByText('ここは言い換えたい')).toBeVisible()
  await expect.poll(() => marked(mio.page)).toBe('大事な言葉')

  // 持ち主の画面に、読み直さずに出る（部屋の合図）。コメントを書いても本文は変わらない。
  expect(shared.comments.signals).toBe(1)
  await expect.poll(() => marked(owner.page)).toBe('大事な言葉')
  expect(shared.relay.text).toBe(docBefore)
  const thread = shared.comments.threads[0]
  expect(thread?.quote).toBe('大事な言葉')
  expect(JSON.stringify(thread?.anchor)).toContain('"v":1')

  // 印を押すと、右の欄でそのスレッドが開く。
  await owner.page.locator('.doc-editor [data-comment-thread]').first().click()
  await expect(panel(owner.page).locator('article[data-active]')).toContainText('ここは言い換えたい')

  // 持ち主が、印の文字のすぐ前と、段落の頭に打つ。印は同じ文字に付いたまま（2人とも）。
  await typeBefore(owner.page, '大事な言葉', 'とても')
  await typeBefore(owner.page, '在庫', '【速報】')
  await expect.poll(() => editorText(mio.page)).toBe('【速報】在庫の報告です。ここにとても大事な言葉があります。')
  for (const page of [owner.page, mio.page]) await expect.poll(() => marked(page)).toBe('大事な言葉')

  // 持ち主が、その文字を消す。スレッドは「元の文字が消えました」と残る。
  await selectText(owner.page, 'とても大事な言葉')
  await owner.page.keyboard.press('Backspace')
  await expect.poll(() => editorText(mio.page)).toBe('【速報】在庫の報告です。ここにがあります。')
  for (const page of [owner.page, mio.page]) {
    await expect.poll(() => marked(page)).toBe('')
    await expect(panel(page).getByTestId('thread-text-gone')).toHaveText('元の文字が消えました')
    await expect(panel(page).getByText('ここは言い換えたい')).toBeVisible()
  }
  expect(owner.problems).toEqual([])
  expect(mio.problems).toEqual([])
  await owner.context.close()
  await mio.context.close()
})

test("the owner deletes someone else's comment; it disappears for the author without reloading", async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'commenter' }], { markdown: `${TEXT}\n` })
  const owner = await open(browser, shared, OWNER)
  const mio = await open(browser, shared, MIO)
  await selectText(mio.page, '報告')
  await mio.page.keyboard.press('Control+Alt+KeyM')
  await mio.page.keyboard.type('誤って書いた')
  await mio.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect(panel(mio.page).getByText('誤って書いた')).toBeVisible()

  await owner.page.getByRole('button', { name: 'コメントの欄を出す' }).click()
  const card = panel(owner.page).getByRole('article').filter({ hasText: '誤って書いた' })
  await expect(card.getByRole('button', { name: '編集' })).toHaveCount(0)
  await card.getByRole('button', { name: '削除（持ち主として）' }).click()
  await expect(card.getByText('ほかの人のコメントを削除しますか？ 削除したことは記録に残ります。')).toBeVisible()
  await card.getByRole('button', { name: '削除', exact: true }).click()
  await expect(panel(mio.page).getByText('誤って書いた')).toHaveCount(0)
  await expect.poll(() => marked(mio.page)).toBe('')
  expect(owner.problems).toEqual([])
  expect(mio.problems).toEqual([])
  await owner.context.close()
  await mio.context.close()
})

test('a viewer sees no comments and no marks, and never reads the comment list', async ({ browser }) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'viewer' }], { markdown: `${TEXT}\n` })
  shared.comments.threads = [
    {
      id: 't1',
      anchor: {
        v: 1,
        start: { item: { client: 1, clock: 0 }, assoc: 0 },
        end: { item: { client: 1, clock: 2 }, assoc: -1 },
      },
      tabId: null,
      blockId: null,
      quote: '在庫',
      status: 'open',
      comments: [],
    },
  ]
  const v = await open(browser, shared, HARUKA)
  await expect(v.page.getByRole('button', { name: 'コメントの欄を出す' })).toHaveCount(0)
  await selectText(v.page, '大事な言葉')
  await v.page.keyboard.press('Control+Alt+KeyM')
  await expect(bubble(v.page)).toHaveCount(0)
  // 部屋が合図を送っても、閲覧の人には届かない（部屋の代わりも、本物と同じく送らない）。
  expect(shared.relay.comments()).toBe(0)
  await v.page.waitForTimeout(300)
  expect(await marked(v.page)).toBe('')
  expect(shared.comments.reads).toEqual([])
  expect(v.problems).toEqual([])
  await v.context.close()
})

test('keyboard only: a commenter adds a comment on the whole document from the top bar (T2a-12)', async ({
  browser,
}) => {
  // 制限の一覧に書く「全体へのコメントは、キーボードだけで付けられる」を、本物の文書の画面で確かめる（コメントの役割の
  // 人は、読むだけの本文をキーボードだけでは選べないため、位置つきのコメントにはマウスかタッチが要る。段2b の D21）。
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'commenter' }], { markdown: `${TEXT}\n` })
  const mio = await open(browser, shared, MIO)
  const page = mio.page
  const docBefore = shared.relay.text
  const isFocused = (target: ReturnType<Page['getByRole']>) =>
    target.evaluate((el) => el === document.activeElement).catch(() => false)
  /** Tab だけで、目当ての要素に焦点が来るまで進む（マウスは使わない）。 */
  const tabTo = async (target: ReturnType<Page['getByRole']>, label: string, max = 40) => {
    for (let i = 0; i < max; i++) {
      if (await isFocused(target)) return
      await page.keyboard.press('Tab')
    }
    throw new Error(`Tab did not reach ${label}`)
  }
  await page.locator('body').focus()
  // コメントの欄が閉じていれば、上の帯の「コメントの欄を出す」へ Tab で行き、Enter で開く。
  const show = page.getByRole('button', { name: 'コメントの欄を出す' })
  if ((await show.count()) > 0) {
    await tabTo(show, 'コメントの欄を出す')
    await page.keyboard.press('Enter')
  }
  const field = panel(page).getByRole('textbox', { name: '全体へのコメント' })
  await expect(field).toBeVisible()
  await tabTo(field, '全体へのコメント')
  await page.keyboard.type('全体として、数字の出典を足したい')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  // 送ったコメントは一覧に出て、欄は空に戻る。一覧と欄の空は別々の描き直しなので、重い機械では、一覧に出た後もまだ欄に
  // 同じ文字が残る一瞬がある（T3a-7）。パネル全体の文字で探すと2つに当たって落ちていたので、一覧の項目で見て、欄の空も見る。
  await expect(panel(page).getByRole('listitem').getByText('全体として、数字の出典を足したい')).toBeVisible()
  await expect(field).toHaveValue('')
  const thread = shared.comments.threads.at(-1)
  expect(thread?.anchor ?? null).toBeNull()
  expect(shared.relay.text).toBe(docBefore)
  expect(mio.problems).toEqual([])
  await mio.context.close()
})
