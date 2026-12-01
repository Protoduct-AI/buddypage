// T2a-3: 「行き違い」の19の場面 × 続き方（試作B の test/inflight.test.ts を、本物の部屋と画面のエディターに移した）。
// 完了の条件 (4): 文字を救う仕組みを切った設定でも、同じテストが通る（消えるのは、入れ直しになる場面だけ。
// SPEC v04 8.2）。
import { describe, expect, mock, test } from 'bun:test'
import { loadRoomClass } from '../../room/testing'
import { CASES, LOST_WITHOUT_RESCUE, type Mode, TYPED, type Variant, runInflight } from '../../test/inflight-cases'

const Room = await loadRoomClass(mock.module)

const MODES: Mode[] = ['block', 'unit']
const VARIANTS: [Variant, string][] = [
  ['basic', '行き違いだけ'],
  ['reconnect', 'そのあと、何人もがつなぎ直す'],
  ['duplicate', '人の更新が、2回ずつ届く'],
]

describe('文字を救う仕組みあり: 行き違いで、人の文字が、打った所に、1回だけ残る', () => {
  for (const mode of MODES) {
    for (const [variant, label] of VARIANTS) {
      describe(`${mode === 'block' ? 'ブロックを指す' : '項目・セルを指す'}／${label}`, () => {
        for (const c of CASES) {
          test(`${c.group}: ${c.label}`, async () => {
            const r = await runInflight(Room, c, mode, {}, variant)
            if (r.skipped) return
            expect(r.status).toBe(200)
            expect({
              outcome: r.outcome,
              room: r.roomText,
              human: r.humanText,
              expected: r.expectedText,
            }).toMatchObject({
              outcome: 'kept',
            })
            expect(r.rejected).toEqual([])
          })
        }
      })
    }
  }
})

describe('文字を救う仕組みなし（切ったとき）: 入れ直しになる操作でだけ消える。消えた文字は1回だけ記録される', () => {
  for (const mode of MODES) {
    for (const [variant, label] of VARIANTS) {
      describe(`${mode === 'block' ? 'ブロックを指す' : '項目・セルを指す'}／${label}`, () => {
        for (const c of CASES) {
          const lost = LOST_WITHOUT_RESCUE[mode].includes(c.key)
          test(`${c.group}: ${c.label} → ${lost ? '消える' : '残る'}`, async () => {
            const r = await runInflight(Room, c, mode, { rescueTtlMs: 0 }, variant)
            if (r.skipped) return
            expect(r.status).toBe(200)
            expect({
              outcome: r.outcome,
              room: r.roomText,
              human: r.humanText,
              expected: r.expectedText,
            }).toMatchObject({
              outcome: lost ? 'lost' : 'kept',
            })
            const noted = r.events
              .filter((e) => e.type === 'text.lost')
              .map((e) => e.payload.text)
              .join('')
            expect(noted).toBe(lost ? TYPED : '')
            expect(r.events.some((e) => e.type === 'text.rescued')).toBe(false)
            expect(r.rejected).toEqual([])
          })
        }
      })
    }
  }
})
