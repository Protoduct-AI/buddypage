import { type Browser, type CDPSession, chromium, expect, firefox, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/index'
import {
  dropRoomConnections,
  editorText,
  OWNER,
  openAs,
  type SharedArtifact,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'

// T2a-5: 日本語入力の守り（SPEC v05 の条件 b）。T2a-0 の 2.2 の 8場面と、試作の守りの穴の場面。
//
// 人は「二つめの段落です。」の末尾で変換を始め（読み「に」→「にほ」→「にほんご」）、その途中に、部屋から更新が届く
// （エージェントの書き込みの代わり。テストの中で直に作って流す。T2a-0 と同じやり方）。続けて「にほんごを」→
// 確定「日本語を」。
// 変換の起こし方（どちらも本物の日本語入力ではない。本物は手で確かめる。結果の文書の「本人に頼む確かめ」）:
//   cdp        Chromium の Input.imeSetComposition と Input.insertText（ブラウザーの IME の道を通る）。Chrome 系だけ。
//   synthetic  compositionstart/update/end と beforeinput/input、変換中の文字の DOM の書き換えを、ページの中で起こす
//              （ProseMirror の試しと同じ）。Firefox はこれだけ（CDP が無い）。
// ブラウザー: Playwright の Chromium、この端末の Google Chrome（channel: chrome）、Firefox。
// 部屋からの書き込みは4通り（T2a-0 と同じ）: 別の段落の文字、同じ段落の文字、同じ段落を見出しに入れ直す、後ろに
// 段落を少しずつ流す。部屋の代わりには、文字を救う仕組み（T2a-3）が無い。だから「入れ直す」場面は、確定した語が、
// 消えた段落の中身として部屋に届いた（＝本物の部屋なら救える）ことを見る。

test.use({ locale: 'ja-JP' })

type Method = 'cdp' | 'synthetic'
type Agent = 'other-block' | 'same-block-text' | 'same-block-retype' | 'stream-after'
const START = '最初の段落です。\n\n二つめの段落です。\n\n三つめの段落です。\n'
const AG = '【エ】'
const COMMIT = '日本語を'

interface Ctx {
  page: Page
  shared: SharedArtifact
  cdp: CDPSession | null
  problems: string[]
  close(): Promise<void>
}

async function setup(browser: Browser, method: Method): Promise<Ctx> {
  const shared = sharedArtifact('doc', [], { markdown: START })
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(page.getByRole('textbox', { name: '本文' })).toBeEditable()
  await page.getByRole('textbox', { name: '本文' }).focus()
  await page.waitForTimeout(60) // ProseMirror のフォーカスの後の描き直し（20 ms）を待つ
  await page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
    const ed = (document.querySelector('.ProseMirror') as any).editor
    let at = -1
    ed.state.doc.descendants((node: { isText: boolean; text?: string }, pos: number) => {
      if (at < 0 && node.isText && node.text?.includes('二つめの段落です。')) at = pos + node.text.length
    })
    ed.commands.setTextSelection(at)
  })
  const cdp = method === 'cdp' ? await context.newCDPSession(page) : null
  return { page, shared, cdp, problems, close: () => context.close() }
}

/** 変換を始める・読みを伸ばす。 */
async function compose(ctx: Ctx, method: Method, readings: string[]) {
  for (const r of readings) {
    if (method === 'cdp') {
      await ctx.cdp?.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    } else {
      await ctx.page.evaluate((s) => {
        // biome-ignore lint/suspicious/noExplicitAny: ページの中の作り物の変換の状態
        const w = window as any
        const dom = document.querySelector('.ProseMirror') as HTMLElement
        const sel = getSelection() as Selection
        if (!w.__comp) {
          dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
          let node = sel.anchorNode as Node
          let off = sel.anchorOffset
          if (node.nodeType !== Node.TEXT_NODE) {
            const t = document.createTextNode('')
            node.insertBefore(t, node.childNodes[off] ?? null)
            node = t
            off = 0
          }
          w.__comp = { node, off, len: 0 }
        }
        const c = w.__comp
        dom.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertCompositionText', data: s, bubbles: true }))
        ;(c.node as Text).replaceData(c.off, c.len, s)
        c.len = s.length
        sel.collapse(c.node, c.off + s.length)
        dom.dispatchEvent(new CompositionEvent('compositionupdate', { data: s, bubbles: true }))
        dom.dispatchEvent(
          new InputEvent('input', { inputType: 'insertCompositionText', data: s, isComposing: true, bubbles: true }),
        )
      }, r)
    }
    await ctx.page.waitForTimeout(60)
  }
}

/** 確定する（commit が空なら取り消し）。 */
async function commit(ctx: Ctx, method: Method, text: string) {
  if (method === 'cdp') {
    if (text === '') await ctx.cdp?.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    await ctx.cdp?.send('Input.insertText', { text })
  } else {
    await ctx.page.evaluate((s) => {
      // biome-ignore lint/suspicious/noExplicitAny: ページの中の作り物の変換の状態
      const w = window as any
      const dom = document.querySelector('.ProseMirror') as HTMLElement
      const c = w.__comp
      if (c?.node.isConnected) {
        dom.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromComposition', data: s, bubbles: true }))
        ;(c.node as Text).replaceData(c.off, Math.min(c.len, (c.node as Text).length - c.off), s)
        ;(getSelection() as Selection).collapse(c.node, c.off + s.length)
      }
      dom.dispatchEvent(new CompositionEvent('compositionend', { data: s, bubbles: true }))
      dom.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data: s, bubbles: true }))
      w.__comp = null
    }, text)
  }
  await ctx.page.waitForTimeout(300)
}

/** 部屋が作った書き込み（エージェントの代わり）。少しずつ流すものは、変換の途中に流し終える。 */
async function agentWrites(ctx: Ctx, agent: Agent) {
  const relay = ctx.shared.relay
  if (agent === 'other-block') {
    relay.roomEdit(({ blocks }) => docModel.textOf(blocks[2], true)?.insert(3, AG))
  } else if (agent === 'same-block-text') {
    relay.roomEdit(({ blocks }) => docModel.textOf(blocks[1], true)?.insert(3, AG))
  } else if (agent === 'same-block-retype') {
    relay.roomEdit(({ body, blocks }) => {
      const id = docModel.blockId(blocks[1] as (typeof blocks)[number]) as string
      docModel.remove(body, 1, 1)
      docModel.insert(body, 1, [
        { type: 'heading', attrs: { level: 2, id }, content: [{ type: 'text', text: '二つめの段落です。' }] },
      ])
    })
  } else {
    const text = `エージェントが少しずつ足す段落${AG}です。`
    relay.roomEdit(({ body }) => docModel.insert(body, 2, [{ type: 'paragraph', attrs: { id: 'agentpara1' } }]))
    for (let i = 0; i < text.length; i += 4) {
      relay.roomEdit(({ blocks }) => {
        const t = docModel.textOf(blocks[2], true)
        t?.insert(t.length, text.slice(i, i + 4))
      })
      await ctx.page.waitForTimeout(40)
    }
  }
}

const count = (text: string, part: string) => text.split(part).length - 1

const wanted: Record<Agent, string> = {
  'other-block': `最初の段落です。\n二つめの段落です。${COMMIT}\n三つめ${AG}の段落です。`,
  'same-block-text': `最初の段落です。\n二つめ${AG}の段落です。${COMMIT}\n三つめの段落です。`,
  // 部屋の代わりには救う仕組みが無いので、確定した語は消えた段落と一緒に見えなくなる（本物の部屋は救う。T2a-3）。
  'same-block-retype': '最初の段落です。\n二つめの段落です。\n三つめの段落です。',
  'stream-after': `最初の段落です。\n二つめの段落です。${COMMIT}\nエージェントが少しずつ足す段落${AG}です。\n三つめの段落です。`,
}

const BROWSERS = [
  { name: 'chromium', methods: ['cdp', 'synthetic'] as Method[], launch: () => chromium.launch() },
  { name: 'chrome', methods: ['cdp', 'synthetic'] as Method[], launch: () => chromium.launch({ channel: 'chrome' }) },
  { name: 'firefox', methods: ['synthetic'] as Method[], launch: () => firefox.launch() },
]

for (const b of BROWSERS) {
  test.describe(b.name, () => {
    let browser: Browser
    test.beforeAll(async () => {
      browser = await b.launch()
    })
    test.afterAll(async () => {
      await browser?.close()
    })

    for (const method of b.methods) {
      for (const agent of ['other-block', 'same-block-text', 'same-block-retype', 'stream-after'] as Agent[]) {
        test(`${method}: the room writes (${agent}) during composition; the committed word lands where it was typed`, async () => {
          const ctx = await setup(browser, method)
          await compose(ctx, method, ['に', 'にほ', 'にほんご'])
          await agentWrites(ctx, agent)
          await ctx.page.waitForTimeout(150)
          await compose(ctx, method, ['にほんごを'])
          await commit(ctx, method, COMMIT)
          const want = wanted[agent]
          await expect.poll(() => editorText(ctx.page)).toBe(want)
          await expect.poll(() => ctx.shared.relay.text).toBe(want)
          // 読みの字が残らない。確定した語は1回だけ。
          for (const text of [await editorText(ctx.page), ctx.shared.relay.text]) {
            expect(text).not.toContain('にほ')
            expect(count(text, COMMIT)).toBe(agent === 'same-block-retype' ? 0 : 1)
          }
          // 画面が書いたものだけを見ると、確定した語は、打った所（二つめの段落の末尾）に1回だけ入っている
          // （入れ直しの場面では、部屋が消した段落の中。本物の部屋はそれを救う。T2a-3）。
          const person = ctx.shared.relay.personView()
          expect(person).toContain(`二つめの段落です。${COMMIT}`)
          expect(count(person, COMMIT)).toBe(1)
          expect(person).not.toContain('にほ')
          if (agent === 'same-block-retype') {
            await expect(ctx.page.getByRole('textbox', { name: '本文' }).locator('h2')).toHaveText('二つめの段落です。')
            // 確定した語は、次の段落へ行っていない（守りの無い時の壊れ方）。
            expect(ctx.shared.relay.text).not.toContain(`${COMMIT}三つめ`)
          }
          expect(ctx.problems).toEqual([])
          await ctx.close()
        })
      }

      // ---- 試作の守りの穴（変換中にフォーカスを外す・取り消す・つなぎ直す・タブを替える・終わらない）----
      test(`${method}: focus leaves during composition → the screen is not left behind`, async () => {
        const ctx = await setup(browser, method)
        await compose(ctx, method, ['に', 'にほ'])
        await agentWrites(ctx, 'same-block-text')
        await ctx.page.waitForTimeout(150)
        // フォーカスを外す（cdp: ブラウザーが変換を終える。synthetic: 終わりの知らせが来ないまま外れる）。
        await ctx.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await expect.poll(() => editorText(ctx.page)).toContain(`二つめ${AG}の段落です。`)
        await expect.poll(async () => (await editorText(ctx.page)) === ctx.shared.relay.text).toBe(true)
        await ctx.close()
      })

      test(`${method}: composition cancelled → the room's change is applied, nothing of the reading is left`, async () => {
        const ctx = await setup(browser, method)
        await compose(ctx, method, ['に', 'にほ', 'にほんご'])
        await agentWrites(ctx, 'same-block-text')
        await ctx.page.waitForTimeout(150)
        await commit(ctx, method, '')
        const want = `最初の段落です。\n二つめ${AG}の段落です。\n三つめの段落です。`
        await expect.poll(() => editorText(ctx.page)).toBe(want)
        await expect.poll(() => ctx.shared.relay.text).toBe(want)
        expect(ctx.shared.relay.personView()).not.toContain('にほ')
        await ctx.close()
      })

      test(`${method}: reconnect during composition (the diff is held too) → after commit, both are there`, async () => {
        const ctx = await setup(browser, method)
        await compose(ctx, method, ['に', 'にほ', 'にほんご'])
        await dropRoomConnections(ctx.shared)
        // 切れている間に、部屋が同じ段落を直す（つなぎ直しの差分 step 2 に入る）。
        await agentWrites(ctx, 'same-block-text')
        await expect.poll(() => ctx.shared.relay.connections).toBe(1)
        await ctx.page.waitForTimeout(300)
        await compose(ctx, method, ['にほんごを'])
        await commit(ctx, method, COMMIT)
        const want = wanted['same-block-text']
        await expect.poll(() => editorText(ctx.page)).toBe(want)
        await expect.poll(() => ctx.shared.relay.text).toBe(want)
        expect(ctx.problems.filter((p) => !p.includes('WebSocket'))).toEqual([])
        await ctx.close()
      })

      test(`${method}: the tab is hidden during composition → the room's change is applied`, async () => {
        const ctx = await setup(browser, method)
        await compose(ctx, method, ['に', 'にほ'])
        await agentWrites(ctx, 'other-block')
        await ctx.page.waitForTimeout(150)
        await ctx.page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await expect.poll(() => editorText(ctx.page)).toContain(`三つめ${AG}の段落です。`)
        await ctx.close()
      })
    }

    test('synthetic: a composition that never ends does not keep the screen old (time limit)', async () => {
      const ctx = await setup(browser, 'synthetic')
      await compose(ctx, 'synthetic', ['に', 'にほ'])
      await agentWrites(ctx, 'other-block')
      await ctx.page.waitForTimeout(1000)
      // 変換中は、まだ見えない（守り）。
      expect(await editorText(ctx.page)).not.toContain(AG)
      // 上限（5秒）を越えると、変換中でも当てる。
      await expect.poll(() => editorText(ctx.page), { timeout: 8000 }).toContain(`三つめ${AG}の段落です。`)
      await ctx.close()
    })
  })
}
