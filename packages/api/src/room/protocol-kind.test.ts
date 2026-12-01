// カーソルの `user.kind`（人かエージェントか）も、部屋が入れる値だけ（T2a-5 の後、仕様設計の確かめ）。
// 人の画面が自分を「エージェント」と名乗る、ほかの人を名乗る、を部屋が捨てることを見張る。
// エージェントの印（kind: 'agent'）は、部屋が自分で作るカーソル（room.ts の流す書き込み）でだけ付く。
import { describe, expect, test } from 'bun:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { guardAwareness } from './protocol'

function payloadOf(states: Array<{ clientID: number; clock: number; value: unknown }>): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, states.length)
  for (const s of states) {
    encoding.writeVarUint(e, s.clientID)
    encoding.writeVarUint(e, s.clock)
    encoding.writeVarString(e, JSON.stringify(s.value))
  }
  return encoding.toUint8Array(e)
}

function usersOf(payload: Uint8Array | null): unknown[] {
  if (!payload) return []
  const d = decoding.createDecoder(payload)
  const n = decoding.readVarUint(d)
  const out: unknown[] = []
  for (let i = 0; i < n; i++) {
    decoding.readVarUint(d)
    decoding.readVarUint(d)
    out.push((JSON.parse(decoding.readVarString(d)) as { user?: unknown }).user)
  }
  return out
}

describe('cursor user.kind is set by the room only', () => {
  test('a page that claims kind "agent" (and another person’s id and name) is dropped, not shown as itself (T3a-6 review 1)', () => {
    const payload = payloadOf([
      {
        clientID: 7,
        clock: 1,
        value: { user: { id: 'someone-else', name: 'AI アシスタント', kind: 'agent' }, cursor: null },
      },
    ])
    const kept = guardAwareness(payload, {
      mine: new Set(),
      others: new Set(),
      userId: 'u-me',
      userName: 'うめ',
      max: 3,
    })
    expect(kept).toBeNull()
  })

  test('a page that claims kind "agent" with its own id is dropped too; its own id with a name and colour passes and is stamped', () => {
    const guard = { mine: new Set<number>(), others: new Set<number>(), userId: 'u-me', userName: 'うめ', max: 3 }
    expect(
      guardAwareness(payloadOf([{ clientID: 7, clock: 1, value: { user: { id: 'u-me', kind: 'agent' } } }]), guard),
    ).toBeNull()
    const kept = guardAwareness(
      payloadOf([
        { clientID: 7, clock: 1, value: { user: { id: 'u-me', name: '社長', color: 'gold' }, cursor: null } },
      ]),
      guard,
    )
    expect(usersOf(kept)).toEqual([{ id: 'u-me', name: 'うめ' }])
  })

  test('the doc editor’s own state ({ name, color } with no id) still passes and is stamped by the room', () => {
    const kept = guardAwareness(payloadOf([{ clientID: 9, clock: 1, value: { user: { name: 'x', color: '#000' } } }]), {
      mine: new Set(),
      others: new Set(),
      userId: 'u-me',
      userName: null,
      max: 3,
    })
    expect(usersOf(kept)).toEqual([{ id: 'u-me' }])
  })

  test('an echo of a state the room stamped for someone else is dropped even when the room knows nothing of that number', () => {
    // 部屋のメモリーが空（立て直し・眠りの後）のまね: mine も others も空。
    const echo = payloadOf([
      { clientID: 41, clock: 3, value: { user: { id: 'u-other', name: 'はるか' }, pointer: { x: 1, y: 2 } } },
      {
        clientID: 42,
        clock: 9,
        value: { user: { id: 'u-me', name: 'Agent', kind: 'agent' }, pointer: { x: 3, y: 4 } },
      },
    ])
    expect(
      guardAwareness(echo, { mine: new Set(), others: new Set(), userId: 'u-me', userName: 'うめ', max: 3 }),
    ).toBeNull()
  })

  test('a page that claims kind "person" while being anything gets no kind either', () => {
    const payload = payloadOf([{ clientID: 8, clock: 1, value: { user: { kind: 'person' } } }])
    const kept = guardAwareness(payload, { mine: new Set(), others: new Set(), userId: 'u-me', userName: null, max: 3 })
    expect(usersOf(kept)).toEqual([{ id: 'u-me' }])
  })
})
