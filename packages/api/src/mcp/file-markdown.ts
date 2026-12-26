// 上げたファイル・画像を文書に置く Markdown の1行（TD-6。`upload_file` と `PUT /mcp/upload` の答えの `markdown`）。
// 書き方は文書の Markdown の決まりそのもの（`@app/editor` の serializeMarkdown）: 画像は `![名前](attachment:ID)`、
// ほかは `[名前](attachment:ID)`。名前の角括弧などは、決まりどおりに逃がす（読み直すと同じ名前になる）。

import { normalizeFileName, serializeMarkdown } from '@app/editor'
import type { FileClass } from '../lib/attachments'

/** 名前が空のときの代わり。 */
const FALLBACK = { image: 'image', file: 'file' }

export function attachmentMarkdown(attachmentId: string, name: string, fileClass: FileClass): string {
  const node =
    fileClass === 'image'
      ? { type: 'image', attrs: { attachment: attachmentId, alt: name.replace(/\s+/g, ' ').trim() || FALLBACK.image } }
      : { type: 'file', attrs: { attachment: attachmentId, name: normalizeFileName(name) ?? FALLBACK.file } }
  return serializeMarkdown([node] as never).trim()
}
