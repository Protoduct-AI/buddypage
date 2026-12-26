// T3a-2・T3a-2b（配列の形）: 固定の版の公開リンクが、その版のボードを無害な形で返す（SPEC v06 2.5、3章 T3a-2 の行）。
// 経路は本物（routes/public.ts）。土台は routes/shares.fixture.test.ts（部屋は偽の実行環境、D1 は bun:sqlite、R2 は偽物）。
import { describe, expect, test } from 'bun:test'
import { boardKv } from '@app/board'
import { BOARD_RULES_TARGET } from '@app/shared'
import { eq } from 'drizzle-orm'
import { seedArtifact } from '../db/seed'
import { versions } from '../db/schema'
import { shareFixture } from '../routes/shares.fixture.test'
import { el } from '../test/board'

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

describe('a public link to a board version', () => {
  test('a link pinned to version A keeps showing A’s board after edits; only listed fields; no deleted elements', async () => {
    const t = await shareFixture()
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board', title: 'Plan' })
    const room = t.roomFor(board)
    const a = await room.connect(t.cast.owner, { kind: 'board' })
    const m = boardKv(a.doc)
    m.set('n1', el('n1', { index: 'a1', link: 'https://example.com/a' }))
    m.set('n2', { ...el('n2', { index: 'a2' }), extra: 'not public' })
    m.set('n3', el('n3', { index: 'a3' }))
    await room.settle()
    m.set('n3', { ...el('n3', { index: 'a3' }), isDeleted: true, version: 2 })
    await room.settle()
    const versionA = await t.saveVersion(board)
    const [row] = await t.db.select().from(versions).where(eq(versions.artifactId, board))
    expect(row?.contentFormat).toBe(`yjs-update-v1;rules=${BOARD_RULES_TARGET}`)
    const { token } = await t.link(board, { version: versionA })

    // 版 A の後: 動かす、足す、もう1つ版にする。
    m.set('n1', { ...el('n1', { index: 'a1' }), x: 4321, version: 9 })
    m.set('n4', el('n4', { index: 'a4' }))
    await room.settle()
    await t.saveVersion(board)

    const res = await t.visit(`/s/${token}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Loose
    expect(body.kind).toBe('board')
    expect(body.title).toBe('Plan')
    expect(body.content.type).toBe('board')
    const els = body.content.elements as Loose[]
    expect(els.map((e) => e.id)).toEqual(['n1', 'n2'])
    expect(els[0].x).not.toBe(4321)
    expect(els[0].link).toBe('https://example.com/a')
    const text = JSON.stringify(body)
    for (const hidden of ['not public', 'versionNonce', 'isDeleted', 'customData', board, t.cast.owner, 'sha256/']) {
      expect(text).not.toContain(hidden)
    }
  })
})
