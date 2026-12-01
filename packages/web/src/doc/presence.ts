// 開いている人とカーソル（部屋の awareness）を読む。文書とボードで共通。
//
// 決まり（SPEC 6.2「カーソル」、6.1「表示名」）:
// - 相手の状態は、ほかの利用者が送ったもの（信じない）。形を確かめ、合わないものは捨てる。
// - だれかは、部屋が入れた `user.id` で決める。**名前は、部屋が入れた `user.name` だけを使う**（部屋が、権限の
//   確かめで読んだ表示名を入れ、画面が自分で書いた `user` は捨てる。packages/api/src/room/protocol.ts の
//   guardAwareness。SPEC v03 の T1-9 (う)）。`user` の外に書かれた名前は使わない。名前が無い人は「利用者」。
// - メールアドレスを名前の代わりに出さない（`@` を含む名前は、名前なしとして扱う。部屋の cursorName と同じ）。
import type { Awareness } from 'y-protocols/awareness'

/** 自分が送るカーソルの中身。名前は入れない（部屋が `user.id` と `user.name` を入れる）。 */
export interface LocalCursor {
  /** 文書: Y.RelativePosition の JSON（anchor と head）。エディター（y-tiptap）が `cursor` に書く。 */
  cursor?: { anchor: unknown; head: unknown } | null
  /** ボード: ボードの左上からの位置（CSS の px）。 */
  pointer?: { x: number; y: number } | null
}

/** 相手1人ぶん（1つの接続の状態）。 */
export interface Peer {
  clientId: number
  userId: string
  /** 部屋が入れた表示名（整えた後）。無ければ null（画面は「利用者」）。 */
  name: string | null
  /** 部屋が `user.kind` に 'agent' を入れた接続はエージェント（T2a-3・T2a-4 が入れる）。ほかは人。 */
  kind: 'person' | 'agent'
  cursor: { anchor: unknown; head: unknown } | null
  pointer: { x: number; y: number } | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 利用者の ID の形（部屋が入れる。長すぎるもの・空のものは捨てる）。 */
const isUserId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128

/** ボードの位置の上限（大きすぎる値で画面を壊させない）。 */
const POINTER_MAX = 1_000_000

function readPointer(value: unknown): Peer['pointer'] {
  if (!isRecord(value)) return null
  const { x, y } = value
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  if (Math.abs(x) > POINTER_MAX || Math.abs(y) > POINTER_MAX) return null
  return { x, y }
}

function readCursor(value: unknown): Peer['cursor'] {
  if (!isRecord(value) || !isRecord(value.anchor) || !isRecord(value.head)) return null
  return { anchor: value.anchor, head: value.head }
}

/** 相手の状態を1つ読む。形が合わなければ null。 */
export function readPeer(clientId: number, state: unknown): Peer | null {
  if (!isRecord(state) || !isRecord(state.user) || !isUserId(state.user.id)) return null
  const name = typeof state.user.name === 'string' ? safeName(state.user.name) : null
  const kind = state.user.kind === 'agent' ? 'agent' : 'person'
  return {
    clientId,
    userId: state.user.id,
    name,
    kind,
    cursor: readCursor(state.cursor),
    pointer: readPointer(state.pointer),
  }
}

/** 自分の接続を除いた、相手の一覧（接続ごと）。 */
export function readPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = []
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID) continue
    const peer = readPeer(clientId, state)
    if (peer) peers.push(peer)
  }
  return peers
}

/** 名前の長さの上限（文字。部屋の CURSOR_NAME_MAX と同じ）。 */
const NAME_MAX = 80

/** 名前として出してよいか（空・メールの形は出さない。長すぎれば切る）。 */
export function safeName(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  if (!trimmed || trimmed.includes('@')) return null
  const chars = Array.from(trimmed)
  return chars.length > NAME_MAX ? chars.slice(0, NAME_MAX).join('') : trimmed
}

/** 開いている人（上の帯の丸いアイコン）。同じ人の接続は1人にまとめ、自分は出さない。 */
export function peopleOf(peers: Peer[], meId: string | null) {
  const seen = new Set<string>()
  const people: { id: string; name: string | null; kind: 'person' | 'agent' }[] = []
  for (const peer of peers) {
    if (peer.userId === meId || seen.has(peer.userId)) continue
    seen.add(peer.userId)
    people.push({ id: peer.userId, name: peer.name, kind: peer.kind })
  }
  return people
}
