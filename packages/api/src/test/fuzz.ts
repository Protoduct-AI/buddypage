// でたらめな順番の試し（試作B の test/resync.test.ts と、T2a-0 の helpers/fuzz.ts を、本物の部屋と画面のエディターに
// 移した。T2a-3。SPEC v04 10.3 の完了の条件 (4)、v05 T2a-3 の行）。
//
// 入れ直し（種類の変更、動かす）、行き違いの打鍵、通信の止め・流し、同じ更新の重なり、順番の入れ替わり、つなぎ直しを、
// 種の決まった乱数で混ぜる。足した場面（試作B の3回目のレビュー）:
//   E1. 休眠と立て直しをはさむ（部屋のメモリーの中の物を捨てて、保存から作り直す）
//   E2. 属性の上書き（見出しの段、チェックリストの印）が、つなぎ直しをまたぐ
//   E3. 2つのエージェントが、続けて同じブロックを入れ直す
//   E4. エージェントが少しずつ流している途中に、別の入れ直しと、人の行き違いの打鍵が入る
// 最後に確かめる:
//   1. 全員の画面が、部屋と同じ文字になる
//   2. 人が打った目印は、どれも、多くて1回しか現れない（二重に入らない）
//   3. 元からあった文は、どれも、ちょうど1回ずつ残る（ブロックが消えない・増えない）
//   4. 文字を救うために部屋が作った更新は、文字を入れるだけ
//   5. 正しい利用者の更新が、1つも断られない
//   6. 見出しの段と、チェックリストの印が、全員の画面と部屋でそろう
// 消えた目印は数えて返す（呼ぶ側が、救う仕組みありでは 0 を求める）。消えた目印が出来事（text.lost）に無いものも返す。

import { docModel, tabBody } from '@app/editor'
import * as Y from 'yjs'
import { hasPending, pendingRefs } from '../room/pending'
import { type DocScene, type Person, openDocScene } from './doc-ops'

export function fuzzRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface FuzzStats {
  seeds: number
  typed: number
  kept: number
  /** 消えた目印（救う仕組みありでは 0 であること）。 */
  lost: string[]
  /** 消えた目印のうち、出来事（text.lost）に残っていないもの。 */
  unrecorded: string[]
  /** 確かめ 1〜3 の失敗。 */
  broken: string[]
  /** 部屋が断った、人の更新（あってはならない）。 */
  rejected: string[]
  /** 属性が、部屋と画面でずれた回。 */
  attrMismatch: string[]
  /** 文字を救う更新の数と、入れるだけでなかった数。 */
  rescued: number
  notInsertOnly: number
  hits: Record<string, number>
  /** 文字を救う表に書いた行の合計（部屋の SQLite）。 */
  rescueRowsWritten: number
  /** 部屋の当たらない待ちの、一番大きかった時の中身（v1 のバイト数。TC-10 の上限を決める測り）。 */
  maxPendingBytes: number
  /** 当たらない待ちが残っていた回（手番の後に見た数）。 */
  pendingSteps: number
}

const BASE = ['一つめの文', '二つめの文', '三つめの文', '四つめの文']
const SHAPES = (text: string) => [text, `> ${text}`, `## ${text}`, `- ${text}`]
const HEAD = '見出しの行'
const TODO = 'やること'

type RoomClass = Parameters<typeof openDocScene>[0]

/** 部屋の文書の、見出しの段とチェックリストの印（画面の marks() と同じ形）。 */
function roomMarks(s: DocScene): string {
  const out: string[] = []
  const walk = (el: Y.XmlElement) => {
    if (el.nodeName === 'heading') out.push(`h${el.getAttribute('level')}`)
    if (el.nodeName === 'taskItem') out.push(`c${el.getAttribute('checked') ? 1 : 0}`)
    for (const c of el.toArray()) if (c instanceof Y.XmlElement) walk(c)
  }
  for (const b of docModel.blocks(tabBody(s.doc, s.tabId()))) walk(b)
  return out.join(' ')
}

export async function runFuzz(
  Room: RoomClass,
  o: { rescue: boolean; extra: boolean; count: number; only?: number },
): Promise<FuzzStats> {
  const stats: FuzzStats = {
    seeds: 0,
    typed: 0,
    kept: 0,
    lost: [],
    unrecorded: [],
    broken: [],
    rejected: [],
    attrMismatch: [],
    rescued: 0,
    notInsertOnly: 0,
    hits: {},
    rescueRowsWritten: 0,
    maxPendingBytes: 0,
    pendingSteps: 0,
  }
  const hit = (k: string) => {
    stats.hits[k] = (stats.hits[k] ?? 0) + 1
  }
  const from = o.only ?? 1
  const to = o.only ?? o.count
  for (let seed = from; seed <= to; seed++) {
    stats.seeds++
    const rand = fuzzRandom(seed * 7919 + (o.extra ? 1000 : 0))
    const pick = <T>(list: T[]): T => list[Math.floor(rand() * list.length)] as T
    const s = await openDocScene(Room, { tuning: o.rescue ? {} : { rescueTtlMs: 0 } })
    const trail: string[] = []
    const where = () => `seed ${seed}: ${trail.join(', ')}`
    // 部屋が立て直されると、部屋の中の数は消える。立て直す前に足しておく。
    const harvest = async () => {
      const ops = (await s.harness.room.look()).docOps
      if (!ops) return
      stats.rescued += ops.rescueUpdates
      stats.notInsertOnly += ops.rescueNotInsertOnly
      stats.rescueRowsWritten += ops.rescueRowsWritten
    }
    try {
      const start = o.extra ? [`# ${HEAD}`, ...BASE, `- [ ] ${TODO}`] : BASE
      await s.fill(`${start.join('\n\n')}\n`)
      const ids = s
        .blocks()
        .filter((b) => BASE.some((t) => b.text === t))
        .map((b) => b.id as string)
      const users = [s.ids.editor, s.ids.owner, s.ids.editor]
      const people: Person[] = []
      for (let i = 0; i < 3; i++) people.push(await s.join(users[i] as string, `人${i}`))
      const tokens: string[] = []
      const streamed: string[] = []
      const newToken = () => {
        const k = 0xac00 + tokens.length * 3
        return String.fromCharCode(k, k + 1, k + 2)
      }
      const typeToken = (p: Person) => {
        // 目印は、ほかのどの目印とも、元の文とも、文字が重ならない3文字。
        const token = newToken()
        if (p.human.typeAfter(pick(BASE), token)) {
          tokens.push(token)
          trail.push(`type ${people.indexOf(p)} ${token}`)
        }
      }
      const retype = async (i: number) => {
        const now = s.blocks().find((b) => b.id === ids[i])
        if (!now) return
        const res = await s.edit({
          base_version: await s.rev(),
          ops: [{ op: 'replace_block', id: ids[i], markdown: pick(SHAPES(now.text.replace(/\|/g, ''))) }],
        })
        trail.push(`retype ${i} ${res.status}`)
      }
      const reconnect = async (p: Person) => {
        // つなぎ直す前に、ためてある更新は部屋に届いたことにする（届く前につなぎ直す場合は、救えない分かっている穴）。
        if (p.link.captured) await p.link.flush({})
        if (p.link.held) await p.link.release()
        await p.link.disconnect()
        await p.link.connect()
        trail.push(`reconnect ${people.indexOf(p)}`)
      }
      for (let step = 0; step < 14; step++) {
        const p = pick(people)
        const x = o.extra ? rand() : 1
        if (x < 0.08) {
          // E1. 休眠・立て直し（保存から作り直す）。
          await harvest()
          s.harness.wake()
          hit('E1 立て直し')
          trail.push('rebuild')
        } else if (x < 0.2) {
          // E2. 属性の上書きが、つなぎ直しをまたぐ。
          const change = () => {
            if (rand() < 0.5) return p.human.setChecked(TODO, rand() < 0.5)
            const head = s.blocks().find((b) => b.text === HEAD)
            if (head?.id) p.human.setHeading(head.id, 1 + Math.floor(rand() * 3))
            return true
          }
          const offline = rand() < 0.6
          if (offline) {
            if (p.link.captured) await p.link.flush({})
            if (p.link.held) await p.link.release()
            await p.link.disconnect()
          }
          try {
            change()
            await s.settle()
            if (offline) {
              await p.link.connect()
              // つないだ直後に、もう1度（切れていた間の変更を前提にした、属性の上書き）。
              change()
              hit('E2 属性の上書き（つなぎ直しをまたぐ）')
            } else hit('E2 属性の上書き（つながったまま）')
          } catch (err) {
            trail.push(`attr-error ${String(err).slice(0, 80)}`)
            if (!p.link.online) await p.link.connect()
          }
          trail.push(`attr ${people.indexOf(p)}`)
        } else if (x < 0.27) {
          // E3. 2つのエージェントが、続けて同じブロックを入れ直す。
          const i = Math.floor(rand() * ids.length)
          await retype(i)
          await retype(i)
          hit('E3 続けて2回の入れ直し')
        } else if (x < 0.36) {
          // E4. 少しずつ流している途中に、別の入れ直しと、人の打鍵。
          const text = `流した段落${seed}の${step}。少しずつ届く長めの文です。`
          const at = Math.floor(rand() * 6)
          let i = 0
          const room = s.harness.room as unknown as { pause: (ms: number) => Promise<void> }
          const original = room.pause
          room.pause = async () => {
            if (i++ !== at) return
            typeToken(pick(people))
            await s.settle()
            await retype(Math.floor(rand() * ids.length))
            await s.settle()
          }
          let status = 0
          try {
            const res = await s.edit({
              base_version: await s.rev(),
              stream: true,
              ops: [{ op: 'insert_after', after: pick(ids), markdown: text }],
            })
            status = res.status
          } finally {
            room.pause = original
          }
          if (status === 200) streamed.push(text)
          hit('E4 流す途中の入れ直しと打鍵')
          trail.push(`stream ${status}`)
        } else {
          const roll = rand()
          if (roll < 0.22) await retype(Math.floor(rand() * ids.length))
          else if (roll < 0.3) {
            const res = await s.edit({
              base_version: await s.rev(),
              ops: [{ op: 'move_block', id: pick(ids), after: rand() < 0.3 ? null : pick(ids) }],
            })
            trail.push(`move ${res.status}`)
          } else if (roll < 0.62) typeToken(p)
          else if (roll < 0.72) {
            if (p.link.held) await p.link.release()
            else p.link.hold()
            trail.push(`hold ${people.indexOf(p)} ${p.link.held}`)
          } else if (roll < 0.86) {
            if (p.link.captured) await p.link.flush(pick([{ times: 2 }, { reverse: true }, { repeatAll: 2 }, {}]))
            else p.link.capture()
            trail.push(`capture ${people.indexOf(p)} ${p.link.captured}`)
          } else await reconnect(p)
        }
        await s.settle()
        if (hasPending(pendingRefs(s.harness.room.document))) stats.pendingSteps++
      }
      // 片づけ: ためた分を流し、全員がつなぎ直す。
      for (const p of people) {
        if (p.link.captured) await p.link.flush({ times: 2 })
        if (p.link.held) await p.link.release()
      }
      for (let round = 0; round < 2; round++) {
        for (const p of people) {
          await p.link.disconnect()
          await p.link.connect()
          await s.settle()
        }
      }
      await s.settle()
      const roomText = s
        .blocks()
        .map((b) => b.text.replace(/\|/g, ''))
        .join('|')
      const flat = (t: string) => t.replace(/\|/g, '')
      // 1. 全員が、部屋と同じ。
      for (const p of people) {
        if (flat(p.human.allText()) !== flat(roomText)) {
          stats.broken.push(`${where()} → 人${people.indexOf(p)} ${p.human.allText()} ／ 部屋 ${roomText}`)
        }
      }
      // 2. 目印は、多くて1回。消えた目印は、出来事に残っていること。
      const events = await s.events()
      const noted = events
        .filter((e) => e.type === 'text.lost')
        .map((e) => e.payload.text ?? '')
        .join('')
      let rest = roomText
      for (const t of tokens) {
        const n = roomText.split(t).length - 1
        if (n > 1) stats.broken.push(`${where()} → ${t} が ${n} 回`)
        if (n === 1) stats.kept++
        else {
          stats.lost.push(`${where()} → ${t}`)
          const missing = [...t].filter((ch) => !noted.includes(ch)).join('')
          if (missing) stats.unrecorded.push(`${where()} → ${t}（記録に無い: ${missing}）`)
        }
        rest = rest.split(t).join('')
      }
      stats.typed += tokens.length
      // 3. 元の文は、ちょうど1回ずつ。
      const want = [...(o.extra ? [HEAD, ...BASE, TODO] : BASE), ...streamed].sort()
      const got = rest.split('|').sort()
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        stats.broken.push(`${where()} → 文 ${JSON.stringify(got)} ／ 求める ${JSON.stringify(want)}`)
      }
      // 4. 救う更新は入れるだけ（数は harvest で足す）。5. 断られた更新。6. 属性。
      for (const r of s.rejections()) stats.rejected.push(`${where()} → ${r}`)
      stats.maxPendingBytes = Math.max(stats.maxPendingBytes, s.harness.control.maxPendingBytes)
      if (o.extra) {
        const marks = roomMarks(s)
        for (const p of people) {
          if (p.human.marks() !== marks)
            stats.attrMismatch.push(`${where()} → 部屋 ${marks} ／ 人${people.indexOf(p)} ${p.human.marks()}`)
        }
      }
      await harvest()
      if (o.only) {
        console.log(`${where()}\n  部屋: ${roomText}`)
        for (const p of people) console.log(`  人${people.indexOf(p)}: ${p.human.allText()}`)
        console.log(`  出来事: ${JSON.stringify(events)}`)
      }
    } finally {
      s.destroy()
    }
  }
  return stats
}
