// 承認の画面（T1-8b）のテスト。サーバーは作り物の fetch（答えの形は packages/api の routes/approvals.ts）。
// React の更新を起こす操作は act の中で行う（`press`）。時刻に頼らない（期限の判定はサーバーがする）。

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { press, unnamedButtons } from '@/shell/list/testing'
import { ApprovalScreen } from './ApprovalScreen'
import type { ApprovalView, SlideChangeRow } from './api'
import { writesLayout } from './SlidesChange'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import { slidesWeb } from '@/slides/web-rules'

/** 行の値（`dd`）の文字。 */
const value = (slot: string) => document.querySelector(`[data-slot="${slot}"] dd`)?.textContent ?? ''

const HASH = 'a'.repeat(64)

const pending = (fields: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'ap1',
  state: 'pending',
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'doc1', title: '来期の計画', kind: 'doc' },
  requester: { via: 'oauth', agentName: 'Helper Agent', onBehalfOf: 'はるか' },
  change: {
    kind: 'add',
    subject: { type: 'user', name: 'みな', email: null, shortId: 'u1234567', outsider: true },
    after: { role: 'editor', version: 'latest', expiresAt: null },
  },
  baseMetaRev: 4,
  currentMetaRev: 4,
  changeHash: HASH,
  createdAt: '2026-11-25T00:00:00.000Z',
  expiresAt: '2026-11-26T00:00:00.000Z',
  decidedAt: null,
  ...fields,
})

type Reply = { status: number; body: unknown }
let calls: { method: string; path: string; body: unknown }[] = []
let replies: Record<string, Reply> = {}
const realFetch = globalThis.fetch

beforeEach(() => {
  setLocale('ja')
  calls = []
  replies = {}
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const reply = replies[`${method} ${path}`] ?? { status: 500, body: { error: 'unexpected' } }
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

async function open(view: ApprovalView | null, status = 200) {
  replies['GET /api/approvals/ap1'] = { status, body: view ? { approval: view } : { error: 'not_found' } }
  await act(async () => {
    render(<ApprovalScreen id="ap1" />)
  })
}

describe('the approval screen', () => {
  test('says who asks, for what, and exactly what would widen (person, role, version, end); every button has a name', async () => {
    await open(pending())
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading.textContent).toBe('エージェントが共有を広げようとしています')
    // 読み終えたら、焦点は見出しに（キーボードと読み上げが、そこから始まる）。
    expect(document.activeElement).toBe(heading)
    const requester = document.querySelector('[data-slot="requester"]')?.textContent ?? ''
    expect(requester).toContain('Helper Agent（はるか 経由）')
    expect(requester).toContain('確かめていません')
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('来期の計画')
    const subject = value('subject') ?? ''
    expect(subject).toContain('みな')
    expect(subject).toContain('ゲストとして足されます')
    expect(value('role')).toBe('編集')
    expect(value('version')).toContain('最新の版')
    expect(value('expires')).toContain('なし')
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('元にした共有の番号は 4')
    expect(screen.getByRole('button', { name: '承認する' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '断る' })).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
    // キーボードの順: 見出し → 断る → 承認する（ふつうのボタンだけ。ほかに焦点の止まる物は無い）。
    const focusable = [...document.querySelectorAll('button, a[href], input, [tabindex]:not([tabindex="-1"])')]
    expect(focusable.map((el) => el.textContent)).toEqual(['断る', '承認する'])
  })

  test('a change to an existing share shows before → after', async () => {
    await open(
      pending({
        change: {
          kind: 'update',
          shareId: 's1',
          subject: { type: 'org', name: null, email: null, outsider: false },
          before: { role: 'viewer', version: 'latest', expiresAt: '2026-12-01T00:00:00.000Z' },
          after: { role: 'editor', expiresAt: null },
        },
      }),
    )
    expect(value('subject')).toBe('組織の全員')
    expect(value('role')).toBe('閲覧 → 編集')
    expect(value('expires')).toMatch(/→ なし$/)
    expect(value('version')).toBe('最新の版（保存済み）')
  })

  test('approve sends back the hash it showed; a public link URL is shown once, with a named copy button', async () => {
    const link = pending({
      change: {
        kind: 'add',
        subject: { type: 'link', name: null, email: null, outsider: true },
        after: { role: 'viewer', version: 'current', expiresAt: null },
      },
    })
    await open(link)
    expect(value('subject')).toContain('ログインせずに読めます')
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...link, state: 'approved' }, url: 'https://app.example.com/s/tok', metaRev: 5 },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('承認しました')
    expect(document.querySelector('[data-slot="link"]')?.textContent).toContain('https://app.example.com/s/tok')
    expect(screen.getByRole('note').textContent).toContain('今しか表示されません')
    expect(screen.getByRole('button', { name: 'リンクをコピー' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '承認する' })).toBeNull()
    expect(unnamedButtons()).toEqual([])
  })

  test('if it became invalid meanwhile, the answer says so (and that nothing changed)', async () => {
    await open(pending())
    replies['POST /api/approvals/ap1/approve'] = {
      status: 409,
      body: { error: 'approval_invalid', approval: pending({ state: 'invalid', invalidReason: 'meta_rev_changed' }) },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('この頼みは無効になりました')
    const outcome = document.querySelector('[data-slot="outcome"]')?.textContent ?? ''
    expect(outcome).toContain('共有か題が変わりました')
    expect(outcome).toContain('何も変えていません')
  })

  test('expired and invalid are told apart, and neither can be approved', async () => {
    await open(pending({ state: 'expired' }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('期限が切れています')
    expect(screen.queryByRole('button', { name: '承認する' })).toBeNull()
    cleanup()
    await open(pending({ state: 'invalid', invalidReason: 'agent_access_changed' }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('この頼みは無効になりました')
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('許可が取り消された')
    expect(screen.queryByRole('button', { name: '承認する' })).toBeNull()
  })

  test('decline', async () => {
    await open(pending())
    replies['POST /api/approvals/ap1/reject'] = { status: 200, body: { approval: pending({ state: 'rejected' }) } }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '断る' })))
    expect(calls.at(-1)?.path).toBe('/api/approvals/ap1/reject')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('断りました')
  })

  test('maintenance keeps the request on screen with a message; not found and signed out are clear', async () => {
    await open(pending())
    replies['POST /api/approvals/ap1/approve'] = { status: 503, body: { error: 'maintenance' } }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(screen.getByRole('alert').textContent).toContain('保守')
    expect(screen.getByRole('button', { name: '承認する' })).toBeTruthy()
    cleanup()
    await open(null, 404)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('開けませんでした')
    expect(document.body.textContent).toContain('対象のオーナーだけ')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    await open(null, 401)
    expect(document.body.textContent).toContain('ログインしてから')
  })

  test('names and titles from agents are shown as text, never as HTML', async () => {
    await open(
      pending({
        artifact: { id: 'doc1', title: '<img src=x onerror=alert(1)>', kind: 'board' },
        requester: { via: 'api_key', agentName: '<b>bot</b>', onBehalfOf: null },
      }),
    )
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('b')).toBeNull()
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(document.querySelector('[data-slot="requester"]')?.textContent).toContain('<b>bot</b>（利用者 経由）')
  })

  // 直しの一覧の 40: 似せた表示名と見分けるため、メール（あれば）と短い ID も出す。
  test('the person is shown with the email when there is one, and with a short id', async () => {
    await open(pending())
    expect(value('subject')).toContain('みな')
    expect(document.querySelector('[data-slot="subject-id"]')?.textContent).toBe('ID u1234567')
    cleanup()
    await open(
      pending({
        change: {
          kind: 'add',
          subject: { type: 'user', name: 'みな', email: 'mina@example.com', shortId: 'u7654321', outsider: false },
          after: { role: 'viewer', version: 'latest', expiresAt: null },
        },
      }),
    )
    expect(value('subject')).toContain('みな · mina@example.com')
    expect(value('subject')).toContain('ID u7654321')
    cleanup()
    await open(
      pending({
        change: {
          kind: 'add',
          subject: { type: 'org', name: null, email: null, shortId: null, outsider: false },
          after: { role: 'viewer', version: 'latest', expiresAt: null },
        },
      }),
    )
    expect(document.querySelector('[data-slot="subject-id"]')).toBeNull()
  })

  // 直しの一覧の 38: 承認済みでも実行されなかったものは、そう言い、もう1度頼むよう書く。
  test('an approval that was not carried out says so, and asks for the request again', async () => {
    await open(pending({ state: 'approved', notCarriedOut: true }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('実行されませんでした')
    const outcome = document.querySelector('[data-slot="outcome"]')
    expect(outcome?.getAttribute('data-state')).toBe('not-carried-out')
    expect(outcome?.textContent).toContain('もう1度頼んでください')
    expect(outcome?.textContent).toContain('何も変わっていません')
    expect(screen.queryByRole('button', { name: '承認する' })).toBeNull()
    cleanup()
    await open(pending({ state: 'approved' }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('承認しました')
  })
})

// ---------------------------------------------------------------------------------------------
// T2a-13: 文書の書き込みと、版の復元
// ---------------------------------------------------------------------------------------------

const docEdit = (fields: Partial<ApprovalView> = {}): ApprovalView =>
  pending({
    change: {
      kind: 'doc.edit',
      baseVersion: 12,
      blocks: [
        { id: 'b1', tab: 't', before: '元の段落', after: '新しい段落 [ここ](https://example.com/a)' },
        { id: 'b2', tab: 't', before: null, after: '<img src=x onerror="alert(1)"><script>alert(2)</script>' },
        { id: 'b3', tab: 't', before: '消える段落', after: null },
        { id: 'b4', tab: 't', before: '動く', after: '動く', moved: true },
        { id: 'b5', tab: 't', before: 'abc', after: `ab\u202Ecba\u200Bz` },
        {
          id: 'b6',
          tab: 't',
          before: null,
          after: `https://ex\u3164ample.com/a\u2800b\u034Fc 葛\u{E0100}城`,
          placedAfter: '元の段落',
        },
      ],
    },
    ...fields,
  })

describe('the approval screen: a document change (T2a-13)', () => {
  test('shows the touched blocks before and after, as plain text; scripts and HTML stay text; invisible characters are shown', async () => {
    await open(docEdit())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中の文書を書き換えようとしています',
    )
    expect(document.body.textContent).toContain('リンクを知っている人にも')
    const blocks = [...document.querySelectorAll('[data-slot="content-block"]')]
    expect(blocks).toHaveLength(6)
    const side = (i: number, slot: string) => blocks[i]?.querySelector(`[data-slot="${slot}"] p`)?.textContent ?? null
    expect(side(0, 'before')).toBe('元の段落')
    expect(side(0, 'after')).toBe('新しい段落 [ここ](https://example.com/a)')
    // HTML は描かない（文字のまま）。リンクも作らない。
    expect(side(1, 'before')).toBe(null)
    expect(side(1, 'after')).toBe('<img src=x onerror="alert(1)"><script>alert(2)</script>')
    expect(
      document.querySelector('[data-slot="content-change"] img, [data-slot="content-change"] script') === null,
    ).toBe(true)
    expect(document.querySelector('[data-slot="content-change"] a') === null).toBe(true)
    expect(blocks[1]?.textContent).toContain('新しく入ります')
    expect(side(2, 'after')).toBe(null)
    expect(blocks[2]?.textContent).toContain('消えます')
    expect(blocks[3]?.textContent).toContain('位置だけが変わります')
    // 向きを変える印と幅の無い字は、見える形に。
    expect(side(4, 'after')).toBe('ab⟦U+202E⟧cba⟦U+200B⟧z')
    expect(document.querySelector('[data-slot="invisible"]')?.textContent).toContain('⟦U+…⟧')
    // 空白に見える字（ハングルの詰め物、点字の空白、CGJ）も見える形に。異体字を選ぶ印は、そのまま。入る位置も出す。
    expect(side(5, 'after')).toBe('https://ex⟦U+3164⟧ample.com/a⟦U+2800⟧b⟦U+034F⟧c 葛\u{E0100}城')
    expect(blocks[5]?.querySelector('[data-slot="placed-after"]')?.textContent).toBe('入る位置: 「元の段落」の後')
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('変わるブロックか')
    expect(unnamedButtons()).toEqual([])
  })

  test('approve sends the hash; after approval it says the document was changed and still shows what changed', async () => {
    const view = docEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...view, state: 'approved' }, result: { version: 13 } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('承認しました')
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toBe('文書を変えました。')
    expect(document.querySelectorAll('[data-slot="content-block"]')).toHaveLength(6)
  })

  test('someone is typing in a touched block: the request stays waiting and the screen says to try again shortly', async () => {
    const view = docEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = { status: 409, body: { error: 'block_busy', approval: view } }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(screen.getByRole('alert').textContent).toContain('今打っています')
    expect(screen.getByRole('button', { name: '承認する' })).toBeTruthy()
  })

  test('the title goes through the same visible form', async () => {
    await open(docEdit({ artifact: { id: 'doc1', title: `請求\u202Etxt.exe`, kind: 'doc' } }))
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('請求⟦U+202E⟧txt.exe')
  })

  test('a block changed after the request: invalid, with the reason', async () => {
    await open(docEdit({ state: 'invalid', invalidReason: 'content_changed' }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('この頼みは無効になりました')
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('書き換えられました')
  })

  test('approved but not confirmed: asks to check the document', async () => {
    await open(docEdit({ state: 'approved', notCarriedOut: true }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('文書を開いて確かめ')
  })

  test('a restore shows the version, the blocks, and says when only the first part is shown', async () => {
    await open(
      pending({
        change: {
          kind: 'version.restore',
          restoredFrom: 3,
          blocks: [{ id: 'b1', tab: 't', before: '今', after: '昔' }],
          truncated: true,
          omitted: 7,
        },
      }),
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中の文書を前の版に戻そうとしています',
    )
    expect(document.querySelector('[data-slot="restore-from"]')?.textContent).toBe(
      '戻すと、今の中身は版として残り、公開される中身は版 3 になります。',
    )
    expect(document.querySelector('[data-slot="restore-before"]')?.textContent).toContain('頼まれた時点の中身')
    expect(document.querySelector('[data-slot="truncated"]')?.textContent).toContain('ほかに 7 ブロック')
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('共有か題が変わると')
  })
})

const boardEdit = (fields: Partial<ApprovalView> = {}): ApprovalView =>
  pending({
    artifact: { id: 'b1', title: 'ふりかえり', kind: 'board' },
    change: {
      kind: 'board.edit',
      create: false,
      baseVersion: 12,
      changes: [
        { id: 'n1', change: 'add', type: 'rectangle', kind: 'note' },
        { id: 'n1t', change: 'add', type: 'text', kind: 'note-text', text: '<img src=x onerror="alert(1)">新しい付箋' },
        { id: 's1', change: 'edit', type: 'frame', kind: 'section', text: '課題（直した）' },
        { id: 'x1', change: 'delete', type: 'ellipse', text: 'ab‮cba' },
        { id: 'z1', change: 'delete', type: 'weird<b>', kind: 'made-up' },
        { id: 'm1', change: 'move', type: 'rectangle', kind: 'note' },
        { id: 'm2', change: 'move', type: 'text', kind: 'note-text', text: '押されるだけ' },
      ],
      summary: { added: 2, edited: 1, moved: 2, deleted: 2 },
    },
    ...fields,
  })

describe('the approval screen: a board change (T3a-4)', () => {
  test('lists the kind and text of each element added, changed or deleted, as plain text; moves are counted; every button has a name', async () => {
    await open(boardEdit())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中のボードを書き換えようとしています',
    )
    expect(document.body.textContent).toContain('このボードは公開リンクで共有されています')
    const rows = [...document.querySelectorAll('[data-slot="board-change"]')]
    expect(rows.map((r) => r.getAttribute('data-change'))).toEqual(['add', 'add', 'edit', 'delete', 'delete'])
    const label = (i: number) => rows[i]?.querySelector('span')?.textContent
    expect(label(0)).toBe('足す · 付箋')
    expect(label(1)).toBe('足す · 付箋の文')
    expect(label(2)).toBe('直す · セクション')
    expect(label(3)).toBe('消す · 楕円')
    // 知らない種類の名前は、決まった言葉に（部屋から来た名前をそのまま出さない）。
    expect(label(4)).toBe('消す · 要素')
    const text = (i: number) => rows[i]?.querySelector('[data-slot="text"]')?.textContent ?? null
    expect(text(0)).toBe(null)
    expect(text(1)).toBe('<img src=x onerror="alert(1)">新しい付箋')
    expect(document.querySelector('[data-slot="board-edit"] img, [data-slot="board-edit"] b') === null).toBe(true)
    expect(text(3)).toBe('ab⟦U+202E⟧cba')
    expect(document.querySelector('[data-slot="invisible"]')).toBeTruthy()
    // 位置だけ変わる要素は数だけ。置き場は承認の範囲の外、と書く。
    expect(document.body.textContent).not.toContain('押されるだけ')
    expect(document.querySelector('[data-slot="board-moved"]')?.textContent).toContain('位置だけが変わる要素が 2 個')
    expect(document.querySelector('[data-slot="board-summary"]')?.textContent).toBe(
      '足す 2・直す 1・消す 2・位置だけ変わる 2',
    )
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('足す先のセクション')
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('ホワイトボード')
    expect(unnamedButtons()).toEqual([])
  })

  test('approve sends the hash; after approval it says the board was changed', async () => {
    const view = boardEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...view, state: 'approved' }, result: { version: 13 } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toBe('ボードを変えました。')
    expect(document.querySelectorAll('[data-slot="board-change"]')).toHaveLength(5)
  })

  test('the target section changed after the request: invalid, with a board reason; not confirmed asks to check the board', async () => {
    await open(boardEdit({ state: 'invalid', invalidReason: 'content_changed' }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('足す先のセクション')
    cleanup()
    await open(boardEdit({ state: 'approved', notCarriedOut: true }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('ボードを開いて確かめ')
  })

  test('a board created from scratch says so; nothing but moves says nothing is added', async () => {
    const base = boardEdit().change as Extract<ApprovalView['change'], { kind: 'board.edit' }>
    await open(boardEdit({ change: { ...base, create: true } }))
    expect(document.querySelector('[data-slot="board-create"]')?.textContent).toContain('空のボード')
    cleanup()
    await open(
      boardEdit({
        change: { ...base, changes: [], summary: { added: 0, edited: 0, moved: 0, deleted: 0 } },
      }),
    )
    expect(document.body.textContent).toContain('足す・直す・消す要素はありません')
    expect(document.querySelector('[data-slot="board-moved"]')?.textContent).toContain('承認した時のボードで決め直す')
  })
})

const slidesEdit = (fields: Partial<ApprovalView> = {}): ApprovalView =>
  pending({
    artifact: { id: 'deck1', title: '週の報告', kind: 'slides' },
    change: {
      kind: 'slides.edit',
      create: false,
      baseVersion: 12,
      changes: [
        {
          slide: 'lAAAAAAAAAA',
          change: 'edit',
          number: 2,
          layout: 'two_column',
          layoutBefore: 'content',
          moved: true,
          slots: [
            { name: 'title', before: 'Goals', after: '<img src=x onerror="alert(1)">Goals 2027' },
            { name: 'body2', before: null, after: 'ab‮cba' },
            { name: 'image', before: null, after: '![x](attachment:a1)', hidden: true },
          ],
        },
        {
          slide: 'lBBBBBBBBBB',
          change: 'add',
          number: 3,
          layout: 'section',
          slots: [{ name: 'title', before: null, after: 'Q&A' }],
        },
        {
          slide: 'lCCCCCCCCCC',
          change: 'delete',
          number: 4,
          layout: 'free',
          slots: [{ name: 'notes', before: 'x', after: null }],
        },
      ],
      summary: { added: 1, edited: 1, moved: 0, deleted: 1 },
    },
    ...fields,
  })

describe('the approval screen: a slides change (TL-3)', () => {
  test('shows, per slide, which slots change from what to what, as plain text; layout and order changes; unknown names are not shown', async () => {
    await open(slidesEdit())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中のスライドを書き換えようとしています',
    )
    expect(document.body.textContent).toContain('このスライドは公開リンクで共有されています')
    const rows = [...document.querySelectorAll('[data-slot="slides-change"]')]
    expect(rows.map((r) => r.getAttribute('data-change'))).toEqual(['edit', 'add', 'delete'])
    expect(rows[0]?.querySelector('span')?.textContent).toBe('直す · 2 枚目 · 2段')
    expect(rows[0]?.querySelector('[data-slot="layout-change"]')?.textContent).toBe('型: 題と本文 → 2段')
    expect(rows[0]?.querySelector('[data-slot="moved"]')).toBeTruthy()
    const title = rows[0]?.querySelector('[data-name="title"]')
    expect(title?.querySelector('[data-slot="before"] p')?.textContent).toBe('Goals')
    expect(title?.querySelector('[data-slot="after"] p')?.textContent).toBe('<img src=x onerror="alert(1)">Goals 2027')
    expect(document.querySelector('[data-slot="slides-edit"] img')).toBeNull()
    const right = rows[0]?.querySelector('[data-name="body2"]')
    expect(right?.querySelector('[data-slot="before"] p')?.textContent).toBe('（空）')
    expect(right?.querySelector('[data-slot="after"] p')?.textContent).toBe('ab⟦U+202E⟧cba')
    expect(document.querySelector('[data-slot="invisible"]')).toBeTruthy()
    // 隠れた欄の変化も出し、隠れた欄だと添える。
    expect(rows[0]?.querySelector('[data-name="image"] [data-slot="hidden-slot"]')?.textContent).toContain('隠れた欄')
    expect(rows[0]?.querySelector('[data-name="title"] [data-slot="hidden-slot"]')).toBeNull()
    // 足すは「後」だけ、消すは「前」だけ。
    expect(rows[1]?.querySelector('[data-slot="before"]')).toBeNull()
    expect(rows[2]?.querySelector('[data-slot="after"]')).toBeNull()
    // 知らない型・欄の名前は、そのまま出さない。
    expect(rows[2]?.textContent).not.toContain('free')
    expect(rows[2]?.textContent).not.toContain('notes')
    expect(document.querySelector('[data-slot="slides-summary"]')?.textContent).toBe(
      '足す 1・直す 1・並べ替える 0・消す 1',
    )
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('足す・動かす先のスライド')
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('スライド')
    expect(unnamedButtons()).toEqual([])
  })

  test('approve sends the hash; afterwards it says the deck was changed; invalid says the slide changed', async () => {
    const view = slidesEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...view, state: 'approved' }, result: { version: 13 } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toBe('スライドを変えました。')
    cleanup()
    await open(slidesEdit({ state: 'invalid', invalidReason: 'content_changed' }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('名指ししたスライドや欄')
    cleanup()
    await open(slidesEdit({ state: 'approved', notCarriedOut: true }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('スライドを開いて確かめ')
  })

  test('TG-3: an HTML slide shows what changes in its source as code text; the theme and shared CSS changes are shown for the whole deck', async () => {
    const hunk = (removed: string, added: string) => ({
      line: 1,
      lineAfter: 1,
      context_before: '<h1>',
      removed,
      added,
      context_after: '</h1>',
    })
    await open(
      pending({
        artifact: { id: 'deck1', title: '週の報告', kind: 'slides' },
        change: {
          kind: 'slides.edit',
          create: false,
          baseVersion: 3,
          changes: [
            {
              slide: 'lAAAAAAAAAA',
              change: 'edit',
              number: 1,
              layout: 'html',
              slots: [],
              html: [hunk('Old', '<script>alert(1)</script>New')],
            },
          ],
          summary: { added: 0, edited: 1, moved: 0, deleted: 0 },
          deck: {
            theme: [{ key: 'colors', before: null, after: '{"bg":"#000000"}' }],
            css: [hunk('', 'h1 { color: red; }')],
          },
        },
      }),
    )
    const row = document.querySelector('[data-slot="slides-change"]')
    expect(row?.textContent).toContain('HTML')
    const html = row?.querySelector('[data-slot="html"]')
    expect(html?.querySelector('[data-slot="removed"] pre')?.textContent).toBe('Old')
    expect(html?.querySelector('[data-slot="added"] pre')?.textContent).toBe('<script>alert(1)</script>New')
    expect(document.querySelector('[data-slot="slides-edit"] script')).toBeNull()
    const deck = document.querySelector('[data-slot="slides-deck"]')
    const colors = deck?.querySelector('[data-name="colors"]')
    expect(colors?.querySelector('[data-slot="before"] p')?.textContent).toBe('（既定）')
    expect(colors?.querySelector('[data-slot="after"] p')?.textContent).toBe('{"bg":"#000000"}')
    expect(deck?.querySelector('[data-slot="css"] [data-slot="added"] pre')?.textContent).toBe('h1 { color: red; }')
    expect(unnamedButtons()).toEqual([])
  })
})

describe('the approval screen: slides after the switch to HTML only (TJ-12)', () => {
  afterEach(() => {
    slidesWeb.rules = SLIDES_RULES_TARGET
  })

  test('a request that writes slide layouts says it cannot be carried out (rules 5 only)', async () => {
    await open(slidesEdit())
    expect(document.querySelector('[data-slot="layout-removed"]')).toBeNull()
    cleanup()
    slidesWeb.rules = SLIDES_RULES.html_only
    await open(slidesEdit())
    expect(document.querySelector('[data-slot="layout-removed"]')?.textContent).toContain('承認しても実行できません')
    cleanup()
    // HTML のスライドとノートだけの頼みには出さない。
    const view = slidesEdit()
    if (view.change?.kind !== 'slides.edit') throw new Error('slides')
    view.change.changes = [
      {
        slide: 'lDDDDDDDDDD',
        change: 'edit',
        number: 1,
        layout: 'html',
        slots: [{ name: 'notes', before: 'a', after: 'b' }],
      },
    ]
    await open(view)
    expect(document.querySelector('[data-slot="layout-removed"]')).toBeNull()
  })

  test('only adding layout slides, changing a layout and writing non-note slots count as writing layouts', () => {
    const row = (r: Partial<SlideChangeRow>): SlideChangeRow => ({
      slide: 'lDDDDDDDDDD',
      change: 'edit',
      number: 1,
      layout: 'title',
      slots: [],
      ...r,
    })
    // 型のスライドのノートだけ・章だけを直す行は、サーバーも断らない。
    expect(writesLayout(row({ slots: [{ name: 'notes', before: 'a', after: 'b' }] }))).toBe(false)
    expect(writesLayout(row({ chapter: { before: null, after: '第1章' } }))).toBe(false)
    expect(writesLayout(row({ slots: [{ name: 'title', before: 'a', after: 'b' }] }))).toBe(true)
    expect(writesLayout(row({ layout: 'content', layoutBefore: 'title' }))).toBe(true)
    expect(writesLayout(row({ change: 'add' }))).toBe(true)
    expect(writesLayout(row({ change: 'add', layout: 'html' }))).toBe(false)
    expect(writesLayout(row({ change: 'move' }))).toBe(false)
    expect(writesLayout(row({ change: 'delete' }))).toBe(false)
  })

  test('approving a layout request after the switch tells why it could not be carried out', async () => {
    await open(slidesEdit())
    replies['POST /api/approvals/ap1/approve'] = {
      status: 409,
      body: {
        error: 'approval_invalid',
        cause: 'layout_removed',
        approval: slidesEdit({ state: 'invalid', invalidReason: 'refused' }),
      },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    const outcome = document.querySelector('[data-slot="outcome"]')?.textContent ?? ''
    expect(outcome).toContain('スライドの型はなくなったので、この頼みは実行できませんでした。')
    expect(outcome).toContain('何も変えていません')
  })
})

const sheetEdit = (fields: Partial<ApprovalView> = {}): ApprovalView =>
  pending({
    artifact: { id: 'sheet1', title: '売上', kind: 'sheet' },
    change: {
      kind: 'sheet.edit',
      create: false,
      baseVersion: 7,
      changes: [
        {
          sheet: 'Sales',
          what: 'value',
          cell: 'B2',
          before: '120',
          after: '=HYPERLINK("javascript:alert(1)","<b>x</b>")',
        },
        { sheet: 'Sales', what: 'value', cell: 'B3', before: null, after: 'ab‮cba' },
        { sheet: 'Sales', what: 'format', cell: 'B2:B9', before: null, after: '"¥"#,##0' },
        { sheet: 'Sales', what: 'delete_rows', cell: '4:5', cells: 3 },
        { sheet: 'Sales', what: 'rename_sheet', before: 'Sales', after: 'Fruit' },
        { sheet: 'Notes<i>', what: 'add_sheet', after: 'Notes<i>' },
        { sheet: 'Sales', what: 'drop_everything' as never, cell: '<script>' },
      ],
      summary: {
        cells: 2,
        formats: 8,
        rows_inserted: 0,
        rows_deleted: 2,
        columns_inserted: 0,
        columns_deleted: 0,
        sheets_added: 1,
        sheets_renamed: 1,
        sheets_deleted: 0,
        marks_cleared: 0,
      },
    },
    ...fields,
  })

describe('the approval screen: a sheet change (TS-3)', () => {
  test('shows which cells change from what to what, as plain text; rows, formats and sheets; unknown names and places are not shown', async () => {
    await open(sheetEdit())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中のシートを書き換えようとしています',
    )
    expect(document.body.textContent).toContain('このシートは公開リンクで共有されています')
    const rows = [...document.querySelectorAll('[data-slot="sheet-change"]')]
    expect(rows.map((r) => r.getAttribute('data-what'))).toEqual([
      'value',
      'value',
      'format',
      'delete_rows',
      'rename_sheet',
      'add_sheet',
      'drop_everything',
    ])
    expect(rows[0]?.querySelector('span')?.textContent).toBe('セルの中身 · Sales · B2')
    expect(rows[0]?.querySelector('[data-slot="before"] p')?.textContent).toBe('120')
    expect(rows[0]?.querySelector('[data-slot="after"] p')?.textContent).toBe(
      '=HYPERLINK("javascript:alert(1)","<b>x</b>")',
    )
    expect(document.querySelector('[data-slot="sheet-edit"] a')).toBeNull()
    expect(document.querySelector('[data-slot="sheet-edit"] b')).toBeNull()
    expect(document.querySelector('[data-slot="sheet-edit"] i')).toBeNull()
    expect(rows[1]?.querySelector('[data-slot="before"] p')?.textContent).toBe('（空）')
    expect(rows[1]?.querySelector('[data-slot="after"] p')?.textContent).toBe('ab⟦U+202E⟧cba')
    expect(document.querySelector('[data-slot="invisible"]')).toBeTruthy()
    expect(rows[2]?.querySelector('[data-slot="before"] p')?.textContent).toBe('標準')
    expect(rows[3]?.querySelector('[data-slot="lost"]')?.textContent).toBe('中身のあるセル 3 個も一緒に消えます。')
    expect(rows[4]?.querySelector('[data-slot="after"] p')?.textContent).toBe('Fruit')
    expect(rows[5]?.querySelector('[data-slot="sheet-name"]')?.textContent).toBe('Notes<i>')
    // 知らない変化の名前と、形の違う位置は、そのまま出さない。
    expect(rows[6]?.textContent).not.toContain('drop_everything')
    expect(rows[6]?.textContent).not.toContain('<script>')
    expect(rows[6]?.querySelector('span')?.textContent).toBe('? · Sales')
    expect(document.querySelector('[data-slot="sheet-summary"]')?.textContent).toBe(
      'セル 2・形 8・行 +0/−2・列 +0/−0・シート +1/名前 1/−0',
    )
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('使うシートの行・列の並び')
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('シート')
    expect(unnamedButtons()).toEqual([])
  })

  test('approve sends the hash; afterwards it says the sheet was changed; invalid says what changed', async () => {
    const view = sheetEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...view, state: 'approved' }, result: { version: 8 } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toBe('シートを変えました。')
    cleanup()
    await open(sheetEdit({ state: 'invalid', invalidReason: 'content_changed' }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('書き換えるセル')
    cleanup()
    setLocale('en')
    await open(sheetEdit({ state: 'approved', notCarriedOut: true }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('Open the sheet to check')
  })
})

const pageEdit = (fields: Partial<ApprovalView> = {}, change: Record<string, unknown> = {}) =>
  pending({
    artifact: { id: 'pg1', title: 'ダッシュボード', kind: 'page' },
    change: {
      kind: 'page.edit',
      create: false,
      baseVersion: 7,
      boundToVersion: true,
      format: { before: 'html', after: 'react' },
      hunks: [
        {
          line: 41,
          lineAfter: 41,
          context_before: '<p>keep</p>\n<p>H',
          removed: 'ello',
          added: 'i<img src=x onerror="alert(1)"><script>alert(2)</script>',
          context_after: '</p>\n',
          clipped_before: true,
        },
        { line: 90, lineAfter: 90, context_before: '', removed: '', added: 'ab\u202ecba', context_after: '' },
      ],
      summary: { replaced: 2, rewritten: 0, format_set: 1 },
      ...change,
    } as never,
    ...fields,
  })

describe('the approval screen: a page change (TP-3)', () => {
  test('shows only the changed places with the text around them, as plain text, never run; the format change; the binding', async () => {
    await open(pageEdit())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、公開中のページを書き換えようとしています',
    )
    expect(document.body.textContent).toContain('このページは公開リンクで共有されています')
    expect(document.querySelector('[data-slot="page-format"]')?.textContent).toBe('形: HTML → React')
    const hunks = [...document.querySelectorAll('[data-slot="page-hunk"]')]
    expect(hunks).toHaveLength(2)
    expect(hunks[0]?.querySelector('span')?.textContent).toBe('41 行目から')
    expect(hunks[0]?.querySelector('[data-slot="removed"] pre')?.textContent).toBe('ello')
    expect(hunks[0]?.querySelector('[data-slot="added"] pre')?.textContent).toBe(
      'i<img src=x onerror="alert(1)"><script>alert(2)</script>',
    )
    expect(hunks[0]?.querySelector('[data-slot="context"] pre')?.textContent).toContain('（長いので省きました）')
    // HTML として読まない・動かさない。
    expect(document.querySelector('[data-slot="page-edit"] img')).toBeNull()
    expect(document.querySelector('[data-slot="page-edit"] script')).toBeNull()
    expect(document.querySelector('[data-slot="page-edit"] iframe')).toBeNull()
    // 足すだけの所は「（なし）」。見えない字は見える形に。
    expect(hunks[1]?.querySelector('[data-slot="removed"] pre')?.textContent).toBe('（なし）')
    expect(hunks[1]?.querySelector('[data-slot="added"] pre')?.textContent).toBe('ab⟦U+202E⟧cba')
    expect(document.querySelector('[data-slot="invisible"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="page-summary"]')?.textContent).toBe('置き換え 2・全部の書き換え 0・形 1')
    expect(document.querySelector('[data-slot="page-code"]')?.textContent).toContain('ここでは動かしません')
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('1字でも変わる')
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('ページ')
    expect(unnamedButtons()).toEqual([])
  })

  test('whitespace-only changes and spaces at line ends are shown with marks (review 1-3)', async () => {
    await open(
      pageEdit(
        {},
        {
          hunks: [
            { line: 3, lineAfter: 3, context_before: '<p>a', removed: '  ', added: '', context_after: '\n' },
            { line: 9, lineAfter: 9, context_before: '', removed: 'x', added: 'y \t\nz', context_after: '' },
            { line: 12, lineAfter: 12, context_before: '', removed: '\u00a0', added: '\u3000', context_after: '' },
            {
              line: 20,
              lineAfter: 20,
              context_before: '',
              removed: 'a'.repeat(30),
              added: 'b'.repeat(30),
              context_after: '',
              coarse: true,
            },
          ],
        },
      ),
    )
    const hunks = [...document.querySelectorAll('[data-slot="page-hunk"]')]
    expect(hunks[0]?.querySelector('[data-slot="removed"] pre')?.textContent).toBe('··')
    expect(hunks[1]?.querySelector('[data-slot="added"] pre')?.textContent).toBe('y·→\nz')
    expect(document.querySelector('[data-slot="spaces"]')).toBeTruthy()
    // NBSP・全角の空白だけの違いも、見える形に（レビュー2往復めの3）。
    expect(hunks[2]?.querySelector('[data-slot="removed"] pre')?.textContent).toBe('⟦U+00A0⟧')
    expect(hunks[2]?.querySelector('[data-slot="added"] pre')?.textContent).toBe('⟦U+3000⟧')
    // 絞れていない所には、そう書く（レビュー2往復めの2）。
    expect(hunks[3]?.querySelector('[data-slot="coarse"]')?.textContent).toContain('絞れていません')
    expect(hunks[0]?.querySelector('[data-slot="coarse"]')).toBeNull()
  })

  test('replace only: the binding says the text must still be in exactly one place; unknown format names are not shown', async () => {
    await open(pageEdit({}, { boundToVersion: false, format: { before: 'html', after: 'markdown' } }))
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('ちょうど1か所')
    expect(document.querySelector('[data-slot="page-format"]')?.textContent).toBe('形: HTML → ?')
  })

  test('approve sends the hash; afterwards it says the page was changed; invalid says the page changed', async () => {
    const view = pageEdit()
    await open(view)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...view, state: 'approved' }, result: { version: 8 } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toBe('ページを変えました。')
    cleanup()
    await open(pageEdit({ state: 'invalid', invalidReason: 'content_changed' }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('置き換える前の文字が無くなった')
    cleanup()
    await open(pageEdit({ state: 'approved', notCarriedOut: true }))
    expect(document.querySelector('[data-slot="outcome"]')?.textContent).toContain('ページを開いて確かめ')
  })
})

describe('the approval screen: tab changes (T2b-9)', () => {
  test('足す・名前を変える・動かす・消すタブの行を、名前の文字として出す', async () => {
    await open(
      docEdit({
        change: {
          kind: 'doc.edit',
          baseVersion: 3,
          blocks: [
            { id: null, tab: 't1', before: '', after: '本文', tabTitle: true },
            { id: null, tab: 't2', before: null, after: '<b>付録</b>', tabTitle: true },
            { id: null, tab: 't3', before: '表紙', after: '表紙', tabTitle: true, moved: true },
            { id: null, tab: 't4', before: '古い', after: null, tabTitle: true },
          ],
        },
      }),
    )
    const blocks = [...document.querySelectorAll('[data-slot="content-block"]')]
    const side = (i: number, slot: string) => blocks[i]?.querySelector(`[data-slot="${slot}"] p`)?.textContent ?? null
    expect(blocks[0]?.textContent).toContain('タブの名前を変えます')
    expect(side(0, 'after')).toBe('本文')
    expect(blocks[1]?.textContent).toContain('タブを足します')
    expect(side(1, 'after')).toBe('<b>付録</b>')
    expect(document.querySelector('[data-slot="content-change"] b') === null).toBe(true)
    expect(blocks[2]?.textContent).toContain('タブの位置だけが変わります')
    expect(side(2, 'before')).toBe(null)
    expect(blocks[3]?.textContent).toContain('タブを消します')
    expect(side(3, 'before')).toBe('古い')
  })
})

describe('moving an item into a shared project (T6)', () => {
  const move = (fields: Partial<ApprovalView> = {}) =>
    pending({
      change: {
        kind: 'artifact.move',
        folder: { id: 'f2', name: '設計' },
        project: { id: 'p1', name: '新製品', memberCount: 5, hasGuests: true },
      },
      ...fields,
    })

  test('shows the item, the project and folder, how many members, and that people outside the organization see it', async () => {
    await open(move())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'エージェントが、項目を共有のプロジェクトへ移そうとしています',
    )
    expect(document.querySelector('[data-slot="target"]')?.textContent).toContain('来期の計画')
    const destination = document.querySelector('[data-slot="destination"] dd')?.textContent ?? ''
    expect(destination).toContain('新製品 / 設計')
    expect(destination).toContain('メンバー 5 人')
    expect(destination).toContain('組織の外の人にも見えます')
    expect(document.querySelector('[data-slot="binding"]')?.textContent).toContain('4')
    expect(unnamedButtons()).toEqual([])
  })

  test('a destination the owner can no longer see shows no names; approving says the item moved', async () => {
    const hidden = move({ change: { kind: 'artifact.move', folder: null, project: null } })
    await open(hidden)
    expect(value('destination')).toBe('行き先は、今のあなたには見えません。')
    cleanup()
    const shown = move()
    await open(shown)
    replies['POST /api/approvals/ap1/approve'] = {
      status: 200,
      body: { approval: { ...shown, state: 'approved' }, artifact: { id: 'doc1' } },
    }
    await press(() => fireEvent.click(screen.getByRole('button', { name: '承認する' })))
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/approvals/ap1/approve', body: { changeHash: HASH } })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('承認しました')
    expect(document.body.textContent).toContain('項目を移しました。')
  })
})
