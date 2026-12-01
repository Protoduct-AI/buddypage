// 取り込みのテストの部品（T2b-11）: Word（.docx）と zip を、メモリーの中で作る（ディスクに書かない）。
import { zipSync } from 'fflate'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export interface DocxParts {
  /** `<w:body>` の中身。 */
  body: string
  /** word/_rels/document.xml.rels に足す `<Relationship …/>`。 */
  rels?: string
  /** そのほかのファイル（word/media/… など）。 */
  files?: Record<string, Uint8Array | string>
  /** [Content_Types].xml を入れない（壊れた Word）。 */
  noContentTypes?: boolean
}

const enc = (v: Uint8Array | string) => (typeof v === 'string' ? new TextEncoder().encode(v) : v)

export function makeDocx(parts: DocxParts): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '_rels/.rels': enc(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': enc(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${parts.body}</w:body></w:document>`,
    ),
    'word/_rels/document.xml.rels': enc(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${parts.rels ?? ''}</Relationships>`,
    ),
    // 表題と見出し 1 の書式（Word の見本と同じ名前）。
    'word/styles.xml': enc(
      `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    ),
  }
  if (!parts.noContentTypes) {
    files['[Content_Types].xml'] = enc(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    )
  }
  for (const [k, v] of Object.entries(parts.files ?? {})) files[k] = enc(v)
  return zipSync(files)
}

/** 段落（文字は XML に逃がす）。 */
export const para = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`

export const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** リンク（rels に `<Relationship Id=… TargetMode="External">` が要る）。 */
export const hyperlink = (relId: string, text: string) =>
  `<w:p><w:hyperlink r:id="${relId}"><w:r><w:t>${xml(text)}</w:t></w:r></w:hyperlink></w:p>`

export const linkRel = (relId: string, target: string) =>
  `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(target)}" TargetMode="External"/>`

export const imageRel = (relId: string, target: string, external = false) =>
  `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${xml(target)}"${external ? ' TargetMode="External"' : ''}/>`

/** 文の中の画像（`r:embed`。外のファイルなら `r:link`）。 */
export const picture = (relId: string, alt: string, link = false) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="p" descr="${xml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip ${link ? 'r:link' : 'r:embed'}="${relId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`

/** 1×1 の PNG。 */
export const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
)

/** 同じ PNG の data: URL。 */
export const PNG_DATA_URL = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`

/** File を作る（名前と中身）。 */
export const fileOf = (name: string, bytes: Uint8Array | string, type = '') =>
  new File([enc(bytes) as BlobPart], name, { type })
