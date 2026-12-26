// T2a-3 のテストの道具: 本物の部屋（room.ts。偽の実行環境 room/testing.ts の上）に、エディターの形の文書を作り、
// 画面と同じエディターを使う「人」（packages/editor/test/helpers/human.ts）をつなぎ、エージェントの書き込み
// （`POST /internal/edit`）を送る。通信の行き違いをまねる道具（Link）つき。
//   hold / release      部屋 → 人 の向きを止める・流す
//   capture / flush     人 → 部屋 の向きをためる・まとめて送る（2回ずつ、逆順、全部を2回）
//   disconnect / connect  切る・同じ文書でつなぎ直す（本物の y-protocols の sync step 1・2）
// テストだけが読み込む（本体からは読まない）。

import { DOC_RULES, DOC_EDITOR_RULES } from '@app/shared'
import { docModel, listTabs, tabBody } from '@app/editor'
import { asc, eq } from 'drizzle-orm'
import type * as Y from 'yjs'
import { type Human, createHuman } from '../../../editor/test/helpers/human'
import { events } from '../db/schema'
import { seedCast } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type FakeClient, type RoomHarness, type loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb } from './harness'

type RoomClass = Awaited<ReturnType<typeof loadRoomClass>>

export const EDITOR = DOC_RULES.editor

export interface EditResult {
  status: number
  // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中で読む
  body: any
}

export interface RoomBlock {
  id: string | null
  type: string
  text: string
}

/** 人 → 部屋・部屋 → 人 の通信の行き違いをまねる。 */
export class Link {
  client!: FakeClient
  held = false
  #heldQueue: (string | Uint8Array)[] = []
  captured = false
  #captureQueue: Uint8Array[] = []
  online = true

  constructor(
    private scene: DocScene,
    readonly userId: string,
    readonly doc: Y.Doc,
  ) {}

  attach(client: FakeClient): void {
    this.client = client
    client.ws.onSend = (data) => {
      if (this.held) this.#heldQueue.push(data)
      else client.receive(data)
    }
    if (this.captured) this.#interceptOutbox()
  }

  hold(): void {
    this.held = true
  }

  async release(): Promise<void> {
    this.held = false
    const queue = this.#heldQueue.splice(0)
    for (const data of queue) if (this.client.open) this.client.receive(data)
    await this.scene.settle()
  }

  #interceptOutbox(): void {
    const outbox = this.client.outbox as Uint8Array[]
    Object.defineProperty(outbox, 'push', {
      configurable: true,
      value: (...items: Uint8Array[]) => {
        this.#captureQueue.push(...items)
        return outbox.length
      },
    })
  }

  capture(): void {
    this.captured = true
    this.#interceptOutbox()
  }

  /** ためた分を送る。times: 1通ずつ何回、reverse: 逆順、repeatAll: 全部をまとめて何回。 */
  async flush(o: { times?: number; reverse?: boolean; repeatAll?: number } = {}): Promise<void> {
    this.captured = false
    const outbox = this.client.outbox as Uint8Array[]
    // 差し替えた push を外して、配列のふつうの push に戻す。
    delete (outbox as unknown as Record<string, unknown>).push
    let list = this.#captureQueue.splice(0)
    if (o.reverse) list = list.reverse()
    const out: Uint8Array[] = []
    for (let r = 0; r < (o.repeatAll ?? 1); r++) {
      for (const m of list) for (let t = 0; t < (o.times ?? 1); t++) out.push(m)
    }
    if (this.client.open) outbox.push(...out)
    await this.scene.settle()
  }

  async disconnect(): Promise<void> {
    if (!this.online) return
    this.online = false
    this.#heldQueue = []
    await this.scene.harness.drop(this.client)
  }

  async connect(): Promise<void> {
    if (this.online) return
    // ためていた分は、つなぎ直しの同期で送り直される（画面の手元の文書が持っている）。
    this.#captureQueue = []
    this.captured = false
    const client = await this.scene.harness.connect(this.userId, { rules: DOC_EDITOR_RULES, doc: this.doc })
    this.online = true
    this.attach(client)
    await this.scene.settle()
  }
}

export interface Person {
  human: Human
  link: Link
  userId: string
}

export class DocScene {
  people: Person[] = []

  constructor(
    readonly harness: RoomHarness,
    readonly ids: { owner: string; editor: string; viewer: string; commenter: string; doc: string },
    readonly db: ReturnType<typeof makeDb>,
  ) {}

  async settle(): Promise<void> {
    await this.harness.settle()
    // 画面のエディターの後始末（マイクロタスクとタイマー）を待つ。
    await new Promise((r) => setTimeout(r, 0))
    await this.harness.settle()
  }

  /** エージェントの書き込み（本体が呼ぶのと同じ形）。 */
  async edit(body: unknown, userId = this.ids.editor): Promise<EditResult> {
    const res = await this.harness.state.event(
      () =>
        this.harness.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: this.ids.doc,
              [ROOM_HEADER.user]: userId,
              [ROOM_HEADER.kind]: 'doc',
            },
            body: JSON.stringify(body),
          }),
        ),
      { reply: true },
    )
    const out = { status: res.status, body: await res.json() }
    await this.settle()
    return out
  }

  get doc(): Y.Doc {
    return this.harness.room.document
  }

  tabId(): string {
    return listTabs(this.doc)[0]?.id ?? ''
  }

  blocks(): RoomBlock[] {
    return docModel.blocks(tabBody(this.doc, this.tabId())).map((b) => ({
      id: docModel.blockId(b),
      type: b.nodeName,
      text: docModel
        .texts(b)
        .map((t) =>
          (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join(''),
        )
        .join('|'),
    }))
  }

  /** 部屋の文書の文字（ブロックの順に | でつなぐ。ブロックの中の段落も | で区切る）。 */
  text(): string {
    return this.blocks()
      .map((b) => b.text)
      .join('|')
  }

  async rev(): Promise<number> {
    return (await this.harness.room.look()).store.rev
  }

  /** 部屋の文書の中身を、Markdown で入れ替える（最初の空の段落を差し替える）。 */
  async fill(markdown: string): Promise<EditResult> {
    const first = this.blocks()[0]?.id
    if (!first) throw new Error('the new document has no first block')
    const res = await this.edit({ base_version: await this.rev(), ops: [{ op: 'replace_block', id: first, markdown }] })
    if (res.status !== 200) throw new Error(`fill failed: ${res.status} ${JSON.stringify(res.body)}`)
    return res
  }

  /** 人を1人つなぐ（画面と同じエディター）。 */
  async join(userId = this.ids.editor, name = '人', tab = this.tabId()): Promise<Person> {
    const client = await this.harness.connect(userId, { rules: DOC_EDITOR_RULES })
    const link = new Link(this, userId, client.doc)
    link.attach(client)
    const human = createHuman(client.doc, client.awareness, tab, name)
    const person = { human, link, userId }
    this.people.push(person)
    await this.settle()
    return person
  }

  /** 部屋の出来事（D1 の events）。 */
  async events(): Promise<{ type: string; payload: { block: string | null; text?: string; rev: number | null } }[]> {
    const rows = await this.db.select().from(events).where(eq(events.artifactId, this.ids.doc)).orderBy(asc(events.seq))
    return rows.map((r) => ({
      type: r.type,
      payload: r.payload as { block: string | null; text?: string; rev: number | null },
    }))
  }

  /** 部屋に断られた人の更新（あってはならない）。 */
  rejections(): string[] {
    const out: string[] = []
    for (const c of this.harness.clients) {
      for (const n of c.rejections()) out.push(`${c.userId}: ${JSON.stringify(n)}`)
      if (c.closeCode !== null && c.closeCode !== 1006 && c.closeCode !== 1005 && !c.gone)
        out.push(`${c.userId}: closed ${c.closeCode}`)
    }
    return out
  }

  destroy(): void {
    for (const p of this.people) p.human.destroy()
    for (const c of this.harness.clients) {
      c.awareness.destroy()
    }
  }
}

/** 部屋を開き、エディターの形の新しい文書を用意する（中身は `fill` で入れる）。 */
export async function openDocScene(
  Room: RoomClass,
  o: { tuning?: Partial<RoomTuning>; now?: number } = {},
): Promise<DocScene> {
  const db = makeDb()
  const cast = await seedCast(db, { now: o.now ?? Date.now() })
  const harness = makeRoomHarness(Room, {
    artifactId: cast.doc,
    db,
    tuning: { docRulesTarget: EDITOR, ...o.tuning },
  })
  const scene = new DocScene(harness, cast, db)
  // 部屋を開く（新しい文書は、部屋がエディターの形 ＝ 空の段落1つで始める）。
  const opener = await harness.connect(cast.owner, { rules: DOC_EDITOR_RULES })
  await harness.close(opener)
  return scene
}
