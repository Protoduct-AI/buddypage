// 文書のタブ（T2b-9）: 開いている文書のタブの一覧と、今見ているタブ。文書の画面（doc/index.tsx）が一覧を載せ、
// 左のタブの欄・本文・コメントの欄（別の木にある）が、同じ値を読む。
//
// - 一覧は部屋の文書（Yjs の `tabs`）から読む。タブの一覧を書くのは部屋だけ（足す・消すは、書く口に頼む。api.ts）。
// - 今のタブは、その人の画面だけのもの（ほかの人には出さない）。選んだタブが消えたら、近いタブへ移す。
// - コメントの「本文で見る」が別のタブのスレッドを指したら、そのタブへ移ってから、印を見せる（`revealLater`）。
import { type TabInfo, listTabs, tabsArray } from '@app/editor'
import { useEffect, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import { t } from '@/i18n'

/** 画面に出すタブの名前（名前の無いタブは「タブ n」）。 */
export const shownTabTitle = (tab: TabInfo, index: number) =>
  tab.title.trim() || t('doc.tabs.untitled', { n: index + 1 })

interface Entry {
  tabs: TabInfo[]
  /** 人が選んだタブ（無ければ最初）。 */
  chosen: string | null
  /** 別のタブへ移った後に見せるコメントのスレッド。 */
  reveal: string | null
}

const entries = new Map<string, Entry>()
const listeners = new Map<string, Set<() => void>>()
const EMPTY: Entry = { tabs: [], chosen: null, reveal: null }

function emit(artifactId: string) {
  for (const fn of listeners.get(artifactId) ?? []) fn()
}

function update(artifactId: string, change: (e: Entry) => Entry) {
  entries.set(artifactId, change(entries.get(artifactId) ?? EMPTY))
  emit(artifactId)
}

/** 今見ているタブの ID（選んだタブが一覧に無ければ、最初のタブ）。 */
export function currentTab(e: Entry): string | null {
  if (e.chosen && e.tabs.some((t) => t.id === e.chosen)) return e.chosen
  return e.tabs[0]?.id ?? null
}

export const docTabs = {
  get(artifactId: string): Entry {
    return entries.get(artifactId) ?? EMPTY
  },
  subscribe(artifactId: string, fn: () => void): () => void {
    let set = listeners.get(artifactId)
    if (!set) {
      set = new Set()
      listeners.set(artifactId, set)
    }
    set.add(fn)
    return () => {
      set.delete(fn)
      if (set.size === 0) listeners.delete(artifactId)
    }
  },
  /** 一覧を載せる。選んでいたタブが消えたら、その位置に近いタブを選ぶ。 */
  publish(artifactId: string, tabs: TabInfo[]) {
    update(artifactId, (e) => {
      let chosen = e.chosen
      // 前の一覧にあって、今の一覧に無い＝消された。まだ一覧に来ていないタブ（足した直後）は、選んだままにする。
      if (chosen && e.tabs.some((t) => t.id === chosen) && !tabs.some((t) => t.id === chosen)) {
        const at = e.tabs.findIndex((t) => t.id === chosen)
        chosen = tabs[Math.min(Math.max(at, 0), tabs.length - 1)]?.id ?? null
      }
      return { ...e, tabs, chosen }
    })
  },
  select(artifactId: string, tabId: string) {
    update(artifactId, (e) => ({ ...e, chosen: tabId }))
  },
  /** そのタブへ移り、移った先の本文で、スレッドの印を見せる。 */
  revealLater(artifactId: string, tabId: string, threadId: string) {
    update(artifactId, (e) => ({ ...e, chosen: tabId, reveal: threadId }))
  },
  /** 見せるのを待っているスレッドを受け取る（1回だけ）。 */
  takeReveal(artifactId: string): string | null {
    const e = entries.get(artifactId)
    if (!e?.reveal) return null
    entries.set(artifactId, { ...e, reveal: null })
    return e.reveal
  },
  /** 画面を閉じたとき。 */
  clear(artifactId: string) {
    entries.delete(artifactId)
    emit(artifactId)
  },
}

/** その文書のタブの一覧と、今のタブ（別の木の部品も読める）。 */
export function useDocTabs(artifactId: string): { tabs: TabInfo[]; current: string | null } {
  const entry = useSyncExternalStore(
    (fn) => docTabs.subscribe(artifactId, fn),
    () => docTabs.get(artifactId),
  )
  return { tabs: entry.tabs, current: currentTab(entry) }
}

/** 部屋の文書のタブの一覧を読み、変わるたびに載せる（文書の画面が1つだけ使う）。 */
export function usePublishTabs(artifactId: string, doc: Y.Doc | null): void {
  useEffect(() => {
    if (!doc) return
    const tabs = tabsArray(doc)
    const read = () => docTabs.publish(artifactId, listTabs(doc))
    read()
    tabs.observeDeep(read)
    return () => {
      tabs.unobserveDeep(read)
      docTabs.clear(artifactId)
    }
  }, [artifactId, doc])
}

/** テストだけ: 全部を捨てる。 */
export function resetDocTabsForTests(): void {
  entries.clear()
  listeners.clear()
}
