// 「どのセルを選んでいるか」（TS-4）。自分の選んでいるセルを、行・列・シートの ID で awareness の `sheetCell` に書く
// （行を入れても、同じセルを指す）。相手の値は、ほかの利用者が送ったもの（信じない）: ID の形のものだけを読む。
// 名前は、部屋が入れた `user.name` だけ（doc/presence.ts の readPeer）。
import { isColId, isRowId, isSheetId } from '@app/sheet'
import type { Awareness } from 'y-protocols/awareness'
import { type Peer, readPeer } from '@/doc/presence'

export const SHEET_CELL_FIELD = 'sheetCell'

export interface CellRef {
  s: string
  r: string
  c: string
}

const same = (a: CellRef | null, b: CellRef | null) =>
  a === b || (!!a && !!b && a.s === b.s && a.r === b.r && a.c === b.c)

/** 自分の選んでいるセルを知らせる（null は、どこも選んでいない）。同じ値なら書かない。 */
export function announceCell(awareness: Awareness, cell: CellRef | null): void {
  const current = ((awareness.getLocalState() as Record<string, unknown> | null)?.[SHEET_CELL_FIELD] ??
    null) as CellRef | null
  if (same(current, cell)) return
  awareness.setLocalStateField(SHEET_CELL_FIELD, cell ? { s: cell.s, r: cell.r, c: cell.c } : null)
}

export interface PeerCell {
  peer: Peer
  cell: CellRef
}

/** 相手ごとの選んでいるセル（自分の接続と、同じ人のほかの接続は除く。1人に1つ）。 */
export function peerCells(awareness: Awareness, meId: string | null): PeerCell[] {
  const out: PeerCell[] = []
  const seen = new Set<string>()
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID) continue
    const peer = readPeer(clientId, state)
    if (!peer || (meId !== null && peer.userId === meId) || seen.has(peer.userId)) continue
    const raw = (state as Record<string, unknown>)[SHEET_CELL_FIELD]
    if (raw === null || typeof raw !== 'object') continue
    const { s, r, c } = raw as Record<string, unknown>
    if (!isSheetId(s) || !isRowId(r) || !isColId(c)) continue
    seen.add(peer.userId)
    out.push({ peer, cell: { s, r, c } })
  }
  return out
}
