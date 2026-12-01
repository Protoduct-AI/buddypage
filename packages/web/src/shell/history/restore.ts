// 版に戻す（一覧の行と、前の版の画面の両方が使う。T1-6b、T2b-3）。
// 戻すと、前の版はそのまま残り、戻した中身が新しい版として足される（T1-7a）。戻した直後に「元に戻す」を出す（設計書 4.7）。
import { toast } from 'sonner'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { failureReason } from '@/shell/list/api'
import { historyApi, type RestoredVersion, type VersionItem } from './api'

export function reasonOf(error: unknown): string {
  if (error instanceof ApiError && error.message === 'approval_required') return t('history.error.approval_required')
  // 戻すと文書の大きさの上限を越える（版の経路の 413 version_too_large）。
  if (error instanceof ApiError && (error.message === 'version_too_large' || error.status === 413)) {
    return t('history.error.version_too_large')
  }
  if (error instanceof ApiError) {
    const key = `share.error.${error.message}` as MessageKey
    const text = t(key)
    if (text !== key) return text
  }
  return failureReason(error)
}

/**
 * 戻した後の「元に戻す」の行き先（T2b-3a。SPEC v06 R26）: **戻す直前の中身**の版。
 * **TC-8 から、ふつうは部屋の答え（`beforeOf`）を使い、これは答えに番号が無いときの代わり。**
 *
 * 部屋は、戻す前に、まだ版になっていない変更を版として写し（変わっていなければ写さない）、それから戻した中身を新しい版に
 * する（packages/api/src/room/snapshot.ts の restore）。なので、戻す直前の中身は、必ず版になっている。それを、戻してできた
 * 版（`restored`）の答えと、版の一覧から選ぶ:
 *   - 戻してできた版より前の版のうち、部屋の書き換えの番号（`rev`。部屋の中で増えるだけ）が、戻してできた版の番号以下で
 *     いちばん大きいもの（同じなら、版の番号が大きいほう）。戻す直前の中身の `rev` は、戻した書き換えの直前の値なので、
 *     これに当たる。何も変わらない戻し（今と同じ中身の版に戻す）では、同じ `rev` の版が当たる（中身も同じ）。
 *   - 版の番号だけ（ひとつ前）で選ばないわけ: 戻す前に写す途中に、前から書きかけていた自動の写し（もっと古い中身）が、
 *     写した版と戻した版の間に入りうる。
 * 一覧に当たる版が無いときは `null`（呼ぶ側が、ひとつ前の版にする）。
 * 画面が覚えている番号（版の画面や一覧を開いたときの今の版）は使わない。開いてから戻すまでの間の、ほかの人の直しが
 * 入らないため。戻す前に一覧を読み直しても足りない（まだ版になっていない直しは、戻す途中で初めて版になる）。種類に関わらない
 * （TC-8 で `VERSION_VIEWS` に足す種類も、同じ部屋の戻し方を通るので、同じ選び方でよい）。
 */
export function pickUndoTarget(
  restored: Pick<VersionItem, 'versionNo' | 'rev'>,
  items: readonly Pick<VersionItem, 'versionNo' | 'rev'>[],
): number | null {
  let best: Pick<VersionItem, 'versionNo' | 'rev'> | null = null
  for (const item of items) {
    if (!(item.versionNo < restored.versionNo) || !(item.rev <= restored.rev)) continue
    if (!best || item.rev > best.rev || (item.rev === best.rev && item.versionNo > best.versionNo)) best = item
  }
  return best ? best.versionNo : null
}

/** 一覧が読めないときの行き先: 戻してできた版のひとつ前（ふつうは、これが戻す直前の中身）。無ければ null。 */
export function previousOf(restored: Pick<VersionItem, 'versionNo'>): number | null {
  const no = restored.versionNo - 1
  return Number.isInteger(no) && no > 0 ? no : null
}

/**
 * 部屋が答えた「戻す直前の中身の版」（TC-8。v08 の A8）。戻してできた版より前の、正の整数のときだけ使う。
 * 版の一覧から選ぶ（`pickUndoTarget`）と、部屋の保存が全部消えて改訂番号が始め直した文書では、改訂番号が同じずっと前の版を
 * 選びうる。部屋の答えは、その版を写した部屋が決めた番号なので、そうならない。
 */
export function beforeOf(restored: Pick<RestoredVersion, 'versionNo' | 'beforeRestore'>): number | null {
  const no = restored.beforeRestore
  return typeof no === 'number' && Number.isSafeInteger(no) && no > 0 && no < restored.versionNo ? no : null
}

/**
 * 「元に戻す」を押したとき: 部屋が答えた版（`beforeOf`）へ戻す。答えに無いとき（前のサーバー、同じキーの送り直しで覚えて
 * いない答え）だけ、版の一覧を読み直して行き先を決める（T2b-3a）。「元に戻す」は、もう付けない。
 */
async function undoRestore(o: RestoreOptions, restored: RestoredVersion, fallback: number): Promise<boolean> {
  const known = beforeOf(restored)
  if (known !== null) return restoreVersion({ ...o, versionNo: known, undo: false })
  let target = fallback
  try {
    const page = await historyApi.list(o.artifactId)
    target = pickUndoTarget(restored, page.items) ?? fallback
  } catch {
    // 読めなければ、ひとつ前の版へ（ふつうは同じ版）。
  }
  return restoreVersion({ ...o, versionNo: target, undo: false })
}

interface RestoreOptions {
  artifactId: string
  versionNo: number
  /** false なら、知らせに「元に戻す」を付けない（「元に戻す」そのものの復元）。 */
  undo?: boolean
  onDone?: () => void
  after: () => void | Promise<void>
}

/**
 * 版 `versionNo` に戻す。成功したら「元に戻す」つきの知らせ。「元に戻す」の行き先は、戻す直前の中身（`pickUndoTarget`）。
 * 断られたら、文書が変わっていないことも伝える。
 * `after` は、成功でも失敗でも、最後に呼ぶ（一覧と中身の読み直し）。`onDone` は成功したときだけ。戻せたら true。
 */
export async function restoreVersion(o: RestoreOptions): Promise<boolean> {
  try {
    const restored = await historyApi.restore(o.artifactId, o.versionNo)
    o.onDone?.()
    const fallback = o.undo === false ? null : (beforeOf(restored) ?? previousOf(restored))
    toast.success(t('history.restored', { no: o.versionNo }), {
      action:
        fallback !== null
          ? { label: t('history.undo'), onClick: () => void undoRestore(o, restored, fallback) }
          : undefined,
    })
    return true
  } catch (error) {
    toast.error(t('history.restoreFailed', { reason: reasonOf(error) }))
    return false
  } finally {
    await o.after()
  }
}
