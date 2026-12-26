// Markdown の書き出し（T2b-10）。文書の Markdown の書き方（@app/editor の serializeMarkdown）を使う。
//
// - 題を `# 題`。タブが2つ以上なら、タブごとに `# タブ名` を置く（間は区切り線）。
// - メンションは `@名前` の文字（**人の ID は書かない**。書き出したファイルは、アプリの外へ出るので。見られない人は
//   「見られない人」）。日付は `2026-11-27` の文字（どのアプリでも読める形）。
// - 画像があれば、`.zip`（`<名前>.md` と `images/1.png` …）。無ければ `.md` だけ。入れられなかった画像は、説明の文字。
import { type DocNode, serializeMarkdown } from '@app/editor'
import { zipSync } from 'fflate'
import { type ExportDoc, type ExportImage, type ExportLabels, chipText } from './model'

const EXT: Record<ExportImage['type'], string> = { png: 'png', jpg: 'jpg', gif: 'gif' }

/** チップを文字に、入れられない画像を説明の段落に置き換える（ほかは、そのまま）。 */
function prepare(nodes: readonly DocNode[], labels: ExportLabels, images: ReadonlyMap<string, ExportImage>): DocNode[] {
  return nodes.flatMap((n): DocNode[] => {
    if (n.type === 'mention') return [{ type: 'text', text: chipText(n, labels) || '@' }]
    if (n.type === 'date') {
      const d = n.attrs?.date
      return typeof d === 'string' && d ? [{ type: 'text', text: d }] : []
    }
    // 並び（TE-4）: 入れられない画像は、並びの後ろの説明の段落にする（並びの中には段落を置けない）。
    if (n.type === 'gallery') {
      const kids = prepare(n.content ?? [], labels, images)
      const kept = kids.filter((k) => k.type === 'image')
      const notes = kids.filter((k) => k.type !== 'image')
      return [...(kept.length ? [{ ...n, content: kept }] : []), ...notes]
    }
    if (n.type === 'image') {
      const id = String(n.attrs?.attachment ?? '').toLowerCase()
      if (images.has(id)) return [n]
      const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt : null
      return [{ type: 'paragraph', content: [{ type: 'text', text: labels.missingImage(alt) }] }]
    }
    return [n.content ? { ...n, content: prepare(n.content, labels, images) } : n]
  })
}

const heading = (text: string) =>
  serializeMarkdown([{ type: 'heading', attrs: { level: 1 }, content: text ? [{ type: 'text', text }] : [] }])

/** Markdown の文字（画像の道は `images/<番号>.<種類>`）。 */
export function toMarkdown(
  doc: ExportDoc,
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
): { markdown: string; files: Map<string, ExportImage> } {
  const files = new Map<string, ExportImage>()
  const paths = new Map<string, string>()
  const imageUrl = (attachment: string) => {
    const id = attachment.toLowerCase()
    const img = images.get(id)
    if (!img) return null
    let path = paths.get(id)
    if (!path) {
      path = `images/${paths.size + 1}.${EXT[img.type]}`
      paths.set(id, path)
      files.set(path, img)
    }
    return path
  }
  const parts = [heading(doc.title)]
  const many = doc.tabs.length > 1
  for (const tab of doc.tabs) {
    if (many) parts.push('---', heading(tab.title))
    const body = serializeMarkdown(prepare(tab.nodes, labels, images), { imageUrl })
    if (body.trim()) parts.push(body)
  }
  return { markdown: `${parts.join('\n\n').trimEnd()}\n`, files }
}

/** 書き出すファイル（画像があれば zip）。 */
export function markdownFile(
  doc: ExportDoc,
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
  baseName: string,
): { name: string; blob: Blob } {
  const { markdown, files } = toMarkdown(doc, labels, images)
  const text = new TextEncoder().encode(markdown)
  if (files.size === 0)
    return { name: `${baseName}.md`, blob: new Blob([text], { type: 'text/markdown;charset=utf-8' }) }
  const entries: Record<string, Uint8Array> = { [`${baseName}.md`]: text }
  for (const [path, img] of files) entries[path] = img.bytes
  // 画像はもう縮めてある形なので、縮めずに入れる（level 0）。文字だけ縮める。
  const zipped = zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([k, v]) => [k, [v, { level: k.endsWith('.md') ? 6 : 0 }] as const]),
    ) as Parameters<typeof zipSync>[0],
  )
  return { name: `${baseName}.zip`, blob: new Blob([zipped], { type: 'application/zip' }) }
}
