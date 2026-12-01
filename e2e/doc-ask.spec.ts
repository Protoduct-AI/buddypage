// エージェントの質問のカード（T2a-10。SPEC v05 の T2a-10 の行と6章）。3人ぶんのブラウザーを、部屋の代わり（room-relay）
// と、質問の API の代わり（fixtures/questions-api.ts）につなぐ。部屋が合図を送る相手を受け取る人ごとの権限で選ぶこと、
// サーバーが編集できる人だけに一覧と答えを通すことは、本物のテスト（packages/api の room/room-questions.test.ts、
// routes/questions.test.ts）が見る。
//
// 見ること:
// - エージェントが質問を出すと、開いている編集できる人（持ち主・編集）に、読み直さずにカードが出る（部屋の合図）。
// - コメントの人には、カードが出ず、一覧も読みに行かない。
// - 選択肢の文字は、文字としてだけ出る（スクリプトや画像にならない）。だれのエージェントかが出る。
// - 1人が答えると、ほかの人の画面からもカードが消える。キーボードだけで選べる。自分で書いて答えられる。
import { type Browser, expect, type Page, test } from '@playwright/test'
import {
  HARUKA,
  MIO,
  OWNER,
  openAs,
  type Person,
  type SharedArtifact,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'
import { agentAsks, answerQuestions, type QuestionServer, questionServer } from './fixtures/questions-api'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const SHOTS = process.env.ASK_SHOTS_DIR

async function open(browser: Browser, shared: SharedArtifact, server: QuestionServer, person: Person) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  await openAs(page, shared, person)
  await answerQuestions(page, shared, server, person)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(page.getByRole('textbox', { name: '本文' })).toBeVisible()
  return { page, context, problems, dialogs }
}

const cards = (page: Page) => page.getByRole('region', { name: 'エージェントからの質問' }).getByRole('article')

test('a question reaches the people who can edit at once, shows its text as plain text, and closes for everyone once answered', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [
    { person: HARUKA, role: 'editor' },
    { person: MIO, role: 'commenter' },
  ])
  const server = questionServer()
  const owner = await open(browser, shared, server, OWNER)
  const haruka = await open(browser, shared, server, HARUKA)
  const mio = await open(browser, shared, server, MIO)

  // 開いた時点では、カードは無い。
  await expect(cards(owner.page)).toHaveCount(0)

  // エージェントが質問を出す。部屋は、編集できる2人にだけ合図を送る（コメントの人には送らない）。
  const sent = agentAsks(shared, server, {
    id: 'q1',
    prompt: '報告書の構成はどちらにしますか？\n（あとで変えられます）',
    options: [
      { label: '章ごとにまとめる', description: '<b>見出し</b>ごとに分ける' },
      { label: '<img src=x onerror="alert(1)"><script>alert(2)</script>', description: null },
    ],
  })
  expect(sent).toBe(2)
  for (const who of [owner, haruka]) {
    await expect(cards(who.page)).toHaveCount(1)
    const card = cards(who.page).first()
    await expect(card.getByText('エージェント', { exact: true })).toBeVisible()
    await expect(card.getByText('うめ さんのエージェント（Writer App）')).toBeVisible()
    await expect(card.getByText('<img src=x onerror="alert(1)"><script>alert(2)</script>')).toBeVisible()
    await expect(card.getByText('<b>見出し</b>ごとに分ける')).toBeVisible()
    expect(await card.locator('img, script, b').count()).toBe(0)
  }
  if (SHOTS) await owner.page.screenshot({ path: `${SHOTS}/doc-ask-card.png`, fullPage: false })

  // コメントの人には、カードが出ず、一覧も読みに行かない。
  await expect(cards(mio.page)).toHaveCount(0)
  expect(server.reads).not.toContain(MIO.id)

  // はるかが選ぶ。持ち主の画面からも、読み直さずにカードが消える。
  await cards(haruka.page)
    .first()
    .getByRole('button', { name: /章ごとにまとめる/ })
    .click()
  await expect(cards(haruka.page)).toHaveCount(0)
  await expect(cards(owner.page)).toHaveCount(0)
  expect(server.questions[0]?.answer).toEqual({ choice: 0 })
  expect(server.questions[0]?.answeredBy).toBe(HARUKA.id)

  for (const who of [owner, haruka, mio]) {
    expect(who.dialogs).toEqual([])
    expect(who.problems).toEqual([])
  }
  await Promise.all([owner.context.close(), haruka.context.close(), mio.context.close()])
})

test('keyboard only: choose an option with Tab and Enter; write an answer in your own words', async ({ browser }) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'editor' }])
  const server = questionServer()
  const owner = await open(browser, shared, server, OWNER)
  agentAsks(shared, server, { id: 'q-key', prompt: '見出しの言葉は？' })
  await expect(cards(owner.page)).toHaveCount(1)

  // 1つ目の選択肢にフォーカスを置き、Tab で2つ目へ、Enter で選ぶ。
  await cards(owner.page).first().getByRole('button', { name: 'はい' }).focus()
  await owner.page.keyboard.press('Tab')
  await expect(cards(owner.page).first().getByRole('button', { name: 'いいえ' })).toBeFocused()
  await owner.page.keyboard.press('Enter')
  await expect(cards(owner.page)).toHaveCount(0)
  expect(server.questions[0]?.answer).toEqual({ choice: 1 })
  await expect(owner.page.getByTestId('ask-status')).toHaveText('答えを送りました。')

  // 自分で書いて答える。
  agentAsks(shared, server, { id: 'q-text', prompt: '題は何にしますか？', allowOther: true })
  await expect(cards(owner.page)).toHaveCount(1)
  await cards(owner.page).first().getByRole('button', { name: '自分で答える' }).click()
  const box = cards(owner.page).first().getByRole('textbox', { name: '答え（自分で書く）' })
  await box.fill('11月の在庫の報告')
  if (SHOTS) await owner.page.screenshot({ path: `${SHOTS}/doc-ask-write.png`, fullPage: false })
  await cards(owner.page).first().getByRole('button', { name: '答えを送る' }).click()
  await expect(cards(owner.page)).toHaveCount(0)
  expect(server.questions[1]?.answer).toEqual({ text: '11月の在庫の報告' })
  expect(owner.problems).toEqual([])
  await owner.context.close()
})

test('a card already answered elsewhere: the late answer is told "closed" and the card goes away', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'editor' }])
  const server = questionServer()
  const owner = await open(browser, shared, server, OWNER)
  agentAsks(shared, server, { id: 'q-late', prompt: 'どちら？' })
  await expect(cards(owner.page)).toHaveCount(1)
  // 合図が届く前に、ほかの人が答えた（合図は送らない）。
  const q = server.questions[0]
  if (q) {
    q.status = 'answered'
    q.answeredBy = HARUKA.id
  }
  await cards(owner.page).first().getByRole('button', { name: 'はい' }).click()
  await expect(cards(owner.page)).toHaveCount(0)
  await expect(owner.page.getByTestId('ask-notice')).toHaveText('この質問には、もう答えが届いたか、時間が過ぎました。')
  // ほかの人の答えは変わらない。
  expect(server.questions[0]?.answeredBy).toBe(HARUKA.id)
  await owner.context.close()
})
