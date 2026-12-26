// スライドの書き出し（TQ-13。SPEC_parity_v01 4.1・8.1・9.1）の入口。今は PDF（ブラウザーの印刷）だけ。PowerPoint は TQ-14。
//
// - だれができるか: そのデッキを読める人（閲覧・コメント・編集。役割の `artifact.export`）。**公開リンクの画面には出さない**
//   （文書の書き出しと同じ）。出すかどうかは上の帯の「…」（shell/topbar）が決める。閲覧の人には道具の帯が出ないので、
//   書き出しは文書・シートと同じ「…」の中に置く。
// - 中身: スライドの画面（slides/index.tsx）がつないでいる部屋の文書（今の版）。画面が `usePublishSlidesExport` で、ここに載せる。
//   部屋を読み終えるまでは、押せない。
// - **書き出しの部品は、押した時にだけ読み込む**（`import('./print')`）。
// - ファイルは、ブラウザーの中で作る（サーバーに送らない）。読みに行くのは、同じオリジンの画像の API だけ。
import { isHtmlLayout, readAllSlides } from '@app/slides'
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type * as Y from 'yjs'
import { t } from '@/i18n'

export type SlidesExportFormat = 'pdf'

interface Source {
  doc: Y.Doc
  title: string
}

const sources = new Map<string, Source>()
const listeners = new Set<() => void>()
const emit = () => {
  for (const fn of listeners) fn()
}

/** スライドの画面が、書き出す元（部屋の文書と題）を載せる。null で外す。 */
export function usePublishSlidesExport(artifactId: string, doc: Y.Doc | null, title: string): void {
  useEffect(() => {
    if (!doc) return
    sources.set(artifactId, { doc, title })
    emit()
    // 並びが変わったら（HTML のスライドだけになった・型のスライドが入った）、押せるかを知らせ直す。
    doc.on('afterTransaction', emit)
    return () => {
      doc.off('afterTransaction', emit)
      if (sources.get(artifactId)?.doc === doc) sources.delete(artifactId)
      emit()
    }
  }, [artifactId, doc, title])
}

/** 書き出せるか（部屋の文書を読み終えたか）。 */
export function useSlidesExportReady(artifactId: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => sources.has(artifactId),
    () => false,
  )
}

/** HTML のスライドの数と、型のスライドの数（TG-5。HTML のスライドは、M3〜M4 の間 PDF に出さない）。 */
export function countHtmlSlides(doc: Y.Doc): { html: number; layout: number } {
  let html = 0
  let layout = 0
  for (const s of readAllSlides(doc)) {
    if (isHtmlLayout(s.layout)) html++
    else layout++
  }
  return { html, layout }
}

/** 全部が HTML のスライドで、PDF に出せる物が無いか（上の帯の「PDF」を押せなくし、理由を横に出す）。 */
export function useSlidesExportHtmlOnly(artifactId: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => {
      const source = sources.get(artifactId)
      if (!source) return false
      const { html, layout } = countHtmlSlides(source.doc)
      return html > 0 && layout === 0
    },
    () => false,
  )
}

/** 同じデッキの書き出しを、重ねて走らせない。 */
const running = new Set<string>()

/** 書き出す（押したときに呼ぶ）。結果は、知らせ（読み上げにも届く）で出す。 */
export async function startSlidesExport(
  artifactId: string,
  format: SlidesExportFormat,
  win: Window = window,
): Promise<void> {
  const source = sources.get(artifactId)
  if (!source) {
    toast.error(t('export.notReady'))
    return
  }
  if (running.has(artifactId)) return
  const { html, layout } = countHtmlSlides(source.doc)
  if (html > 0 && layout === 0) {
    toast.error(t('slides.export.htmlOnly'))
    return
  }
  // 印刷の前に、出さない HTML のスライドの数を知らせる。
  if (html > 0) toast.warning(t('slides.export.htmlSkipped', { count: html }), { id: 'slides-export-html' })
  running.add(artifactId)
  const id = toast.loading(t('export.working'))
  try {
    if (format !== 'pdf') throw new Error(`unknown format: ${String(format)}`)
    const { runSlidesPrint } = await import('./print')
    const result = await runSlidesPrint({
      artifactId,
      doc: source.doc,
      title: source.title,
      win,
      // 画像を読む間に、このデッキの画面を離れたら（別のデッキへ移ったら）、印刷しない。
      isCurrent: () => sources.get(artifactId)?.doc === source.doc,
    })
    if (result.cancelled) {
      toast.dismiss(id)
      return
    }
    if (result.empty) {
      toast.error(t('slides.empty.readOnly'), { id })
      return
    }
    // 印刷の画面（「PDF に保存」）がブラウザーから出るので、ここでは何も言わない。
    toast.dismiss(id)
    if (result.skippedImages > 0) toast.warning(t('export.imagesSkipped', { count: result.skippedImages }))
  } catch {
    toast.error(t('export.failed'), { id })
  } finally {
    running.delete(artifactId)
  }
}
