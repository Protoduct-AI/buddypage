// 何人かが同時に、でたらめに、足す・動かす・型を替える・複製する・消す（TL-1 の判定: 同時の並べ替えで、スライドが増えも
// 消えもしない）。更新は、人ごとに、好きな順・好きな時に届ける（順が入れ替わる、遅れる）。最後に全部を届けて比べる。
import { describe, expect, test } from 'bun:test'
import type * as Y from 'yjs'
import { checkDeck } from '../src/check'
import { LAYOUT_NAMES } from '../src/layouts'
import { MAX_SLIDES } from '../src/limits'
import {
  addSlide,
  createDeck,
  deletedSlideIds,
  deleteSlide,
  duplicateSlide,
  moveSlide,
  clearOrphanSlots,
  orphanKeys,
  orphanSlots,
  readSlides,
  readSlotNodes,
  setLayout,
  SlidesError,
} from '../src/yjs'
import { slidesKv as slidesKvOf } from '../src/yjs'
import { Net } from './helpers/net'
import { rng } from './helpers/nodes'

interface Tally {
  created: Set<string>
  deleted: Set<string>
}

function step(doc: Y.Doc, r: () => number, tally: Tally, moveBias: number): void {
  const list = readSlides(doc)
  const pick = () => list[Math.floor(r() * list.length)]!.id
  const x = r()
  try {
    if (list.length === 0 || (x < 0.08 && list.length < MAX_SLIDES)) {
      const after = list.length && r() < 0.8 ? pick() : r() < 0.5 ? null : undefined
      tally.created.add(addSlide(doc, { layout: LAYOUT_NAMES[Math.floor(r() * 6)]! }, { after, random: r }))
    } else if (x < 0.08 + moveBias) {
      const s = pick()
      const after = r() < 0.15 ? null : pick()
      if (after !== s) moveSlide(doc, s, after, { random: r })
    } else if (x < 0.9) {
      setLayout(doc, pick(), LAYOUT_NAMES[Math.floor(r() * 6)]!)
    } else if (x < 0.95 && list.length < MAX_SLIDES) {
      tally.created.add(duplicateSlide(doc, pick(), { random: r }))
    } else {
      const s = pick()
      deleteSlide(doc, s)
      tally.deleted.add(s)
    }
  } catch (err) {
    // 上限に届いたときだけ（そのほかの断りは、ここでは起きないはず）
    if (!(err instanceof SlidesError && err.code === 'too_many_slides')) throw err
  }
}

function scenario(seed: number, people: number, ops: number, moveBias: number) {
  const r = rng(seed)
  const net = new Net(people)
  const tally: Tally = { created: new Set(), deleted: new Set() }
  const first = createDeck(
    net.peers[0]!.doc,
    Array.from({ length: 8 }, () => ({ layout: 'content' as const })),
    { random: r },
  )
  for (const id of first) tally.created.add(id)
  net.flush()
  for (let i = 0; i < ops; i++) {
    const who = Math.floor(r() * people)
    step(net.peers[who]!.doc, r, tally, moveBias)
    // ときどき、ほかの人の更新を、いくつか（順をまぜて）受け取る
    if (r() < 0.3) net.deliver(Math.floor(r() * people), 1 + Math.floor(r() * 6), r)
  }
  net.flush()
  return { net, tally }
}

describe('何人かが同時に、でたらめに', () => {
  const seeds = Number(process.env.CONCURRENCY_SEEDS ?? 30)
  test(`${seeds} 通り（2〜5人、各 400 操作、並べ替えが多め）: 全員が同じ並びになり、スライドは増えも消えもしない`, () => {
    for (let seed = 1; seed <= seeds; seed++) {
      const people = 2 + (seed % 4)
      const { net, tally } = scenario(seed, people, 400, 0.6)
      const views = net.peers.map((p) => readSlides(p.doc).map((s) => `${s.id}:${s.layout}`))
      for (const v of views) expect([seed, v]).toEqual([seed, views[0]!])
      const live = readSlides(net.peers[0]!.doc).map((s) => s.id)
      // 1枚は1回だけ出る（並べ替えで増えない）
      expect([seed, new Set(live).size]).toEqual([seed, live.length])
      // 生きているのは、作ったもの − 消したもの、ちょうど（並べ替えで消えない、消したものは戻らない）
      const want = [...tally.created].filter((id) => !tally.deleted.has(id)).sort()
      expect([seed, [...live].sort()]).toEqual([seed, want])
      expect([seed, deletedSlideIds(net.peers[0]!.doc).sort()]).toEqual([seed, [...tally.deleted].sort()])
      // 番号は 1..n で、印の順
      const list = readSlides(net.peers[0]!.doc)
      expect([seed, list.map((s) => s.number)]).toEqual([seed, list.map((_, i) => i + 1)])
      expect([seed, checkDeck(net.peers[0]!.doc)]).toEqual([seed, []])
      // 部屋の掃除（ここでは1人めが部屋の代わり）の後、消したスライドの欄は全員で空になり、生きたスライドは変わらない
      const room = net.peers[0]!.doc
      clearOrphanSlots(room, 'room')
      room.transact(() => slidesKvOf(room).deleteMany(orphanKeys(room)), 'room')
      net.flush()
      for (const p of net.peers) {
        expect([seed, orphanSlots(p.doc)]).toEqual([seed, []])
        expect([seed, orphanKeys(p.doc)]).toEqual([seed, []])
        for (const id of tally.deleted) expect([seed, readSlotNodes(p.doc, id, 'body').length]).toEqual([seed, 0])
        expect([seed, readSlides(p.doc).map((s) => `${s.id}:${s.layout}`)]).toEqual([seed, views[0]!])
      }
    }
  }, 60_000) // 正しさだけを見る（速さは見ない）。重い機械では Bun の既定の 5 秒を越えるため、上限を明示する
})
