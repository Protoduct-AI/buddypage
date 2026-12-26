// タブを変える（T2b-9）: 部屋の書く口（`POST /api/docs/:id/edit`）に、タブの操作を頼む。タブの一覧は部屋だけが書く
// （人の画面から Yjs で直接は変えられない）。権限は本体と部屋が確かめる（編集の人と持ち主だけ）。
// タブの操作は改訂番号で照らさないので、base_version は 0 を送る（「未来の番号」にならない値）。
import { settleRoom } from '@/lib/room-settle'

export type TabOp =
  | { op: 'add_tab'; title: string; after?: string | null }
  | { op: 'rename_tab'; tab: string; title: string }
  | { op: 'move_tab'; tab: string; after: string | null }
  | { op: 'delete_tab'; tab: string }

/** 断られた理由（画面の言葉に直す）。 */
export type TabProblem = 'too_many_tabs' | 'last_tab' | 'not_found' | 'denied' | 'busy' | 'failed'

export class TabEditError extends Error {
  constructor(readonly problem: TabProblem) {
    super(problem)
  }
}

interface EditAnswer {
  version: number
  results: { op: number; tab?: string }[]
}

/** タブの操作を1回頼む。答えの results（足したタブの ID が `tab` に入る）。 */
export async function editTabs(artifactId: string, ops: TabOp[]): Promise<EditAnswer> {
  // TY-1 の S4: タブの操作は部屋の今の中身に当てる。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
  await settleRoom(artifactId)
  const res = await fetch(`/api/docs/${encodeURIComponent(artifactId)}/edit`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ base_version: 0, ops, stream: false }),
  }).catch(() => null)
  if (!res) throw new TabEditError('failed')
  if (res.ok) return (await res.json()) as EditAnswer
  let body: { error?: string; problems?: { reason?: string }[] } = {}
  try {
    body = await res.json()
  } catch {
    // 形の無い答え。
  }
  const reasons = (body.problems ?? []).map((p) => p.reason)
  if (reasons.includes('too_many_tabs')) throw new TabEditError('too_many_tabs')
  if (reasons.includes('last_tab')) throw new TabEditError('last_tab')
  if (reasons.includes('tab_not_found')) throw new TabEditError('not_found')
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new TabEditError('denied')
  if (res.status === 503 || res.status === 429) throw new TabEditError('busy')
  throw new TabEditError('failed')
}
