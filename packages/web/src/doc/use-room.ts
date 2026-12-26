// 文書・ボードの画面が、同時編集の部屋につなぐ所（T1-9）。文書とボードで共通。
//
// - 部屋への入口は、いつも `createRoomProvider`（lib/room-provider.ts。SPEC 6.2「画面の入口」）。テストだけが
//   `RoomFactoryContext` で偽物に差し替える。
// - 外枠（shell/topbar）には `useArtifactFrame()` で、部屋の様子（reportStatus）、開いている人（reportPeople）、
//   届いた題（applyTitle）を知らせる。外枠は部屋につながない。
// - 開いているもの（id）が変わったら、前の部屋を閉じて、次の部屋につなぐ。画面を閉じたら、部屋を閉じる。
import { type ArtifactRole, DOC_EDITOR_RULES, ROOM_RULES_VERSION, type RoomCapacityLevel } from '@app/shared'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import {
  createRoomProvider,
  type DiscardedText,
  type IncomingGate,
  type RoomConnectionState,
  type RoomProviderOptions,
} from '@/lib/room-provider'
import type { RebaseAdapter } from '@/lib/rebase'
import { signalComments } from '@/comments/store'
import { signalQuestions } from './questions/use-questions'
import { type ConnectionStatus, useArtifactFrame } from '@/shell/topbar'
import { type Peer, peopleOf, readPeers } from './presence'

/** 部屋の入口の形（本物は createRoomProvider）。 */
export interface RoomHandle {
  readonly doc: Y.Doc
  readonly awareness: Awareness
  readonly state: RoomConnectionState
  reconnect(): void
  destroy(): void
  /** 部屋の受け口（日本語入力の守り）。テストの偽の部屋には無いことがある。 */
  setGate?(gate: IncomingGate | null): void
  release?(): void
  readonly heldCount?: number
}
export type RoomFactory = (options: RoomProviderOptions) => RoomHandle

/** テストだけが差し替える。本体はいつも createRoomProvider。 */
export const RoomFactoryContext = createContext<RoomFactory>(createRoomProvider)

/** 止まった状態（画面に理由と、できることを出す）。 */
export type StoppedStatus = 'signed-out' | 'forbidden' | 'too-large' | 'reload-required'
const STOPPED: readonly string[] = ['signed-out', 'forbidden', 'too-large', 'reload-required']
export const isStopped = (status: RoomConnectionState['status']): status is StoppedStatus => STOPPED.includes(status)

export interface RoomView {
  /** 今の文書と awareness（つなぎ直しで手元の文書を捨てたときは、新しいものに替わる）。 */
  doc: Y.Doc | null
  /**
   * 画面を作り直す目安（手元を捨てて取り直したときだけ変わる。世代替え（TC-2）で当て直した文書では変わらない）。編集の部品の
   * `key` に使う（打っている途中の入力と、選んでいる所を、世代替えで捨てない）。
   */
  docKey: number
  awareness: Awareness | null
  state: RoomConnectionState
  /** 一度でもつながったか（それまでは「読み込み中」を出す）。 */
  loaded: boolean
  /** 打てるか: 部屋が書いてよいと言い、外枠の「編集中」が選ばれている。つなぎ直しの間は、前に打てたなら打てる。 */
  canType: boolean
  /** 編集の役割なのに、部屋が編集を止めている（壊れた記録が見つかった、など）。 */
  frozen: boolean
  peers: Peer[]
  reconnect(): void
  /** 部屋が言った、文書の形の版（つなぎ直しの間は前の値）。まだ分からなければ null。 */
  rulesVersion: number | null
  /** 部屋の受け口（日本語入力の守りが使う）。 */
  gate: { setGate(gate: IncomingGate | null): void; release(): void; readonly heldCount: number } | null
  /** 部屋に断られて手元の文書を捨てたときの、手元にしか無かった文字（完了の条件 (2)）。 */
  discarded: DiscardedText[]
  dismissDiscarded(index: number): void
  /**
   * 部屋の構造の数の段（T3a-6。SPEC v06 R14 の (5)）。部屋が知らせた最後の段（`ok`・`near`・`full`）。`refusedFull` は、この
   * 画面の書き込みが「いっぱい」で断られたことがあるか（段が `full` にならない断りもある: 当てると上限を越える更新は当てない）。
   * どちらも、開いているものが替わると戻る。案内を出すのは、ボード・シート・スライドと文書（T2b-17）の画面。
   */
  capacity: RoomCapacityLevel
  refusedFull: boolean
  /**
   * 「軽くする」（TC-2）で部屋の世代が替わり、未送信の変更のうち当て直せなかったものの数（無ければ 0）。画面は知らせを出す。
   */
  rebaseDropped: number
  dismissRebase(): void
}

export interface ArtifactRoomOptions {
  /** 種類ごとの当て直し（ボード・シート・スライド。TC-2）。モジュールの定数を渡す（変えると、つなぎ直す）。 */
  rebase?: RebaseAdapter
}

const canWriteRole = (role: ArtifactRole | null) => role === 'owner' || role === 'editor'

export function useArtifactRoom(artifactId: string, roomOptions: ArtifactRoomOptions = {}): RoomView {
  const rebase = roomOptions.rebase
  const factory = useContext(RoomFactoryContext)
  const frame = useArtifactFrame()
  const [state, setState] = useState<RoomConnectionState>({ status: 'connecting', canEdit: false })
  const [bound, setBound] = useState<{ doc: Y.Doc; awareness: Awareness; key: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [lastCanEdit, setLastCanEdit] = useState(false)
  const [peers, setPeers] = useState<Peer[]>([])
  const [rulesVersion, setRulesVersion] = useState<number | null>(null)
  const [discarded, setDiscarded] = useState<DiscardedText[]>([])
  const [capacity, setCapacity] = useState<RoomCapacityLevel>('ok')
  const [refusedFull, setRefusedFull] = useState(false)
  const [rebaseDropped, setRebaseDropped] = useState(0)
  const [handle, setHandle] = useState<RoomHandle | null>(null)
  const roomRef = useRef<RoomHandle | null>(null)

  // 外枠の関数は、外枠が描き直すたびに作り直される。効果の中では、いつも最新を使う。
  const frameRef = useRef(frame)
  frameRef.current = frame

  // 外枠が、この id のものを読み終えてからつなぐ（別の文書へ移った直後は、外枠がまだ前のものを持っている。
  // そのままつなぐと、外枠が読み直す間に閉じて、もう一度つなぐことになり、接続券を無駄に使う）。
  const ready = frame.artifact?.id === artifactId
  // 画面が名乗る決まりの版: 文書はエディターの形の決まりの版（TE-0。`@app/editor` の SCHEMA_VERSION と同じ）、ボードは土台の版。
  const kind = ready ? frame.artifact?.kind : undefined
  const rules = kind === 'board' ? ROOM_RULES_VERSION : DOC_EDITOR_RULES

  // 部屋につなぐ・閉じる（開いているものが変わったら、つなぎ直す）。
  useEffect(() => {
    let live = true
    setState({ status: 'connecting', canEdit: false })
    setLoaded(false)
    setLastCanEdit(false)
    setPeers([])
    setRulesVersion(null)
    setDiscarded([])
    setCapacity('ok')
    setRefusedFull(false)
    setRebaseDropped(0)
    if (!ready) return
    const room = factory({
      artifactId,
      rulesVersion: rules,
      ...(rebase ? { rebase } : {}),
      onRebase: (result) => {
        if (!live) return
        // 新しい世代は軽い（構造の数の段は、部屋が知らせ直す。`ok` なら知らせが来ないので、ここで戻す）。
        setCapacity('ok')
        setRefusedFull(false)
        if (result.dropped > 0) setRebaseDropped((n) => n + result.dropped)
        if (result.droppedText) {
          const text = result.droppedText
          setDiscarded((list) => [...list, { text, reason: 'rejected' }])
        }
      },
      onState: (next) => {
        if (!live) return
        setState(next)
        if (next.status === 'connected') {
          // つないだ・つなぎ直した: 切れていた間のコメントの変化を読み直す（T2a-8。合図は切れている間に届かない）。
          signalComments(artifactId)
          // 質問のカード（T2a-10）も同じ: 切れていた間に出た・答えられたカードを読み直す。
          signalQuestions(artifactId)
          setLoaded(true)
          setLastCanEdit(next.canEdit)
          setRulesVersion(next.rulesVersion ?? rules)
        }
      },
      onDiscard: (lost) => {
        if (live) setDiscarded((list) => [...list, lost])
      },
      onCapacity: ({ level, refused }) => {
        if (!live) return
        if (refused) setRefusedFull(true)
        else setCapacity(level)
      },
      onDocument: (doc, awareness, info) => {
        // 世代替えで当て直した文書は、画面を作り直さない（同じ `docKey`）。手元を捨てて取り直した文書は、作り直す。
        if (live) setBound((prev) => ({ doc, awareness, key: info?.rebased && prev ? prev.key : (prev?.key ?? 0) + 1 }))
      },
      onTitle: (title, metaRev) => {
        if (live) frameRef.current.applyTitle(title, metaRev)
      },
      onComments: () => {
        if (live) signalComments(artifactId)
      },
      onQuestions: () => {
        if (live) signalQuestions(artifactId)
      },
    })
    roomRef.current = room
    setHandle(room)
    return () => {
      live = false
      roomRef.current = null
      setHandle(null)
      room.destroy()
      setBound(null)
    }
  }, [artifactId, factory, ready, rules, rebase])

  // カーソルの相手を読む（awareness が替わったら、読み直す）。
  useEffect(() => {
    const awareness = bound?.awareness
    if (!awareness) return
    const read = () => setPeers(readPeers(awareness))
    read()
    awareness.on('change', read)
    return () => awareness.off('change', read)
  }, [bound])

  const me = frame.me
  const role = frame.role

  const connectedRole = state.status === 'connected' ? state.role : null
  const frozen = state.status === 'connected' && !state.canEdit && canWriteRole(state.role)
  const roomAllows = state.status === 'connected' ? state.canEdit : state.status === 'retrying' && lastCanEdit
  const canType = loaded && roomAllows && frame.canEdit

  // 外枠の帯に、部屋の様子を出す。
  useEffect(() => {
    const report = frameRef.current.reportStatus
    let status: ConnectionStatus | null = null
    if (state.status === 'connected') status = state.canEdit && frame.canEdit ? 'saved' : null
    else if (state.status === 'retrying' || (state.status === 'connecting' && loaded)) status = 'reconnecting'
    report(status)
  }, [state, loaded, frame.canEdit])

  // 画面を閉じたら、帯の様子と開いている人を消す。
  useEffect(
    () => () => {
      frameRef.current.reportStatus(null)
      frameRef.current.reportPeople([])
    },
    [],
  )

  // 開いている人を帯に出す。
  const meId = me?.id ?? null
  const people = useMemo(() => peopleOf(peers, meId), [peers, meId])
  const peopleKey = people.map((p) => `${p.id}:${p.name ?? ''}`).join('|')
  // biome-ignore lint/correctness/useExhaustiveDependencies: 中身（peopleKey）が変わったときだけ知らせる
  useEffect(() => {
    frameRef.current.reportPeople(people)
  }, [peopleKey])

  // 役割が変わった（部屋が言う役割と、外枠が読んだ役割が違う）・開けなくなったときは、外枠に読み直させる。
  const reloadedFor = useRef<string | null>(null)
  useEffect(() => {
    const key =
      state.status === 'forbidden'
        ? 'forbidden'
        : connectedRole && connectedRole !== role
          ? `role:${connectedRole}`
          : null
    if (key === null || reloadedFor.current === key) return
    reloadedFor.current = key
    frameRef.current.reload()
  }, [state.status, connectedRole, role])

  const gate = useMemo(() => {
    if (!handle?.setGate || !handle.release) return null
    const room = handle
    return {
      setGate: (g: IncomingGate | null) => room.setGate?.(g),
      release: () => room.release?.(),
      get heldCount() {
        return room.heldCount ?? 0
      },
    }
  }, [handle])
  const dismissDiscarded = useCallback((index: number) => {
    setDiscarded((list) => list.filter((_, i) => i !== index))
  }, [])

  return {
    doc: bound?.doc ?? null,
    docKey: bound?.key ?? 0,
    awareness: bound?.awareness ?? null,
    state,
    loaded,
    canType,
    frozen,
    peers,
    reconnect: () => roomRef.current?.reconnect(),
    rulesVersion,
    gate,
    discarded,
    dismissDiscarded,
    capacity,
    refusedFull,
    rebaseDropped,
    dismissRebase: () => setRebaseDropped(0),
  }
}
