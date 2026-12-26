// Word（.docx）の書き出し（T2b-10）。`docx`（MIT。NOTICE の 3 章）で、ブラウザーの中で作る（サーバーに送らない）。
//
// 形の対応:
//   題 → 「表題」の段落。タブが2つ以上なら、タブごとに改ページして「見出し 1」でタブ名。
//   見出し 1〜6 → Word の見出し 1〜6。段落、太字・斜体・取り消し線・コード（等幅の字と薄い地）・リンク（http・https・mailto
//   だけ。文書の中へのリンク `#…` は文字のまま）、改行。
//   箇条書き・番号つき（始めの番号と、a・A・i・I の形）・チェックリスト（☐・☑ の字）。入れ子は段を下げる。
//   引用 → 左に線と字下げ。コード → 等幅の字、薄い地、1行ずつ。区切り線 → 下の線。
//   表 → 表（見出しのセルは太字と薄い地。横・縦につないだセル）。画像 → 本文の幅に収めた画像（説明の文字つき）。
//   メンション → `@名前`（ID は書かない）、日付 → 見る人の言葉の日付。どちらも薄い地。
// 作った人の名前などの文書の情報は、空にする（ログインしている人の名前を、ファイルに残さない）。
import type { DocMark, DocNode } from '@app/editor'
import { galleryColumns, isSafeUrl } from '@app/editor'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  type ParagraphChild,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import {
  CELL_IMAGE_MAX,
  type ExportDoc,
  type ExportImage,
  type ExportLabels,
  calloutLabel,
  captionOf,
  chipText,
  fitOnPage,
} from './model'

/**
 * 日本語の字の書体。Word のファイルには、代わりの書体の並びを書けない（1つの名前だけ）。Windows と Office にある
 * 「Yu Gothic」と、Mac にある「Hiragino Sans」のうち、書き出した人の機械にある方を使う（開く人も同じ機械のことが多い）。
 * 無い機械では、開くアプリが代わりの書体を選ぶ。
 */
export function eastAsiaFont(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  return /Macintosh|Mac OS X|iPhone|iPad/.test(userAgent) ? 'Hiragino Sans' : 'Yu Gothic'
}
const fonts = (eastAsia: string) => ({
  FONT: { ascii: 'Arial', hAnsi: 'Arial', cs: 'Arial', eastAsia },
  MONO: { ascii: 'Courier New', hAnsi: 'Courier New', cs: 'Courier New', eastAsia },
})
let { FONT, MONO } = fonts(eastAsiaFont())
/** 本文の幅（twip。A4 の幅から左右の余白を引いた分）。 */
const TEXT_WIDTH = 11906 - 2 * 1134
const WASH = { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F1F1' } as const
const LINE = 'BFBFBF'
/** 1段の字下げ（twip。0.25 インチ）。 */
const STEP = 360

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const

const ORDER_FORMAT: Record<string, (typeof LevelFormat)[keyof typeof LevelFormat]> = {
  '1': LevelFormat.DECIMAL,
  a: LevelFormat.LOWER_LETTER,
  A: LevelFormat.UPPER_LETTER,
  i: LevelFormat.LOWER_ROMAN,
  I: LevelFormat.UPPER_ROMAN,
}
const BULLETS = ['•', '◦', '▪']

type Block = Paragraph | Table

/**
 * XML 1.0 に入れられない字（C0 の制御文字のうち、タブ・改行を除いたもの、U+FFFE・U+FFFF、相手の無いサロゲート）を落とす
 * （T2b-10 のレビュー1往復めの1）。部屋は本文の字の種類を見ないので、1字でも入ると Word が開けないファイルになる。
 */
export function xmlSafe(text: string): string {
  return text.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 入れられない字を落とすための式
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '',
  )
}

/** 文字の部品は、全部ここを通す（入れられない字を落とす）。 */
function textRun(options: ConstructorParameters<typeof TextRun>[0] & object): TextRun {
  const o = options as { text?: string }
  return new TextRun(typeof o.text === 'string' ? { ...options, text: xmlSafe(o.text) } : options)
}

interface Ctx {
  labels: ExportLabels
  images: ReadonlyMap<string, ExportImage>
  /** 引用の深さ（左の線と字下げ）。 */
  quote: number
  /** リストの深さ（項目の続きの段落の字下げ）。 */
  list: number
  /** 番号つきのリストの数（1つのリストを1つの続きの番号にする）。 */
  counter: { lists: number }
  /** 使った番号の決まり（reference → 決まり）。 */
  numbering: Map<string, { reference: string; levels: object[] }>
}

const hasMark = (marks: DocMark[] | undefined, type: string) => marks?.some((m) => m.type === type) ?? false
const linkOf = (marks: DocMark[] | undefined): string | null => {
  const href = marks?.find((m) => m.type === 'link')?.attrs?.href
  // 入れられない字を含む URL は、リンクにしない（字を落とすと、別の行き先になりうるので）。
  return typeof href === 'string' && isSafeUrl(href) && !href.trim().startsWith('#') && xmlSafe(href) === href
    ? href.trim()
    : null
}

function run(text: string, marks: DocMark[] | undefined, extra: { link?: boolean } = {}): TextRun {
  const code = hasMark(marks, 'code')
  return textRun({
    text,
    bold: hasMark(marks, 'bold') || undefined,
    italics: hasMark(marks, 'italic') || undefined,
    strike: hasMark(marks, 'strike') || undefined,
    ...(code ? { font: MONO, shading: WASH } : {}),
    ...(extra.link ? { color: '0B57D0', underline: {} } : {}),
  })
}

/** 行の中身（文字・改行・チップ）を、Word の行の部品に。同じリンクの続く文字は、1つのリンクにまとめる。 */
function inlines(nodes: readonly DocNode[] | undefined, ctx: Ctx): ParagraphChild[] {
  const out: ParagraphChild[] = []
  let link: { href: string; runs: TextRun[] } | null = null
  const flush = () => {
    if (link) out.push(new ExternalHyperlink({ link: link.href, children: link.runs }))
    link = null
  }
  for (const n of nodes ?? []) {
    if (n.type === 'text') {
      const href = linkOf(n.marks)
      if (href) {
        if (!link || link.href !== href) {
          flush()
          link = { href, runs: [] }
        }
        link.runs.push(run(n.text ?? '', n.marks, { link: true }))
        continue
      }
      flush()
      out.push(run(n.text ?? '', n.marks))
    } else if (n.type === 'hardBreak') {
      flush()
      out.push(textRun({ text: '', break: 1 }))
    } else if (n.type === 'mention' || n.type === 'date') {
      flush()
      const text = chipText(n, ctx.labels)
      if (text) out.push(textRun({ text, shading: WASH }))
    }
  }
  flush()
  return out
}

/** 引用の中なら、左の線と字下げ。 */
function quoteProps(ctx: Ctx, extraIndent = 0) {
  const left = ctx.quote * STEP + extraIndent
  return {
    ...(left > 0 ? { indent: { left } } : {}),
    ...(ctx.quote > 0 ? { border: { left: { style: BorderStyle.SINGLE, size: 12, color: LINE, space: 8 } } } : {}),
  }
}

function orderedRef(ctx: Ctx, start: number, style: string): string {
  const format = ORDER_FORMAT[style] ?? LevelFormat.DECIMAL
  const reference = `ol-${style}-${start}`
  if (!ctx.numbering.has(reference)) {
    ctx.numbering.set(reference, {
      reference,
      levels: Array.from({ length: 9 }, (_, level) => ({
        level,
        format,
        text: `%${level + 1}.`,
        start,
        alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: STEP * (level + 1) + 360, hanging: 360 } } },
      })),
    })
  }
  return reference
}

function bulletRef(ctx: Ctx): string {
  const reference = 'ul'
  if (!ctx.numbering.has(reference)) {
    ctx.numbering.set(reference, {
      reference,
      levels: Array.from({ length: 9 }, (_, level) => ({
        level,
        format: LevelFormat.BULLET,
        text: BULLETS[level % BULLETS.length],
        alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: STEP * (level + 1) + 360, hanging: 360 } } },
      })),
    })
  }
  return reference
}

function listBlocks(list: DocNode, ctx: Ctx): Block[] {
  const out: Block[] = []
  const level = Math.min(ctx.list, 8)
  const ordered = list.type === 'orderedList'
  const task = list.type === 'taskList'
  const reference = ordered
    ? orderedRef(ctx, Number(list.attrs?.start ?? 1) || 1, String(list.attrs?.type ?? '1'))
    : task
      ? null
      : bulletRef(ctx)
  const instance = ordered ? ++ctx.counter.lists : undefined
  for (const item of list.content ?? []) {
    const [first, ...rest] = item.content ?? []
    const inner: Ctx = { ...ctx, list: ctx.list + 1 }
    if (first?.type === 'paragraph') {
      const kids = inlines(first.content, ctx)
      if (task) {
        const box = item.attrs?.checked === true ? '☑' : '☐'
        out.push(
          new Paragraph({
            children: [textRun({ text: `${box} ` }), ...kids],
            ...quoteProps(ctx, STEP * level + STEP),
          }),
        )
      } else {
        out.push(
          new Paragraph({
            children: kids,
            numbering: { reference: reference!, level, ...(instance !== undefined ? { instance } : {}) },
            ...quoteProps(ctx),
          }),
        )
      }
    } else if (first) {
      rest.unshift(first)
    }
    for (const child of rest) {
      if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
        out.push(...listBlocks(child, inner))
      } else {
        out.push(...blocks([child], { ...inner, list: inner.list }, STEP * (level + 1) + 360))
      }
    }
  }
  return out
}

function tableBlock(table: DocNode, ctx: Ctx): Table {
  const rows = table.content ?? []
  const columns = Math.max(
    1,
    ...rows.map((r) => (r.content ?? []).reduce((sum, c) => sum + (Number(c.attrs?.colspan) || 1), 0)),
  )
  return new Table({
    width: { size: TEXT_WIDTH, type: WidthType.DXA },
    columnWidths: Array.from({ length: columns }, () => Math.floor(TEXT_WIDTH / columns)),
    rows: rows.map(
      (row) =>
        new TableRow({
          children: (row.content ?? []).map((cell) => {
            const header = cell.type === 'tableHeader'
            const align = cell.attrs?.align
            const paragraphs = (cell.content ?? []).flatMap((p) =>
              // セルの中の画像（TE-4）: 縦横 240px まで。
              p.type === 'image'
                ? imageBlock(p, ctx, 0, { width: CELL_IMAGE_MAX, height: CELL_IMAGE_MAX })
                : new Paragraph({
                  children: inlines(
                    p.content?.map((c) =>
                      header && c.type === 'text' ? { ...c, marks: [...(c.marks ?? []), { type: 'bold' }] } : c,
                    ),
                    ctx,
                  ),
                  ...(align === 'center'
                    ? { alignment: AlignmentType.CENTER }
                    : align === 'right'
                      ? { alignment: AlignmentType.RIGHT }
                      : {}),
                }),
            )
            return new TableCell({
              children: paragraphs.length ? paragraphs : [new Paragraph({})],
              columnSpan: Number(cell.attrs?.colspan) > 1 ? Number(cell.attrs?.colspan) : undefined,
              rowSpan: Number(cell.attrs?.rowspan) > 1 ? Number(cell.attrs?.rowspan) : undefined,
              width: {
                size: Math.floor(TEXT_WIDTH / columns) * Math.max(1, Number(cell.attrs?.colspan) || 1),
                type: WidthType.DXA,
              },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              ...(header ? { shading: WASH } : {}),
            })
          }),
        }),
    ),
  })
}

/** 画像の段落と、キャプションがあればその下の段落（TE-4。中央寄せの小さめの字）。`box` は収める大きさ（px）。 */
function imageBlock(
  node: DocNode,
  ctx: Ctx,
  indent: number,
  box: { width: number; height: number } = { width: 600, height: 820 },
): Paragraph[] {
  const id = String(node.attrs?.attachment ?? '').toLowerCase()
  const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : null
  const img = ctx.images.get(id)
  const caption = captionOf(node)
  const captionPara = caption
    ? [
        new Paragraph({
          children: [textRun({ text: caption, size: 18, color: '555555' })],
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 160 },
          ...quoteProps(ctx, indent),
        }),
      ]
    : []
  if (!img) {
    return [
      new Paragraph({
        children: [textRun({ text: ctx.labels.missingImage(alt), italics: true })],
        ...quoteProps(ctx, indent),
      }),
      ...captionPara,
    ]
  }
  const size = fitOnPage(img.width, img.height, box.width, box.height)
  const image = new Paragraph({
    children: [
      new ImageRun({
        type: img.type,
        data: img.bytes,
        transformation: size,
        altText: { name: xmlSafe(alt ?? ''), description: xmlSafe(alt ?? ''), title: xmlSafe(alt ?? '') },
      }),
    ],
    spacing: { before: 160, after: caption ? 40 : 160 },
    ...quoteProps(ctx, indent),
  })
  return [image, ...captionPara]
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } as const
const NO_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
} as const

/** 囲み（TE-4）: 1つのセルの表（線と薄い地）。種類の名前を太字で先頭に（地が出なくても、線と名前で分かる）。 */
function calloutBlock(node: DocNode, ctx: Ctx): Table {
  const { name } = calloutLabel(node, ctx.labels)
  const edge = { style: BorderStyle.SINGLE, size: 8, color: '555555' } as const
  const inner = blocks(node.content ?? [], { ...ctx, quote: 0 })
  return new Table({
    width: { size: TEXT_WIDTH, type: WidthType.DXA },
    columnWidths: [TEXT_WIDTH],
    rows: [
      new TableRow({
        children: [
          new TableCell({
            children: [new Paragraph({ children: [textRun({ text: name, bold: true })] }), ...inner],
            width: { size: TEXT_WIDTH, type: WidthType.DXA },
            margins: { top: 120, bottom: 120, left: 160, right: 160 },
            shading: WASH,
            borders: { top: edge, bottom: edge, left: edge, right: edge },
          }),
        ],
      }),
    ],
  })
}

/** 画像の横並び（TE-4）: 線の無い表。列の数で幅を分ける。空は何も、1枚はふつうの画像。 */
function galleryBlock(node: DocNode, ctx: Ctx, indent: number): Block[] {
  const images = (node.content ?? []).filter((c) => c.type === 'image')
  if (images.length === 0) return []
  if (images.length === 1) return imageBlock(images[0]!, ctx, indent)
  const cols = galleryColumns(node.attrs?.columns, images.length)
  const colWidth = Math.floor(TEXT_WIDTH / cols)
  // twip → px（96 dpi）は 15 で割る。セルの余白の分を引く。
  const box = { width: Math.max(16, Math.floor(colWidth / 15) - 16), height: 820 }
  const rows: TableRow[] = []
  for (let i = 0; i < images.length; i += cols) {
    const chunk = images.slice(i, i + cols)
    rows.push(
      new TableRow({
        children: Array.from(
          { length: cols },
          (_, j) =>
            new TableCell({
              children: chunk[j] ? imageBlock(chunk[j]!, { ...ctx, quote: 0 }, 0, box) : [new Paragraph({})],
              width: { size: colWidth, type: WidthType.DXA },
              margins: { top: 40, bottom: 40, left: 60, right: 60 },
            }),
        ),
      }),
    )
  }
  return [
    new Table({
      width: { size: TEXT_WIDTH, type: WidthType.DXA },
      columnWidths: Array.from({ length: cols }, () => colWidth),
      borders: NO_BORDERS,
      rows,
    }),
  ]
}

/** ブロックの並び → Word の段落と表。`indent` は、リストの項目の続きの字下げ（twip）。 */
function blocks(nodes: readonly DocNode[], ctx: Ctx, indent = 0): Block[] {
  const out: Block[] = []
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph':
        out.push(new Paragraph({ children: inlines(n.content, ctx), ...quoteProps(ctx, indent) }))
        break
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1))
        out.push(
          new Paragraph({
            heading: HEADINGS[level - 1],
            children: inlines(n.content, ctx),
            ...quoteProps(ctx, indent),
          }),
        )
        break
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        out.push(...listBlocks(n, ctx))
        break
      case 'blockquote':
        out.push(...blocks(n.content ?? [], { ...ctx, quote: ctx.quote + 1 }, indent))
        break
      case 'codeBlock': {
        const text = (n.content ?? []).map((c) => c.text ?? '').join('')
        for (const line of text.split('\n')) {
          out.push(
            new Paragraph({
              children: [textRun({ text: line, font: MONO, size: 19 })],
              shading: WASH,
              spacing: { before: 0, after: 0, line: 276 },
              ...quoteProps(ctx, indent),
            }),
          )
        }
        out.push(new Paragraph({ spacing: { before: 0, after: 0 } }))
        break
      }
      case 'horizontalRule':
        out.push(
          new Paragraph({
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: LINE, space: 1 } },
            ...quoteProps(ctx, indent),
          }),
        )
        break
      case 'table':
        out.push(tableBlock(n, ctx))
        break
      case 'image':
        out.push(...imageBlock(n, ctx, indent))
        break
      case 'callout':
        out.push(calloutBlock(n, ctx))
        break
      case 'gallery':
        out.push(...galleryBlock(n, ctx, indent))
        break
      default: {
        // 決まりに無い種類: 黙って消えないように、文字だけ。
        const text = textOfNode(n)
        if (text) out.push(new Paragraph({ children: [textRun({ text })], ...quoteProps(ctx, indent) }))
      }
    }
  }
  return separateTables(out)
}

/**
 * 表が続くときは、間に空の段落を入れる（囲み・並び・表は Word では表。続けて置くと、Word が1つの表につなげて見せる。
 * コードレビュー TE-4 の任意）。
 */
function separateTables(list: Block[]): Block[] {
  const out: Block[] = []
  for (const b of list) {
    if (b instanceof Table && out[out.length - 1] instanceof Table) out.push(new Paragraph({}))
    out.push(b)
  }
  return out
}

function textOfNode(n: DocNode): string {
  if (typeof n.text === 'string') return n.text
  return (n.content ?? []).map(textOfNode).join('')
}

/** Word のファイル（Blob）。 */
export async function docxBlob(
  doc: ExportDoc,
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
  options: { eastAsia?: string } = {},
): Promise<Blob> {
  ;({ FONT, MONO } = fonts(options.eastAsia ?? eastAsiaFont()))
  const ctx: Ctx = { labels, images, quote: 0, list: 0, counter: { lists: 0 }, numbering: new Map() }
  const many = doc.tabs.length > 1
  const children: Block[] = [new Paragraph({ heading: HeadingLevel.TITLE, children: [textRun({ text: doc.title })] })]
  doc.tabs.forEach((tab, i) => {
    if (many) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          pageBreakBefore: i > 0,
          children: [textRun({ text: tab.title })],
        }),
      )
    }
    children.push(...blocks(tab.nodes, ctx))
  })
  const heading = (size: number) => ({
    run: { font: FONT, size, bold: true, color: '111111' },
    paragraph: { spacing: { before: 280, after: 120 }, keepNext: true },
  })
  const document = new Document({
    title: xmlSafe(doc.title),
    creator: '',
    lastModifiedBy: '',
    description: '',
    styles: {
      default: {
        document: { run: { font: FONT, size: 22, color: '1A1A1A' }, paragraph: { spacing: { after: 120, line: 300 } } },
        title: { run: { font: FONT, size: 48, bold: true, color: '111111' }, paragraph: { spacing: { after: 240 } } },
        heading1: heading(36),
        heading2: heading(30),
        heading3: heading(26),
        heading4: heading(24),
        heading5: heading(22),
        heading6: heading(22),
      },
    },
    numbering: { config: [...ctx.numbering.values()] as never },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 },
          },
        },
        children,
      },
    ],
  })
  return Packer.toBlob(document)
}
