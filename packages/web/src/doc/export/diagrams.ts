// 書き出し（Word・PDF）に、図とグラフを絵として入れる（T2b-12。SPEC v08 の T2b-12「書き出し（T2b-10）に、絵として入る」）。
//
// - 図とグラフの塊（言語が mermaid・chart のコードの塊）を、明るい色の組で描き（doc/diagram/render.ts。図は中身の
//   オリジンの枠で）、ブラウザーの中で PNG に描き直して、画像の節に置き換える。**SVG のままは入れない**（X16: 枠から
//   戻った SVG は信用しないデータ。書き出しの model.ts の決まりと同じ）。
// - 描けなかった塊は、コードの塊（文）のまま残し、数を知らせる。
// - Markdown の書き出しは、文のまま（```mermaid の囲みが、そのまま正。ここは通さない）。
import { type DocNode, diagramKind } from '@app/editor'
import type { DiagramResult } from '@app/editor/browser'
import { chartResult, mermaidResult } from '../diagram/render'
import { MAX_REDRAW_PIXELS } from './assets'
import { EXPORT_IMAGE_MAX_SIDE, type ExportDoc, type ExportImage } from './model'

/** 絵の節に付ける、作り物の添付の印（本物の添付の ID の形とは重ならない）。 */
export const DIAGRAM_KEY_PREFIX = 'diagram-'

export type ToPngFromSvg = (src: string, width: number, height: number) => Promise<ExportImage | null>

export interface DiagramExportDeps {
  render?: (kind: 'mermaid' | 'chart', source: string, signal: AbortSignal) => Promise<DiagramResult>
  toPng?: ToPngFromSvg
}

const textOf = (n: DocNode): string =>
  typeof n.text === 'string' ? n.text : (n.content ?? []).map(textOf).join('')

/** 図を PNG に（ブラウザーの canvas で。2倍の細かさ、白い地）。描けなければ null。 */
export const svgToPng: ToPngFromSvg = async (src, width, height) => {
  try {
    const img = new Image()
    img.src = src
    await img.decode()
    // 細かさは2倍まで。1辺の上限と、画素の数の上限（T2b-10 の描き直しと同じ 4,000 万）の両方に収める（レビュー1回目の4）。
    const scale = Math.min(
      2,
      EXPORT_IMAGE_MAX_SIDE / Math.max(width, height),
      Math.sqrt(MAX_REDRAW_PIXELS / Math.max(1, width * height)),
    )
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // lint-tokens-ignore: 書き出しの紙は、画面の色の組に関わらず白（Word・PDF の地）
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
    if (!blob) return null
    return { bytes: new Uint8Array(await blob.arrayBuffer()), type: 'png', width, height }
  } catch {
    return null
  }
}

const defaultRender = (kind: 'mermaid' | 'chart', source: string, signal: AbortSignal) =>
  kind === 'chart' ? Promise.resolve(chartResult(source, 'light')) : mermaidResult(source, 'light', signal)

/** 書き出す文書の中の図とグラフを、絵の節に置き換えた写しと、その絵。 */
export async function exportDiagrams(
  doc: ExportDoc,
  deps: DiagramExportDeps = {},
): Promise<{ doc: ExportDoc; images: Map<string, ExportImage>; skipped: number }> {
  const render = deps.render ?? defaultRender
  const toPng = deps.toPng ?? svgToPng
  const images = new Map<string, ExportImage>()
  const done = new Map<string, { key: string; alt: string } | null>()
  let skipped = 0
  let count = 0
  const ac = new AbortController()

  const one = async (kind: 'mermaid' | 'chart', source: string) => {
    const memo = `${kind}\n${source}`
    if (done.has(memo)) return done.get(memo) ?? null
    let out: { key: string; alt: string } | null = null
    const result = await render(kind, source, ac.signal).catch(() => null)
    if (result?.ok && /^data:image\/svg\+xml;/.test(result.src)) {
      const png = await toPng(result.src, result.width, result.height)
      if (png) {
        const key = `${DIAGRAM_KEY_PREFIX}${count++}`
        images.set(key, png)
        out = { key, alt: result.alt }
      }
    }
    done.set(memo, out)
    return out
  }

  const map = async (nodes: readonly DocNode[]): Promise<DocNode[]> => {
    const out: DocNode[] = []
    for (const n of nodes) {
      const kind = n.type === 'codeBlock' ? diagramKind(n.attrs?.language) : null
      if (kind !== null) {
        const source = textOf(n)
        const pic = source.trim() === '' ? null : await one(kind, source)
        if (pic) out.push({ type: 'image', attrs: { attachment: pic.key, alt: pic.alt } })
        else {
          if (source.trim() !== '') skipped++
          out.push(n)
        }
        continue
      }
      out.push(n.content ? { ...n, content: await map(n.content) } : n)
    }
    return out
  }

  const tabs = []
  for (const tab of doc.tabs) tabs.push({ ...tab, nodes: await map(tab.nodes) })
  return { doc: { ...doc, tabs }, images, skipped }
}
