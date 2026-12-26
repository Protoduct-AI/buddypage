import { type Browser, expect, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/index'
import {
  dropRoomConnections,
  editorText,
  HARUKA,
  OWNER,
  openAs,
  type Person,
  type SharedArtifact,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'

// T2a-5: 文書のエディター（SPEC v05 3章 T2a-5 の行の判定）。画面は本物（wrangler dev が配るビルド済みの束と CSP）。
// 部屋は、テストの中の部屋の代わり（packages/web/src/doc/room-relay.ts。本物の部屋と同じ順で答え、自分の更新も
// 配り返す）。部屋から届く更新（エージェントの書き込みの代わり）は、テストの中で直に作って流す（T2a-0 と同じ）。
// 本物の部屋での確かめは doc-editor-real.spec.ts。

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function open(browser: Browser, shared: SharedArtifact, person: Person) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, person)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).toBeEditable()
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

/** ページの中のエディター（Tiptap は編集する欄の DOM に自分を置く）。テストが選択を置くためだけに使う。 */
async function caretAfter(page: Page, needle: string) {
  await body(page).focus()
  await page.waitForTimeout(60) // ProseMirror のフォーカスの後の描き直し（20 ms）を待つ
  const ok = await page.evaluate((n) => {
    // biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
    const ed = (document.querySelector('.ProseMirror') as any).editor
    let at = -1
    ed.state.doc.descendants((node: { isText: boolean; text?: string }, pos: number) => {
      if (at < 0 && node.isText && node.text?.includes(n)) at = pos + node.text.indexOf(n) + n.length
    })
    if (at < 0) return false
    ed.commands.setTextSelection(at)
    return true
  }, needle)
  expect(ok).toBe(true)
}

const START = '最初の段落です。\n\n二つめの段落です。\n\n三つめの段落です。\n'

test('two people type in the same paragraph at once: both see the same text, each in their own order', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'editor' }], { markdown: START })
  const a = await open(browser, shared, OWNER)
  const b = await open(browser, shared, HARUKA)
  await caretAfter(a.page, '二つめの')
  await caretAfter(b.page, '二つめの段落です。')
  await Promise.all([a.page.keyboard.type('とても長い'), b.page.keyboard.type('続きを足します。')])
  const want = '最初の段落です。\n二つめのとても長い段落です。続きを足します。\n三つめの段落です。'
  await expect.poll(() => editorText(a.page)).toBe(want)
  await expect.poll(() => editorText(b.page)).toBe(want)
  expect(shared.relay.text).toBe(want)
  expect(a.problems).toEqual([])
  expect(b.problems).toEqual([])
  await a.context.close()
  await b.context.close()
})

test('while the room streams into another paragraph, what a person types stays, and so does the stream', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: START })
  const a = await open(browser, shared, OWNER)
  await caretAfter(a.page, '最初の段落です。')
  const stream = '（エージェントが少しずつ書いています）'
  const typing = a.page.keyboard.type('人が打った文。', { delay: 30 })
  for (let i = 0; i < stream.length; i += 2) {
    shared.relay.roomEdit(({ blocks }) => {
      const third = blocks[2] as (typeof blocks)[number]
      docModel.textOf(third, true)?.insert(docModel.textOf(third, true)?.length ?? 0, stream.slice(i, i + 2))
    })
    await a.page.waitForTimeout(25)
  }
  await typing
  const want = `最初の段落です。人が打った文。\n二つめの段落です。\n三つめの段落です。${stream}`
  await expect.poll(() => editorText(a.page)).toBe(want)
  await expect.poll(() => shared.relay.text).toBe(want)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('an agent’s cursor shows its room-given name, marked as an agent; a person’s shows the name only', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: START })
  const a = await open(browser, shared, OWNER)
  // エージェントのカーソルは、部屋が自分で入れる（user.kind = 'agent' と名前。T2a-3・T2a-4 の形の案）。
  shared.relay.roomPresence(515151, {
    user: { id: 'agent-1', name: '下書き係', kind: 'agent' },
    cursor: { anchor: shared.relay.position(1, 0), head: shared.relay.position(1, 3) },
  })
  const caret = a.page.locator('.doc-caret[data-cursor="agent-1"]')
  await expect(caret).toHaveText('下書き係（エージェント）')
  await expect(caret).toHaveAttribute('data-kind', 'agent')
  await expect(caret).toHaveAttribute('aria-hidden', 'true')
  await expect(a.page.getByRole('img', { name: /下書き係/ })).toBeVisible()
  shared.relay.roomPresence(515151, null)
  await expect(caret).toHaveCount(0)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('nesting stops at 32 levels: Tab in a deep list does not make an update the room would refuse', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '- 1\n' })
  const a = await open(browser, shared, OWNER)
  await caretAfter(a.page, '1')
  for (let i = 2; i <= 22; i++) {
    await a.page.keyboard.press('Enter')
    await a.page.keyboard.type(String(i))
    await a.page.keyboard.press('Tab')
  }
  const depth = await body(a.page).evaluate((el) => {
    let max = 0
    const walk = (n: Element, d: number) => {
      max = Math.max(max, d)
      for (const c of n.children) if (!c.classList.contains('doc-caret')) walk(c, d + 1)
    }
    for (const c of el.children) walk(c, 1)
    return max
  })
  // 項目1段 = 箇条書き・項目・段落の3つ。部屋の数え方（本文の直下が 1）で 32 を超えない。
  const nodes = docModel.blocks(docModel.root(shared.relay.doc, shared.relay.tabId)).map((b) => docModel.toNode(b))
  const deepest = (n: { content?: unknown[] }, d: number): number =>
    Math.max(
      d,
      ...((n.content ?? []) as { content?: unknown[]; type?: string }[])
        .filter((c) => c.type !== 'text')
        .map((c) => deepest(c, d + 1)),
    )
  expect(Math.max(...nodes.map((n) => deepest(n as { content?: unknown[] }, 1)))).toBeLessThanOrEqual(32)
  expect(depth).toBeGreaterThan(20)
  // 部屋（の代わり）は、書いた全部を受け取った（断られていない）。画面と同じ。
  await expect.poll(() => shared.relay.text.replace(/\n/g, '')).toBe((await editorText(a.page)).replace(/\n/g, ''))
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('completion condition (3): what I typed while the room did not get it is sent again on reconnect', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: START })
  const a = await open(browser, shared, OWNER)
  await caretAfter(a.page, '最初の段落です。')
  shared.relay.drop = true // 届く前に切れる
  await a.page.keyboard.type('届かなかった字')
  await expect.poll(() => editorText(a.page)).toContain('届かなかった字')
  expect(shared.relay.text).not.toContain('届かなかった字')
  shared.relay.drop = false
  await dropRoomConnections(shared)
  await expect
    .poll(() => shared.relay.text)
    .toBe('最初の段落です。届かなかった字\n二つめの段落です。\n三つめの段落です。')
  await expect(a.page.getByText('保存済み')).toBeVisible()
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('completion condition (2): when the room refuses, the text only this screen had is shown, then the screen takes the room’s document', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: START })
  const a = await open(browser, shared, OWNER)
  await caretAfter(a.page, '最初の段落です。')
  await a.page.keyboard.type('受け取られた。')
  await expect.poll(() => shared.relay.text).toContain('受け取られた。')
  // 切れている間に打った分を、つなぎ直しで送り直す → 部屋が断る（安全でない中身などのまね）。
  shared.relay.drop = true
  await a.page.keyboard.type('断られた字')
  shared.relay.refuse = 'content'
  shared.relay.drop = false
  await dropRoomConnections(shared)
  const kept = a.page.getByRole('textbox', { name: '保存できなかった文字' })
  await expect(kept).toHaveValue('断られた字')
  shared.relay.refuse = null
  await expect(a.page.getByRole('alert', { name: '保存できなかった文字があります' })).toBeVisible()
  // 画面は、部屋の中身に戻った（受け取られた分は残り、断られた分は無い）。
  await expect
    .poll(() => editorText(a.page))
    .toBe('最初の段落です。受け取られた。\n二つめの段落です。\n三つめの段落です。')
  await expect(body(a.page)).toBeEditable()
  await a.page.getByRole('button', { name: '閉じる' }).click()
  await expect(kept).toHaveCount(0)
  expect(a.problems.filter((p) => !p.includes('WebSocket'))).toEqual([])
  await a.context.close()
})

test('a viewer reads the editor without editing; the old-form document (rules 1) opens read-only as plain text', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'viewer' }], { markdown: '# 見出し\n\n本文です。\n' })
  const context = await browser.newContext({ locale: 'ja-JP' })
  const page = await context.newPage()
  await openAs(page, shared, HARUKA)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).not.toBeEditable()
  await expect(body(page).locator('h1')).toHaveText('見出し')
  await body(page).focus()
  await page.keyboard.type('書きかえ')
  expect(shared.relay.text).toBe('見出し\n本文です。')
  await context.close()

  const legacy = sharedArtifact('doc', [], { legacy: true })
  legacy.relay.doc.getText('body').insert(0, '段1の文書\n<b>そのまま</b>')
  const c2 = await browser.newContext({ locale: 'ja-JP' })
  const p2 = await c2.newPage()
  await openAs(p2, legacy, OWNER)
  await p2.goto(`/d/${legacy.artifact.id}`)
  await expect(p2.getByText('この文書は、前の形のままです')).toBeVisible()
  await expect(body(p2)).toHaveValue('段1の文書\n<b>そのまま</b>')
  await expect(body(p2)).not.toBeEditable()
  await c2.close()
})

test('right after the editor gets focus, ← on a selection at the very start leaves the caret there; typing does not replace the selected text', async ({
  browser,
}) => {
  // TF-E9: ProseMirror は「焦点が入って 200 ms の間に、選びが文書の頭へ畳まれた」のを、ブラウザーが焦点の時に選びを
  // 頭へ戻したものとみなし、前の選びを書き戻す。左矢印で頭へ畳んだときもそう扱われ、選んだ文字が残り、次に打った文字で
  // 置き換わっていた（コメントの欄が閉じて焦点が本文へ戻った直後などに起きる）。
  const shared = sharedArtifact('doc', [], { markdown: START })
  const a = await open(browser, shared, OWNER)
  // 焦点が入った時刻と ← を押した時刻を画面の中で取る（差が 200 ms 以上の回は、パッチが無くても通るので数えない）。
  await a.page.evaluate(() => {
    const w = window as unknown as { __focusAt: number; __arrowAt: number }
    const root = document.querySelector('.ProseMirror') as HTMLElement
    root.addEventListener('focus', () => {
      w.__focusAt = Date.now()
    })
    root.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'ArrowLeft') w.__arrowAt = Date.now()
      },
      true,
    )
  })
  let typed = 0
  let counted = 0
  for (let round = 0; round < 10 && counted < 5; round++) {
    await a.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await body(a.page).focus() // 焦点が入った（クリックではない。コメントの欄が閉じて焦点が戻るときと同じ）
    await a.page.evaluate(() => {
      const first = document.querySelector('.ProseMirror p')?.firstChild as Text
      const range = document.createRange()
      range.setStart(first, 0)
      range.setEnd(first, 2)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    })
    // エディターが選びを読んでから（読む前に押すと、確かめたいことにならない）。
    await a.page.waitForFunction(() => {
      // biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
      const sel = (document.querySelector('.ProseMirror') as any).editor.state.selection
      return sel.from === 1 && sel.to === 3
    })
    await a.page.keyboard.press('ArrowLeft')
    await expect.poll(() => a.page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true)
    await a.page.keyboard.type('「')
    typed++
    await expect
      .poll(() => editorText(a.page))
      .toBe(`${'「'.repeat(typed)}最初の段落です。\n二つめの段落です。\n三つめの段落です。`)
    const gap = await a.page.evaluate(() => {
      const w = window as unknown as { __focusAt: number; __arrowAt: number }
      return w.__arrowAt - w.__focusAt
    })
    if (gap >= 0 && gap < 200) counted++
  }
  // 焦点から ← までが 200 ms 未満の回が5回あった（確かめたい条件の中で確かめた）。
  expect(counted).toBe(5)
  expect(a.problems).toEqual([])
  await a.context.close()
})
