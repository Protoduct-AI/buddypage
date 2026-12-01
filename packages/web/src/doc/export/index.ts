// 文書の書き出し（T2b-10。SPEC v08 3章 T2b-10、D19）の入口。Markdown・Word・PDF（ブラウザーの印刷）。
//
// - だれができるか: その文書を読める人（閲覧・コメント・編集。役割の `artifact.export`）。**公開リンクの画面には出さない**
//   （公開リンクの人は、アプリの外の人。案のとおり）。出すかどうかは上の帯の「…」（shell/topbar）が決める。
// - 中身: 文書の画面（doc/index.tsx）がつないでいる部屋の文書（今の版）。画面が `usePublishExportSource` で、ここに載せる。
//   部屋を読み終えるまでは、押せない。
// - **書き出しの部品は、押した時にだけ読み込む**（`import('./run')`。`docx` と `fflate` は、その束の中だけ）。
// - ファイルは、ブラウザーの中で作る（サーバーに送らない）。読みに行くのは、同じオリジンの名前と画像の API だけ。
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import type { ExportFormat } from './model'

export type { ExportFormat } from './model'

interface Source {
  doc: Y.Doc
  title: string
}

const sources = new Map<string, Source>()
const listeners = new Set<() => void>()
const emit = () => {
  for (const fn of listeners) fn()
}

/** 文書の画面が、書き出す元（部屋の文書と題）を載せる。null で外す。 */
export function usePublishExportSource(artifactId: string, doc: Y.Doc | null, title: string): void {
  useEffect(() => {
    if (!doc) return
    sources.set(artifactId, { doc, title })
    emit()
    return () => {
      if (sources.get(artifactId)?.doc === doc) sources.delete(artifactId)
      emit()
    }
  }, [artifactId, doc, title])
}

/** 書き出せるか（部屋の文書を読み終えたか）。 */
export function useExportReady(artifactId: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => sources.has(artifactId),
    () => false,
  )
}

/** 同じ文書の書き出しを、重ねて走らせない。 */
const running = new Set<string>()

/** 書き出す（押したときに呼ぶ）。進み具合と結果は、知らせ（読み上げにも届く）で出す。 */
export async function startExport(artifactId: string, format: ExportFormat): Promise<void> {
  const source = sources.get(artifactId)
  if (!source) {
    toast.error(t('export.notReady'))
    return
  }
  if (running.has(artifactId)) return
  running.add(artifactId)
  const id = toast.loading(t('export.working'))
  try {
    const { runExport } = await import('./run')
    const result = await runExport({
      artifactId,
      doc: source.doc,
      title: source.title,
      format,
      // 名前の無いタブは、タブの欄と同じ「タブ n」（doc/tabs/TabRail の shownTabTitle と同じ。帯の束に欄の部品を入れないため）。
      tabTitle: (title, index) => title.trim() || t('doc.tabs.untitled', { n: index + 1 }),
    })
    // PDF は、印刷の画面（「PDF に保存」）がブラウザーから出るので、ここでは何も言わない。
    if (format === 'pdf') toast.dismiss(id)
    else toast.success(t('export.done', { file: result.file }), { id })
    if (result.skippedImages > 0) toast.warning(t('export.imagesSkipped', { count: result.skippedImages }))
  } catch {
    toast.error(t('export.failed'), { id })
  } finally {
    running.delete(artifactId)
  }
}
