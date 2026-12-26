// 書き出しの本体（T2b-10）。index.ts が、押したときにだけ読み込む（`docx` と `fflate` は、この束の中だけ）。
// 部屋の文書を読み、名前と画像を同じオリジンから引き、ブラウザーの中でファイルを作って、手元に保存させる。
import type * as Y from 'yjs'
import { isCalloutKind } from '@app/editor'
import { t } from '@/i18n'
import { formatChipDate } from '../chips'
import { loadImages, loadNames, type ToPng } from './assets'
import { type DiagramExportDeps, exportDiagrams } from './diagrams'
import { docxBlob } from './docx'
import { markdownFile } from './markdown'
import { type ExportFormat, type ExportLabels, collectRefs, fileBaseName, readExportDoc } from './model'
import { printDoc } from './print'

export interface RunExport {
  artifactId: string
  doc: Y.Doc
  title: string
  format: ExportFormat
  tabTitle(title: string, index: number): string
  fetcher?: typeof fetch
  toPng?: ToPng
  /** ファイルを手元に保存させる（テストが差し替える）。 */
  save?(name: string, blob: Blob): void
  /** 印刷の画面を開く窓（テストが差し替える）。 */
  win?: Window
  /** 図とグラフの描き方（テストが差し替える。T2b-12）。 */
  diagrams?: DiagramExportDeps
}

export interface ExportResult {
  /** 保存したファイルの名前（PDF は、印刷の画面に渡した名前）。 */
  file: string
  /** 入れられなかった画像の数。 */
  skippedImages: number
}

/** ファイルを手元に保存させる（`<a download>`。blob の URL は、すぐ捨てる）。 */
export function saveBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.append(a)
  try {
    a.click()
  } finally {
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

export async function runExport(input: RunExport): Promise<ExportResult> {
  const doc = readExportDoc(input.doc, input.title, input.tabTitle)
  const refs = collectRefs(doc)
  const [names, loaded] = await Promise.all([
    loadNames(input.artifactId, refs.people, input.fetcher),
    loadImages(input.artifactId, refs.images, { fetcher: input.fetcher, toPng: input.toPng }),
  ])
  const labels: ExportLabels = {
    person: (id) => {
      if (!names.has(id)) return t('doc.mention.hidden')
      return names.get(id)?.trim() || t('doc.mention.unnamed')
    },
    date: formatChipDate,
    missingImage: (alt) => (alt ? t('export.imageMissing', { alt }) : t('export.imageMissingNoAlt')),
    callout: (kind) => (isCalloutKind(kind) ? t(`doc.callout.${kind}`) : kind),
  }
  const base = fileBaseName(doc.title, t('export.untitled'))
  const save = input.save ?? saveBlob
  if (input.format === 'markdown') {
    const file = markdownFile(doc, labels, loaded.images, base)
    save(file.name, file.blob)
    return { file: file.name, skippedImages: loaded.skipped }
  }
  // Word と PDF: 図とグラフを、絵（PNG）にして入れる（T2b-12）。描けなかった塊は文のまま（数を知らせる）。
  const pictured = await exportDiagrams(doc, input.diagrams)
  const images = new Map([...loaded.images, ...pictured.images])
  const skipped = loaded.skipped + pictured.skipped
  if (input.format === 'docx') {
    const blob = await docxBlob(pictured.doc, labels, images)
    const name = `${base}.docx`
    save(name, blob)
    return { file: name, skippedImages: skipped }
  }
  await printDoc(pictured.doc, labels, images, base, input.win)
  return { file: `${base}.pdf`, skippedImages: skipped }
}
