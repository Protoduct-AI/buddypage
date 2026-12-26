// 一覧を読む。条件が変わったら最初から読み直し、「続きを見る」で次のページを足す。
// 古い答え（前の条件の答え）が後から届いても、番号で比べて捨てる。
import { useCallback, useEffect, useRef, useState } from 'react'
import { memoDrop, memoRead, memoTicket, memoWrite } from '@/lib/memo'
import { type ArtifactItem, type ListedOrg, type ListQuery, listApi, listSearch } from './api'

export const PAGE_SIZE = 24

export type ListState =
  | { status: 'loading'; items: ArtifactItem[] }
  | { status: 'error'; items: ArtifactItem[] }
  | { status: 'ready'; items: ArtifactItem[]; nextCursor: string | null; loadingMore: boolean; moreFailed: boolean }

interface Kept {
  items: ArtifactItem[]
  orgs: ListedOrg[]
}
const memoKey = (key: string) => `list:${key}`
/** 控えがあれば、その並びを出したまま読む（空だった並びは「ありません」のまま）。無ければ骨組み。 */
const startFrom = (kept: Kept | null): ListState =>
  kept && kept.items.length === 0
    ? { status: 'ready', items: [], nextCursor: null, loadingMore: false, moreFailed: false }
    : { status: 'loading', items: kept?.items ?? [] }

export function useArtifactList(query: Omit<ListQuery, 'cursor' | 'limit'>) {
  const key = listSearch({ ...query, limit: PAGE_SIZE })
  const [state, setState] = useState<ListState>(() => startFrom(memoRead<Kept>(memoKey(key))))
  // 答えに付いてきた組織（TK-1b。ほかの組織のものに名前を添える）。続きを読むたびに足す。
  const [orgs, setOrgs] = useState<ListedOrg[]>(() => memoRead<Kept>(memoKey(key))?.orgs ?? [])
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  const lastKey = useRef<string | null>(null)
  const queryRef = useRef(query)
  queryRef.current = query

  // biome-ignore lint/correctness/useExhaustiveDependencies: 条件の文字（key）と読み直しの合図（tick）で読み直す
  useEffect(() => {
    const mine = ++seq.current
    // 同じ条件の読み直し（操作のあと）は、今の並びを出したまま読む。条件が変わったら、控え（lib/memo.ts）があればそれを、
    // 無ければ骨組みを出す。どちらでも必ず読み直す。
    const same = lastKey.current === key
    lastKey.current = key
    const ticket = memoTicket()
    if (same) setState((prev) => ({ status: 'loading', items: prev.items }))
    else {
      const kept = memoRead<Kept>(memoKey(key))
      setState(startFrom(kept))
      if (kept) setOrgs(kept.orgs)
    }
    listApi.list({ ...queryRef.current, limit: PAGE_SIZE }).then(
      (page) => {
        memoWrite(memoKey(key), { items: page.items, orgs: page.orgs ?? [] } satisfies Kept, ticket)
        if (mine !== seq.current) return
        setOrgs(page.orgs ?? [])
        setState({
          status: 'ready',
          items: page.items,
          nextCursor: page.nextCursor,
          loadingMore: false,
          moreFailed: false,
        })
      },
      () => {
        memoDrop(memoKey(key))
        if (mine === seq.current) setState({ status: 'error', items: [] })
      },
    )
  }, [key, tick])

  const reload = useCallback(() => setTick((value) => value + 1), [])

  const stateRef = useRef(state)
  stateRef.current = state

  const loadMore = useCallback(() => {
    const prev = stateRef.current
    if (prev.status !== 'ready' || !prev.nextCursor || prev.loadingMore) return
    const mine = seq.current
    const cursor = prev.nextCursor
    setState({ ...prev, loadingMore: true, moreFailed: false })
    listApi.list({ ...queryRef.current, limit: PAGE_SIZE, cursor }).then(
      (page) => {
        if (mine !== seq.current) return
        setOrgs((now) => [...now, ...(page.orgs ?? []).filter((o) => !now.some((x) => x.id === o.id))])
        setState((now) => {
          if (now.status !== 'ready') return now
          const seen = new Set(now.items.map((item) => item.id))
          return {
            status: 'ready',
            items: [...now.items, ...page.items.filter((item) => !seen.has(item.id))],
            nextCursor: page.nextCursor,
            loadingMore: false,
            moreFailed: false,
          }
        })
      },
      () => {
        if (mine !== seq.current) return
        setState((now) => (now.status === 'ready' ? { ...now, loadingMore: false, moreFailed: true } : now))
      },
    )
  }, [])

  return { state, orgs, reload, loadMore }
}

/**
 * `held` の間は、前に見せた値のままにする（T2b-4 の R21）。一覧の行のメニューが開いている間に一覧が読み直されると、
 * 条件が変わったときは並びが空になって骨組みに替わり、開いたメニューの行ごと消えていた（押せない・閉じる）。
 * 開いている間は描き直しを後に回し、閉じたら、そのときの最新の値を見せる（途中の値は飛ばす）。
 */
export function useHeldWhile<T>(value: T, held: boolean): T {
  const [kept, setKept] = useState(value)
  // 描く間に前の値を覚え直す形（React の「前の描画の値を覚える」の書き方）。止めていない間だけ覚え直す。
  if (!held && kept !== value) setKept(value)
  return held ? kept : value
}
