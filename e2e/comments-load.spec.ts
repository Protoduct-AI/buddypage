import { type Browser, expect, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/yjs'
import { type FakeThread, OWNER, openAs, type SharedArtifact, sharedArtifact, watchErrors } from './fixtures/doc-api'

// 波2の小さな直し 7（T2a-8 のレビューの気づき3。T2a-12 の判定「コメントの多い大きい文書で、相手が打っている間の画面の
// 重さを測る」と同じ測り）。部屋の代わり（room-relay）が「相手の打鍵」を1字ずつ配り、見ている人の画面で、部屋から
// 届いた取引1つを描き終えるまでの時間（エディターの dispatch の時間）と、長い処理（50 ms 超え）を数える。
// コメント 0 件と 200 件を、同じ文書で比べる。数字は手元の端末のもの（結果の文書に書く）。

test.use({ locale: 'ja-JP' })

const LINE = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(5)
const KEYS = 120
const INTERVAL_MS = 40

function makeDoc(paras: number, comments: number): SharedArtifact {
  const markdown = `${Array.from({ length: paras }, (_, i) => `段落${i}。${LINE}`).join('\n\n')}\n\n最後の段落です。\n`
  const shared = sharedArtifact('doc', [], { markdown })
  const step = Math.max(1, Math.floor(paras / Math.max(1, comments)))
  for (let i = 0; i < comments; i++) {
    const block = (i * step) % paras
    const thread: FakeThread = {
      id: `t${i + 1}`,
      anchor: { v: 1, start: shared.relay.position(block, 3), end: shared.relay.position(block, 13) },
      tabId: shared.relay.tabId,
      blockId: null,
      quote: LINE.slice(0, 10),
      status: 'open',
      comments: [
        {
          id: `c${i + 1}`,
          authorId: OWNER.id,
          author: OWNER.name,
          authorKind: 'person',
          body: `コメント${i + 1}`,
          deleted: false,
          createdAt: Date.now(),
          editedAt: null,
          reactions: [],
        },
      ],
    }
    shared.comments.threads.push(thread)
  }
  return shared
}

/** 部屋から届いた取引を描く時間を、ページの中で測る（エディターの dispatch を包む）。 */
async function watchDispatch(page: Page) {
  await page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
    const view = (document.querySelector('.ProseMirror') as any).editor.view
    const times: number[] = []
    const longTasks: number[] = []
    const original = view.dispatch.bind(view)
    view.dispatch = (tr: unknown) => {
      const t0 = performance.now()
      original(tr)
      times.push(performance.now() - t0)
    }
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration)
    })
    observer.observe({ type: 'longtask', buffered: false })
    ;(window as unknown as { __load: unknown }).__load = { times, longTasks }
  })
}

async function readLoad(page: Page) {
  return page.evaluate(() => {
    const { times, longTasks } = (window as unknown as { __load: { times: number[]; longTasks: number[] } }).__load
    const sorted = [...times].sort((a, b) => a - b)
    const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0
    return {
      count: times.length,
      median: pick(0.5),
      p95: pick(0.95),
      max: sorted.at(-1) ?? 0,
      longTasks: longTasks.length,
      longest: Math.max(0, ...longTasks),
    }
  })
}

async function measure(browser: Browser, paras: number, comments: number) {
  const shared = makeDoc(paras, comments)
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(page.getByText('最後の段落です。')).toBeAttached({ timeout: 30_000 })
  if (comments > 0) {
    await expect
      .poll(() => page.locator('.doc-editor [data-comment-thread]').count(), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(comments)
  }
  await watchDispatch(page)
  // 相手が、文書の真ん中の段落の頭に、1字ずつ打つ（部屋から届く取引1つが1字）。
  const target = Math.floor(paras / 2)
  for (let i = 0; i < KEYS; i++) {
    shared.relay.roomEdit(({ blocks }) => {
      const text = docModel.textOf(blocks[target]!, false) as { insert(index: number, text: string): void }
      text.insert(0, 'あ')
    })
    await page.waitForTimeout(INTERVAL_MS)
  }
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __load: { times: number[] } }).__load.times.length))
    .toBeGreaterThanOrEqual(KEYS)
  const load = await readLoad(page)
  if (comments > 0) {
    // 印は、相手が打った後も全部残る（読み直しで落ちていない）。
    expect(await page.locator('.doc-editor [data-comment-thread]').count()).toBeGreaterThanOrEqual(comments)
  }
  expect(problems).toEqual([])
  await context.close()
  return { ...load, mib: shared.relay.bytes / 1024 / 1024 }
}

const fmt = (n: number) => n.toFixed(1)

for (const paras of [3000, 500]) {
  test(`remote typing with 0 and 200 comments (${paras} paragraphs)`, async ({ browser }) => {
    test.setTimeout(180_000)
    const results: Record<string, Awaited<ReturnType<typeof measure>>> = {}
    for (const comments of [0, 200]) results[comments] = await measure(browser, paras, comments)
    for (const [comments, r] of Object.entries(results)) {
      console.log(
        `[comments-load] ${paras} paragraphs (${r.mib.toFixed(2)} MiB), ${comments} comments: ` +
          `per remote transaction median ${fmt(r.median)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms ` +
          `(${r.count} transactions); long tasks ${r.longTasks} (longest ${fmt(r.longest)} ms)`,
      )
    }
    // 目安: コメント 200 件でも、相手の1字を描くのが半フレーム（8 ms）に収まる（中央値）。全部の印を読み直していた
    // 前の作りは、3,000 段落で中央値 11.2 ms だった（手元の端末）。
    expect(results[200]!.median).toBeLessThan(8)
  })
}
