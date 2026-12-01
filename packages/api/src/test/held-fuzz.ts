// TF-1 の乱数の試験の道具（テストだけが読む）。切れていた画面の、文字の欄への書き込みを、でたらめな塊と順で部屋に送り、
// 受けて見えた文字が、人が消していないのに消えないかを、毎回の後に確かめる（文書の部屋とスライドの部屋で使う）。

import { expect } from 'bun:test'
import * as Y from 'yjs'
import type { FakeClient, RoomHarness } from '../room/testing'

/** 種を決めた乱数（mulberry32）。 */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/** 文書で、その利用者の生きた文字の番号。 */
export function liveStringClocks(doc: Y.Doc, client: number): Set<number> {
  const out = new Set<number>()
  for (const s of doc.store.clients.get(client) ?? []) {
    if (s instanceof Y.Item && !s.deleted && s.content instanceof Y.ContentString)
      for (let c = 0; c < s.length; c++) out.add(s.id.clock + c)
  }
  return out
}

/** その利用者の、まとまった（2文字以上の）生きた文字の項目があるか。 */
const hasMergedString = (doc: Y.Doc, client: number) =>
  (doc.store.clients.get(client) ?? []).some(
    (s) => s instanceof Y.Item && !s.deleted && s.content instanceof Y.ContentString && s.length > 1,
  )

/** 文字の欄の、危ないリンクの書式があるか。 */
const hasUnsafeLink = (text: Y.XmlText) =>
  text
    .toDelta()
    .some((d: { attributes?: { link?: { href?: unknown } } }) =>
      String(d.attributes?.link?.href ?? '').startsWith('javascript:'),
    )

export interface TextFuzzInput {
  harness: RoomHarness
  /** 送る人の接続。 */
  sender: FakeClient
  /** 見ている人の接続（受けた文字が、その画面でも消えないか）。 */
  watcher: FakeClient
  /** 文字の欄（部屋・画面・切れていた画面で同じ場所）。 */
  text: (doc: Y.Doc) => Y.XmlText
  rand: () => number
  /** 書き込みの数。 */
  ops: number
}

/**
 * 1回分。切れていた画面で、文字を足す（ときどき危ないリンク、ときどき安全なリンク）。1〜3回分の書き込みを1つの更新に
 * まとめ、でたらめな順で送る。毎回、(1) 一度でも部屋で生きて見えた文字が、部屋と見ている人の画面に残る、(2) 危ないリンクが
 * 部屋にも見ている人にも無い、を確かめる。まとまった項目ができたかを返す。
 */
export async function textFuzzRound(o: TextFuzzInput): Promise<{ merged: boolean; sent: number }> {
  const { harness, sender, watcher, text, rand } = o
  const offline = new Y.Doc()
  Y.applyUpdate(offline, Y.encodeStateAsUpdate(harness.room.document))
  const updates: Uint8Array[] = []
  offline.on('update', (u: Uint8Array) => updates.push(u))
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  for (let i = 0; i < o.ops; i++) {
    const t = text(offline)
    const at = rand() < 0.6 ? t.length : Math.floor(rand() * (t.length + 1))
    const len = 1 + Math.floor(rand() * 4)
    const s = Array.from({ length: len }, () => letters[Math.floor(rand() * 26)]).join('')
    const r = rand()
    if (r < 0.25) t.insert(at, s, { link: { href: 'javascript:alert(1)' } })
    else if (r < 0.35) t.insert(at, s, { link: { href: 'https://example.com/' } })
    else t.insert(at, s)
  }
  const chunks: Uint8Array[] = []
  for (let i = 0; i < updates.length; ) {
    const len = Math.min(updates.length - i, 1 + Math.floor(rand() * 3))
    chunks.push(Y.mergeUpdates(updates.slice(i, i + len)))
    i += len
  }
  for (let i = chunks.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[chunks[i], chunks[j]] = [chunks[j]!, chunks[i]!]
  }
  const client = offline.clientID
  const seen = new Set<number>()
  let merged = false
  for (const c of chunks) {
    sender.sendUpdate(c)
    await harness.settle()
    const room = harness.room.document
    const live = liveStringClocks(room, client)
    const watched = liveStringClocks(watcher.doc, client)
    for (const k of seen) {
      expect({ clock: k, room: live.has(k), watcher: watched.has(k) }).toEqual({ clock: k, room: true, watcher: true })
    }
    for (const k of live) seen.add(k)
    expect(hasUnsafeLink(text(room))).toBe(false)
    expect(hasUnsafeLink(text(watcher.doc))).toBe(false)
    if (hasMergedString(room, client)) merged = true
  }
  offline.destroy()
  return { merged, sent: chunks.length }
}
