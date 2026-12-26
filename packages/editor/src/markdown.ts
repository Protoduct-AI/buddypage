// Markdown と文書の中身の行き来。サーバーでも動く（DOM を使わない。部屋は workerd でこれを動かす）。
//
// 読むのは `marked`（MIT）の字句解析を使い、この形の節を直に組む。書くのは自前。@tiptap/markdown は使わない:
// 書き出しが「1. 文」の段落をリストに変え、太字と斜体の重なりを崩し、`---` を落とし、表のセルの改行を読み戻せない
// 形で書いたため（T2a-1 の結果の文書 3章）。
//
// Markdown で書けない書式の扱い（test/markdown-policy.test.ts で確かめる）:
//   - 改行: `\` ＋ 改行。ブロックの頭、書式の中、見出しの中と、段落の終わりに続く改行（後ろに文字が無いもの。全部を
//     同じ行に並べる。T2b-6）は `<br>`。表のセルの中は `<br/>`。
//   - 空の段落・見出し・引用・リストの項目: 中身を `<br>` だけにする。
//   - 表のセルの中の段落が2つ以上: `<br><br>` でつなぐ。
//   - 記号ではちょうど表せない太字・斜体・取り消し線: `<strong>`・`<em>`・`<del>`。
//     （書いた段落やセルは全部読み戻して確かめ、同じに戻らなければタグで書き直す。）タブを含むコード: `<code>`。
//   - Markdown に見える文字は逃がして、同じ文字に戻るようにする。端の空白とタブ: 文字参照（&#x20; など）。
//   - 失うもの（markdownLosses() で知らせる）: 1行目以外の見出しのセル（と1行目のふつうのセル）、結合したセル、
//     長さの違う行、列の幅、同じ列の中で違う寄せ方、変わった文字を含むコードの言語、インラインのコードの中の改行、
//     リストや引用の中のコードブロックのタブ、文字の中の "\n"（改行になる）、中身が改行1つだけの段落。
//   - 画像（添付だけ）: `![代替](attachment:ID)` の1行。代替の文字の改行は空白になる。
//   - ファイル（添付だけ。TD-2）: `[名前](attachment:ID)` の1行（段落の中身がそれ1つだけのとき、ファイルのブロック）。
//     文の中・ほかの文字と並んだ `[名前](attachment:…)` は、名前の文字だけを残す（inline_attachment_file_as_text）。
//     名前は1行の素の文字（書式は付けない。200 字まで）。題（`"…"`）は落とす（file_title_removed）。取り込み
//     （`imageAttachment` を渡す読み）は、ファイルを取り込まない（SPEC_files 3.2。前と同じく、ただのリンクとして読む）。
//   - チップ（T2b-7）: メンションは `@[名前](person:ID)`、日付は `@[2026-11-27](date:2026-11-27)`。読むときは ID と日付
//     だけを見る（`[…]` の名前は使わない。頭の `@` は無くても読む）。書くときの名前は、呼ぶ側が渡す（serializeMarkdown の
//     `personLabel`。文書は名前を持たない）。形の合わない ID・暦に無い日は、`[…]` の文字のまま残して chip_as_text で知らせる。
//   - 使えない書き方（脚注、折りたたみ、HTML、コールアウトなど）: 断らずに、文字として残すか落とし、ReadNote の種類と数で
//     知らせる（parseMarkdown の counts。SPEC v08 2d 章の B7）。
//   - 読むとき: 外の URL の画像は、代替の文字へのリンクにする（画像にしない）。HTML はただの文字のまま（書式にしない）。HTML のコメント（ID の印も）
//     は落とす。ソフトな改行は改行にする。CommonMark が記号のまま残す、日本語の約物の隣の `**「重要」**` のような強調は、
//     強調として読む。
import { Lexer, type Token, Tokenizer, type Tokens } from 'marked'
import { canonical, stripIds, textOf } from './model'
import type { DocMark, DocNode } from './types'
import { marker } from './ids'
import { MAX_DEPTH } from './validate'
import {
  ATTACHMENT_SCHEME,
  DATE_SCHEME,
  GALLERY_MAX_COLUMNS,
  galleryColumns,
  isAttachmentId,
  isCalloutKind,
  isChipDate,
  isPersonId,
  LANGUAGE_RE,
  MAX_ALT,
  MAX_CAPTION,
  MAX_GALLERY_IMAGES,
  normalizeCaption,
  normalizeFileName,
  PERSON_SCHEME,
} from './rules'

// ---------------------------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------------------------

export class MarkdownError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MarkdownError'
  }
}

/**
 * Markdown → いちばん上の階のブロック（正しい形の JSON。ID なし）。ID の印とほかの HTML のコメントは無視する
 * （ID はサーバーだけが決める）。結果が決まりに合わなければ MarkdownError を投げる（起きないはず）。
 */
export function parseMarkdown(
  markdown: string,
  notes?: ReadNote[],
  counts?: ReadNoteCounts,
  options: ParseOptions = {},
): DocNode[] {
  readNotes = notes ?? null
  readCounts = counts ?? null
  readImage = options.imageAttachment ?? null
  try {
    return parseInner(markdown)
  } finally {
    readNotes = null
    readCounts = null
    readImage = null
  }
}

export interface ParseOptions {
  /**
   * `attachment:` でない画像の URL（ファイルの中の道、`data:` など）を、添付の ID に読み替える（T2b-11 の取り込みだけが
   * 渡す。画面の中で、画像を添付に上げる前の仮の ID を返す）。null を返せば、いつもどおり（外の URL はリンクにする）。
   * 部屋とエンジンは渡さない（決まりは変わらない）。これを渡した読み（取り込み）は、`[名前](attachment:ID)` をファイルの
   * ブロックにせず、前と同じくリンクとして読む（取り込みはファイルを取り込まない。SPEC_files 3.2）。
   */
  imageAttachment?(href: string): string | null
}

let readImage: ((href: string) => string | null) | null = null

/**
 * 読むときに、黙って形を変えたもの・文書で使えない書き方（呼ぶ側がエージェントに知らせるため。SPEC v08 2d 章の B7:
 * 黙って文字にしない。断らずに、種類と数を答えに入れる）。決まりの中身（何を許すか）は変えない。
 * - outside_image_as_link: 外の URL の画像を、代替の文字へのリンクにした。
 * - inline_attachment_image_as_text: 文の中・リンクの中の添付の画像を、代替の文字にした（TE-1 から: 文字と混ざった画像だけ。
 *   表のセルの中と、画像だけの段落の画像は、画像になるので出さない）。
 * - html_as_text: HTML を文字のまま残した（ブロックの HTML と、文の中の知らないタグ）。書式として読むタグ
 *   （<b>・<strong>・<i>・<em>・<s>・<del>・<code>・<br>）には出さない（形は変えていないため）。
 * - details_as_text: 折りたたみ（`<details>`・`<summary>`）を文字のまま残した（数は `<details>` の数）。
 * - footnote_as_text: 脚注（`[^1]` と `[^1]: 説明`）を文字のまま残した（数は書いた所の数。参照と説明の両方）。
 * - callout_as_quote: 5種（NOTE・TIP・IMPORTANT・WARNING・CAUTION）のほかの印（`> [!FOO]`）の引用を、ふつうの引用として
 *   読んだ（印は文字になる）。5種の印は囲み（`callout`。TE-1）になるので出さない。
 * - front_matter_as_text: 頭の `---` で囲んだ前付け（YAML）を、区切り線と文字として読んだ。
 * - math_as_text: 数式の塊（`$$`）を文字のまま残した。
 * - table_of_contents_as_text: 目次の印（`[TOC]`・`[[TOC]]`）を文字のまま残した。
 * - html_comment_removed: HTML のコメントを落とした（ブロックの ID の印と、中身の無い `<!-- -->` は数えない）。
 * - link_definition_removed: 使われていないリンクの定義（`[名前]: URL`）を落とした（使われた定義は、リンクになる）。
 * - code_language_removed: コードの塊の言語の名前を、決まりに合わないので落とした・頭の語だけにした。
 * - image_title_removed: 画像の題を落とした。TE-1 から、添付の画像の題（`![代替](attachment:ID "題")`）はキャプションに
 *   なるので出さない（名前は残す）。
 * - chip_as_text: `person:`・`date:` のチップの形だが、ID の形が合わない・暦に無い日なので、`[…]` の文字のまま残した。
 * - inline_attachment_file_as_text: 文の中・ほかの文字と並んだファイル（`[名前](attachment:ID)`）と、ID の形が合わない
 *   `attachment:` のリンクを、名前の文字にした（TD-2。ファイルのブロックは、段落にそれ1つだけのとき）。
 * - file_title_removed: ファイルの題（`[名前](attachment:ID "題")` の "題"）を落とした（ファイルは名前だけを持つ）。
 * - image_caption_truncated: 画像のキャプション（添付の画像の題）が 500 字を越えたので、切った（TE-1）。
 * - gallery_reflowed: 画像の横並びの列の数を 6 に直した、または 24 枚ごとの並びに分けた（TE-1）。
 */
export const READ_NOTES = [
  'outside_image_as_link',
  'inline_attachment_image_as_text',
  'html_as_text',
  'details_as_text',
  'footnote_as_text',
  'callout_as_quote',
  'front_matter_as_text',
  'math_as_text',
  'table_of_contents_as_text',
  'html_comment_removed',
  'link_definition_removed',
  'code_language_removed',
  'image_title_removed',
  'chip_as_text',
  'inline_attachment_file_as_text',
  'file_title_removed',
  'image_caption_truncated',
  'gallery_reflowed',
] as const
export type ReadNote = (typeof READ_NOTES)[number]

/** 知らせの種類ごとの数（読むたびに足す）。 */
export type ReadNoteCounts = Partial<Record<ReadNote, number>>

let readNotes: ReadNote[] | null = null
let readCounts: ReadNoteCounts | null = null
const note = (n: ReadNote, count = 1) => {
  if (count <= 0) return
  if (readNotes && !readNotes.includes(n)) readNotes.push(n)
  if (readCounts) readCounts[n] = (readCounts[n] ?? 0) + count
}

/**
 * 脚注の説明（`[^1]: 説明`）は、リンクの定義として読ませない（読ませると、本文の `[^1]` が、説明の文を URL とする
 * リンクになり、危ないリンクとして断られていた）。ふつうの段落の文字として読む。
 */
class DocTokenizer extends Tokenizer {
  override def(src: string): Tokens.Def | undefined {
    if (/^ {0,3}\[\^/.test(src)) return undefined
    return super.def(src)
  }
}

/** 脚注の印（`[^名前]`）。逃がしていない文字の中だけで数える。 */
const FOOTNOTE = /\[\^[^\]\s]+\]/g
/** 囲みの印（引用の最初の行）。5種だけ。大文字と小文字は分けない。印の後の同じ行の文字は、最初の段落になる。 */
// 印の直後が `(`・`[`・`:` なら、リンクかリンクの定義（`[!NOTE](https://…)`・`[!NOTE][名前]`・`[!NOTE]: …`）なので囲みに
// しない（コードレビュー TE-1 の④）。
const CALLOUT = /^[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?![([:])[ \t]*/i
/** 5種のほかの印（`[!FOO]`）。ふつうの引用として読み、callout_as_quote で知らせる。 */
const OTHER_ALERT = /^[ \t]*\[![A-Za-z]+\](?![([:])/
const TOC = /^\[{1,2}_?toc_?\]{1,2}$/i
const FRONT_MATTER = /^---[ \t]*\n(?![ \t]*\n)(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\n|$)/
/** 落としても数えないコメント: ブロックの ID の印と、書き手がリストの間に置く `<!-- -->`。 */
const QUIET_COMMENT = /^<!--\s*(?:b:[^\s>]*\s*)?-->$/

const labelKey = (label: string) => label.trim().toLowerCase().replace(/\s+/g, ' ')

type LinkDefs = Lexer['tokens']['links']

/** 外の Markdown のリンクの定義（囲みの中を読み直すときに渡す）。 */
let outerLinks: LinkDefs | null = null

/** ブロックを字句に分ける（囲みの中身を、印を除いて読み直すとき。外のリンクの定義も使う）。 */
function lexBlocks(source: string): Token[] {
  const lexer = new Lexer({ gfm: true, tokenizer: new DocTokenizer() })
  if (outerLinks) Object.assign(lexer.tokens.links, outerLinks)
  return lexer.lex(source)
}

/**
 * 字の中の入れ子の深さの見積もりが `limit` を越えるか: 行の頭の入れ物の印（引用の `>` は1、リストの印は2）を行ごとに数える。
 * コードの塊の中の行も数えるので、多めに出ることがある（読み直すかどうかを決めるだけに使う）。
 */
function deeperThan(text: string, limit: number): boolean {
  let start = 0
  while (start <= text.length) {
    const end = text.indexOf('\n', start)
    const line = text.slice(start, end === -1 ? text.length : end)
    const prefix = /^(?:[ \t]*(?:>|[-+*](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)))*/.exec(line)![0]
    let depth = 0
    for (const m of prefix.matchAll(/>|[-+*]|\d{1,9}[.)]/g)) depth += m[0] === '>' ? 1 : 2
    // 越えた所で止める（深い入れ子で、階ごとに全部の行を見ないため）。
    if (depth > limit) return true
    if (end === -1) break
    start = end + 1
  }
  return false
}

/** 囲みの中身を読み直してよい、残りの字数（parseInner が入力の字数＋2万字で始める）。 */
let relexBudget = 0
/** 直前の読みで、囲みの中身として読み直した字数の合計（上限が効いているかをテストで確かめるため）。 */
let relexed = 0

/** テスト用: 直前の parseMarkdown・readMarkdown で、囲みの中身として読み直した字数。 */
export function lastRelexedChars(): number {
  return relexed
}

function parseInner(markdown: string): DocNode[] {
  const source = markdown.replace(/\r\n?/g, '\n')
  relexBudget = source.length + 20_000
  relexed = 0
  const tokens = new Lexer({ gfm: true, tokenizer: new DocTokenizer() }).lex(source)
  outerLinks = (tokens as Token[] & { links?: LinkDefs }).links ?? null
  if (tokens[0]?.type === 'hr' && FRONT_MATTER.test(source)) note('front_matter_as_text')
  if (readCounts || readNotes) unusedDefinitions(tokens)
  details.opens = 0
  details.any = false
  let blocks: DocNode[]
  try {
    blocks = readBlocks(tokens)
  } finally {
    outerLinks = null
  }
  if (details.any) note('details_as_text', Math.max(1, details.opens))
  try {
    return canonical(blocks)
  } catch (err) {
    throw new MarkdownError(`Markdown did not make a valid document: ${String(err).slice(0, 200)}`)
  }
}

/** どこからも使われていないリンクの定義を数える（使われた定義は、リンクとして中身に残る）。 */
function unusedDefinitions(tokens: Token[]): void {
  const defined: string[] = []
  const used = new Set<string>()
  const walk = (list: Token[] | undefined): void => {
    for (const t of list ?? []) {
      if (t.type === 'def') defined.push(labelKey((t as Tokens.Def).tag))
      if (t.type === 'link' || t.type === 'image') {
        // 参照の形: [文][名前]・[名前][]・[名前]（中の形 `(…)` で終わらない）。
        const raw = t.raw.replace(/^!/, '')
        if (raw.startsWith('[') && !raw.endsWith(')')) {
          const full = /\]\[([^\]]*)\]$/.exec(raw)
          const label = full?.[1] ? full[1] : (/^\[((?:\\.|[^\]\\])*)\]/.exec(raw)?.[1] ?? '')
          used.add(labelKey(label))
        }
      }
      const any = t as {
        tokens?: Token[]
        items?: Token[]
        header?: { tokens: Token[] }[]
        rows?: { tokens: Token[] }[][]
      }
      walk(any.tokens)
      walk(any.items)
      for (const c of any.header ?? []) walk(c.tokens)
      for (const r of any.rows ?? []) for (const c of r) walk(c.tokens)
    }
  }
  walk(tokens)
  note('link_definition_removed', defined.filter((d) => !used.has(d)).length)
}

function readBlocks(tokens: Token[]): DocNode[] {
  const out: DocNode[] = []
  for (const t of tokens) out.push(...readBlock(t))
  return out
}

/** 中身が `<br>` 1つだけの文字のブロックは空（書き手が空のブロックをそう書く）。 */
const onlyBreak = (content: DocNode[]): DocNode[] =>
  content.length === 1 && content[0]!.type === 'hardBreak' ? [] : content

const p = (content: DocNode[]): DocNode => {
  const c = onlyBreak(content)
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' }
}

function readBlock(t: Token): DocNode[] {
  switch (t.type) {
    case 'space':
    case 'def':
    case 'checkbox':
      return []
    case 'paragraph': {
      const raw = (t as Tokens.Paragraph).text.trim()
      if (TOC.test(raw)) note('table_of_contents_as_text')
      if (raw.startsWith('$$')) note('math_as_text')
      const tokens = (t as Tokens.Paragraph).tokens
      const images = imageParagraph(tokens)
      if (images) return images
      const file = attachmentFile(tokens)
      return file ? [file] : [p(readInline(tokens))]
    }
    case 'text': {
      const tt = t as Tokens.Text
      return [p(tt.tokens ? readInline(tt.tokens) : textNodes(decodeEntities(tt.text), []))]
    }
    case 'heading': {
      const h = t as Tokens.Heading
      const content = onlyBreak(readInline(h.tokens))
      return [
        {
          type: 'heading',
          attrs: { level: Math.min(6, Math.max(1, h.depth)) },
          ...(content.length ? { content } : {}),
        },
      ]
    }
    case 'code': {
      const c = t as Tokens.Code
      const language = safeLanguage(c.lang)
      if (typeof c.lang === 'string' && c.lang.trim() !== '' && language !== c.lang.trim())
        note('code_language_removed')
      return [
        { type: 'codeBlock', attrs: { language }, ...(c.text ? { content: [{ type: 'text', text: c.text }] } : {}) },
      ]
    }
    case 'blockquote': {
      const bq = t as Tokens.Blockquote
      // 囲み（TE-1）: 最初の行が 5種の印。印を除いた中身を読み直す（外の読みと同じ形にするため、頭から読み直す）。
      // ただし、中身の入れ子が決まりの深さ（MAX_DEPTH）を越えるときは読み直さない: 階ごとに中身を全部読み直すと、深い
      // 入れ子で時間が深さの3乗で延びる（深さ 400 で 134 秒。コードレビュー TE-1 の③）。越える文書はどのみち決まりで
      // 断られるので、そのときは字句に分けたものから印だけを除く（読み直しと、まれに形が違うことがある）。読み直す字の合計にも
      // 上限（入力と同じ字数＋2万字。ほぼ1回ぶんの読み直し）を置く: 上限の深さの中でも、長い続きの行を持つ囲みを何段も重ねると、段ごとに全部を読み直すため
      // （コードレビュー TE-1 の任意(2)。31 段 × 19 万字で 3.4 秒）。
      const callout = CALLOUT.exec(bq.text)
      if (callout) {
        const kind = callout[1]!.toLowerCase()
        let children: DocNode[] = []
        if (!isCalloutKind(kind)) children = []
        else if (relexBudget >= bq.text.length && !deeperThan(bq.text, MAX_DEPTH)) {
          relexBudget -= bq.text.length
          relexed += bq.text.length
          children = readBlocks(lexBlocks(bq.text.slice(callout[0].length)))
        } else {
          const first = bq.tokens[0]
          const lead = first ? CALLOUT.exec(first.raw) : null
          const rest = first && lead ? first.raw.slice(lead[0].length) : ''
          children = [
            ...(rest.trim() === '' ? [] : readBlocks(lexBlocks(rest))),
            ...readBlocks(first && lead ? bq.tokens.slice(1) : bq.tokens),
          ]
        }
        return [{ type: 'callout', attrs: { kind }, content: children.length ? children : [p([])] }]
      }
      if (OTHER_ALERT.test(bq.text)) note('callout_as_quote')
      const children = readBlocks(bq.tokens)
      return [{ type: 'blockquote', content: children.length ? children : [p([])] }]
    }
    case 'hr':
      return [{ type: 'horizontalRule' }]
    case 'list':
      return readList(t as Tokens.List)
    case 'table':
      return [readTable(t as Tokens.Table)]
    case 'html':
      return readHtmlBlock((t as Tokens.HTML).text)
    default: {
      // そのほか（知らない拡張）は、ただの文字として残す。
      const raw = (t as { raw?: string }).raw ?? ''
      return raw.trim() ? [p(textNodes(raw.trim(), []))] : []
    }
  }
}

/**
 * 段落の中身が、添付を指す画像だけなら、画像のブロックにする（`![代替](attachment:ID "キャプション")`）。TE-1 から:
 *   - 1枚なら画像1つ。
 *   - 1行目に2枚以上あれば、画像の横並び（`gallery`）。列の数は1行目の枚数（6 を越えたら 6）。24 枚ごとに分ける。
 *   - 1行目が1枚で、行を変えて続くなら、1枚ずつの画像。
 * 画像でない物（文字・外の URL の画像）が混ざっていれば null（ふつうの段落として読む）。
 */
function imageParagraph(tokens: Token[] | undefined): DocNode[] | null {
  const rows: Tokens.Image[][] = [[]]
  for (const t of tokens ?? []) {
    if (t.type === 'text' && (t as Tokens.Text).text.trim() === '') {
      if ((t as Tokens.Text).text.includes('\n')) rows.push([])
      continue
    }
    if (t.type === 'br') {
      rows.push([])
      continue
    }
    if (t.type !== 'image') return null
    rows[rows.length - 1]!.push(t as Tokens.Image)
  }
  const lines = rows.filter((r) => r.length > 0)
  const all = lines.flat()
  if (all.length === 0) return null
  // 先に全部が添付の画像かを見る（知らせは、画像にすると決めた後に出す）。
  if (!all.every((img) => attachmentOf(img) !== null)) return null
  const images = all.map((img) => attachmentImageNode(img)!)
  if (images.length === 1 || lines[0]!.length === 1) return images
  const columns = Math.min(lines[0]!.length, GALLERY_MAX_COLUMNS)
  // 1つの段落で1回（列を直した・分けた）。
  if (lines[0]!.length > GALLERY_MAX_COLUMNS || images.length > MAX_GALLERY_IMAGES) note('gallery_reflowed')
  const out: DocNode[] = []
  for (let i = 0; i < images.length; i += MAX_GALLERY_IMAGES) {
    const part = images.slice(i, i + MAX_GALLERY_IMAGES)
    out.push(part.length === 1 ? part[0]! : { type: 'gallery', attrs: { columns }, content: part })
  }
  return out
}

/** 添付を指す画像の、添付の ID（小文字）。指さなければ null。 */
function attachmentOf(img: Tokens.Image): string | null {
  const href = decodeEntities(img.href)
  const mapped = href.startsWith(ATTACHMENT_SCHEME) ? null : (readImage?.(href) ?? null)
  if (!href.startsWith(ATTACHMENT_SCHEME) && mapped === null) return null
  // 添付の ID は小文字で作る。大文字で書かれても同じ ID として読む（黙って文字に変えない。レビュー2回目の指摘）。
  const attachment = (mapped ?? href.slice(ATTACHMENT_SCHEME.length)).toLowerCase()
  return isAttachmentId(attachment) ? attachment : null
}

/** 添付を指す画像1つ → 画像の節。題はキャプション（TE-1。500 字を越えたら切って知らせる）。 */
function attachmentImageNode(img: Tokens.Image): DocNode | null {
  const attachment = attachmentOf(img)
  if (attachment === null) return null
  // 代替の文字は、逃がしと文字参照を戻した素の文字（書式は付けない）。
  const alt = altText(readInline(img.tokens))
  const title = img.title ? decodeEntities(img.title) : ''
  const caption = normalizeCaption(title)
  if (caption !== null && [...title.replace(/\s+/g, ' ').trim()].length > MAX_CAPTION) note('image_caption_truncated')
  return { type: 'image', attrs: caption === null ? { attachment, alt } : { attachment, alt, caption } }
}

/**
 * 段落の中身が、添付を指すリンク1つだけなら、ファイルのブロックにする（`[名前](attachment:ID)`。TD-2）。
 * 取り込み（`imageAttachment` を渡す読み）では作らない。ID の形が合わなければ null（文の中と同じく、名前の文字になる）。
 */
function attachmentFile(tokens: Token[] | undefined): DocNode | null {
  if (readImage !== null) return null
  const real = (tokens ?? []).filter((t) => !(t.type === 'text' && (t as Tokens.Text).text.trim() === ''))
  if (real.length !== 1 || real[0]!.type !== 'link') return null
  const link = real[0] as Tokens.Link
  const href = decodeEntities(link.href)
  if (!href.startsWith(ATTACHMENT_SCHEME)) return null
  // 添付の ID は小文字で作る。大文字で書かれても同じ ID として読む（画像と同じ）。
  const attachment = href.slice(ATTACHMENT_SCHEME.length).toLowerCase()
  if (!isAttachmentId(attachment)) return null
  // 名前は、逃がしと文字参照を戻した素の文字（書式は付けない）。名前の中身は知らせない（書き手は名前の角括弧を文字参照で
  // 書くので、戻した字の `[^1]` などを脚注と数えてしまう。名前は、どのみち1行の素の文字になる）。
  const [savedNotes, savedCounts] = [readNotes, readCounts]
  readNotes = null
  readCounts = null
  let name: string | null
  try {
    name = normalizeFileName(plainText(readInline(link.tokens)))
  } finally {
    readNotes = savedNotes
    readCounts = savedCounts
  }
  if (link.title) note('file_title_removed')
  return { type: 'file', attrs: { attachment, name } }
}

/** 行の中の節の素の文字（改行は空白。チップは字を持たない）。 */
function plainText(nodes: DocNode[]): string {
  return nodes.map((n) => (n.type === 'hardBreak' ? ' ' : (n.text ?? ''))).join('')
}

/** 代替の文字の決まり: 1行の素の文字。空白は1つにまとめ、前後は削る。空なら null。 */
export function normalizeAlt(alt: unknown): string | null {
  if (typeof alt !== 'string') return null
  const one = alt.replace(/\s+/g, ' ').trim().slice(0, MAX_ALT)
  return one === '' ? null : one
}

function altText(nodes: DocNode[]): string | null {
  return normalizeAlt(nodes.map((n) => (n.type === 'hardBreak' ? ' ' : (n.text ?? ''))).join(''))
}

function readHtmlBlock(html: string): DocNode[] {
  const trimmed = html.trim()
  if (trimmed === '') return []
  if (/^<!--[\s\S]*-->$/.test(trimmed) && !/-->[\s\S]*<!--/.test(trimmed)) {
    // comments, including our ID markers
    if (!QUIET_COMMENT.test(trimmed)) note('html_comment_removed')
    return []
  }
  if (/^<br\s*\/?>$/i.test(trimmed)) return [p([])] // an empty paragraph
  // ほかの HTML は文字のまま。書式にはしない。
  htmlNote(trimmed)
  const comments = trimmed.match(/<!--[\s\S]*?-->/g) ?? []
  note('html_comment_removed', comments.filter((c) => !QUIET_COMMENT.test(c)).length)
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '').trim()
  return withoutComments ? [p(textNodes(withoutComments, []))] : []
}

/** 文字のまま残す HTML の知らせ。折りたたみ（`<details>`・`<summary>`）は、別の種類で、`<details>` の数を数える。 */
function htmlNote(html: string): void {
  if (/<\/?(?:details|summary)\b/i.test(html)) {
    // 閉じのタグや `<summary>` だけの所は数えない（開きで数える）。開きが1つも無くても、種類は出す（parseInner の終わり）。
    details.opens += (html.match(/<details\b/gi) ?? []).length
    details.any = true
    return
  }
  note('html_as_text')
}

/** 1回の読みで見た折りたたみのタグ（parseInner が始めに戻し、終わりに知らせる）。 */
const details = { opens: 0, any: false }

function readList(list: Tokens.List): DocNode[] {
  // GFM は1つのリストにチェックの項目とふつうの項目を混ぜられる。こちらのリストは1種類ずつなので、続きごとに分ける。
  const out: DocNode[] = []
  let run: { task: boolean; items: DocNode[] } | null = null
  const start = typeof list.start === 'number' ? list.start : 1
  let index = 0
  const flush = () => {
    if (!run) return
    if (run.task) out.push({ type: 'taskList', content: run.items })
    else if (list.ordered)
      out.push({ type: 'orderedList', attrs: { start: start + index - run.items.length }, content: run.items })
    else out.push({ type: 'bulletList', content: run.items })
    run = null
  }
  for (const item of list.items) {
    const task = item.task === true
    if (run && run.task !== task) flush()
    if (!run) run = { task, items: [] }
    let content = readBlocks(item.tokens)
    // リストの項目は段落から始まること。
    if (content.length === 0 || content[0]!.type !== 'paragraph') content = [p([]), ...content]
    run.items.push(
      task ? { type: 'taskItem', attrs: { checked: item.checked === true }, content } : { type: 'listItem', content },
    )
    index++
  }
  flush()
  return out
}

function readTable(table: Tokens.Table): DocNode {
  const align = table.align.map((a) => (a === 'left' || a === 'right' || a === 'center' ? a : null))
  const cell = (c: Tokens.TableCell, type: 'tableHeader' | 'tableCell', col: number): DocNode => ({
    type,
    attrs: align[col] ? { align: align[col] } : {},
    content: cellBlocks(splitCellParagraphs(readCellInline(c.tokens))),
  })
  const rows: DocNode[] = [{ type: 'tableRow', content: table.header.map((c, i) => cell(c, 'tableHeader', i)) }]
  for (const r of table.rows) rows.push({ type: 'tableRow', content: r.map((c, i) => cell(c, 'tableCell', i)) })
  return { type: 'table', content: rows }
}

/** 表のセルの中を読んでいる間（添付の画像を、文字にせず画像の節にする。TE-1）。 */
let inCell = false

function readCellInline(tokens: Token[] | undefined): DocNode[] {
  inCell = true
  try {
    return readInline(tokens)
  } finally {
    inCell = false
  }
}

/**
 * セルの段落の中の画像（読むときに行の中に置いた画像の節）を、段落の外に出す: 前の文字は段落、画像は画像、後の文字は
 * 段落（TE-1）。画像の隣の改行は落とす。空になった段落は作らない（セルが空なら、空の段落1つ）。
 */
function cellBlocks(paras: DocNode[]): DocNode[] {
  const out: DocNode[] = []
  for (const para of paras) {
    const content = para.content ?? []
    if (!content.some((n) => n.type === 'image')) {
      out.push(para)
      continue
    }
    let run: DocNode[] = []
    const flush = () => {
      while (run[0]?.type === 'hardBreak') run.shift()
      while (run[run.length - 1]?.type === 'hardBreak') run.pop()
      if (run.length) out.push(p(run))
      run = []
    }
    for (const n of content) {
      if (n.type === 'image') {
        flush()
        out.push(n)
      } else run.push(n)
    }
    flush()
  }
  return out.length ? out : [p([])]
}

/** セルの中では、続いた改行2つ（`<br><br>`）が段落の区切り。 */
function splitCellParagraphs(inline: DocNode[]): DocNode[] {
  const paras: DocNode[][] = [[]]
  for (let i = 0; i < inline.length; i++) {
    const n = inline[i]!
    if (plainBr.has(n) && plainBr.has(inline[i + 1]!)) {
      paras.push([])
      i++
      continue
    }
    paras[paras.length - 1]!.push(n)
  }
  return paras.map((c) => p(c))
}

// ---- 行の中 ----------------------------------------------------------------------------------------------------

/** `br` の段は、改行かチップ（`chip`。書式を持たず、強調の組を区切る点で改行と同じに扱う）。 */
type Seg =
  | { br: true; slash?: boolean; chip?: DocNode }
  | { br?: false; text: string; marks: DocMark[]; plain: boolean }

/**
 * `<br>`（`<br/>` ではない）から読んだ改行。セルの中では、これが2つ続くと段落の区切り。書き手はセルの中の改行を
 * `<br/>` で書くので、2つは混ざらない。
 */
const plainBr = new WeakSet<DocNode>()

const TAG_MARK: Record<string, string> = {
  strong: 'bold',
  b: 'bold',
  em: 'italic',
  i: 'italic',
  del: 'strike',
  s: 'strike',
  code: 'code',
}

interface InlineState {
  /** 行の中の HTML のタグ（<strong> … </strong>）で開いて、まだ閉じていない書式。 */
  html: DocMark[]
}

function readInline(tokens: Token[] | undefined): DocNode[] {
  const segs: Seg[] = []
  const state: InlineState = { html: [] }
  walkInline(tokens ?? [], [], segs, state)
  return segsToNodes(cjkEmphasis(segs))
}

function addMark(marks: DocMark[], mark: DocMark): DocMark[] {
  return marks.some((m) => m.type === mark.type) ? marks : [...marks, mark]
}

function walkInline(tokens: Token[], marks: DocMark[], out: Seg[], state: InlineState): void {
  const effective = () => state.html.reduce(addMark, marks)
  for (const t of tokens) {
    switch (t.type) {
      case 'text': {
        const tt = t as Tokens.Text
        if (tt.tokens?.length) walkInline(tt.tokens, marks, out, state)
        else pushText(out, decodeEntities(tt.text), effective(), true)
        break
      }
      case 'escape':
        pushText(out, (t as Tokens.Escape).text, effective(), false)
        break
      case 'strong':
        walkInline((t as Tokens.Strong).tokens, addMark(marks, { type: 'bold' }), out, state)
        break
      case 'em':
        walkInline((t as Tokens.Em).tokens, addMark(marks, { type: 'italic' }), out, state)
        break
      case 'del':
        walkInline((t as Tokens.Del).tokens, addMark(marks, { type: 'strike' }), out, state)
        break
      case 'codespan':
        pushText(out, (t as Tokens.Codespan).text, addMark(effective(), { type: 'code' }), false)
        break
      case 'br':
        out.push({ br: true })
        break
      case 'link': {
        const l = t as Tokens.Link
        const chipHref = decodeEntities(l.href)
        if (chipHref.startsWith(PERSON_SCHEME) || chipHref.startsWith(DATE_SCHEME)) {
          readChip(chipHref, l, effective(), out)
          break
        }
        // ファイルのブロックになるのは、段落にそれだけがある `[名前](attachment:ID)`（attachmentFile）。ここに来るのは、
        // 文の中のものと、ID の形が合わないもの: 名前の文字だけを残す（attachment: はリンクにできないため。画像と同じ）。
        // 取り込みでは、前と同じくリンクのまま（取り込みの検査が数えて落とす）。
        if (readImage === null && chipHref.startsWith(ATTACHMENT_SCHEME)) {
          note('inline_attachment_file_as_text')
          pushText(out, plainText(readInline(l.tokens)).replace(/\s+/g, ' ').trim(), effective(), false)
          break
        }
        const link: DocMark = {
          type: 'link',
          attrs: { href: decodeEntities(l.href), title: l.title ? decodeEntities(l.title) : null },
        }
        walkInline(
          l.tokens,
          addMark(
            marks.filter((m) => m.type !== 'link'),
            link,
          ),
          out,
          state,
        )
        break
      }
      case 'image': {
        // 画像のブロックになるのは、段落にそれだけがある添付の画像（attachmentImage）。ここに来るのは、文の中の画像と
        // 外の URL の画像: 外の URL は画像にせず（決まり）、代替の文字を、その URL へのリンクにする。
        // 文の中の添付の画像は、代替の文字だけを残す（attachment: はリンクにできないため）。
        const img = t as Tokens.Image
        const href = decodeEntities(img.href)
        // 表のセルの中の添付の画像は、画像の節にする（TE-1。セルを読み終えた後に、段落の外へ出す: cellBlocks）。
        if (inCell && attachmentOf(img) !== null) {
          out.push({ br: true, chip: attachmentImageNode(img)! })
          break
        }
        if (href.startsWith(ATTACHMENT_SCHEME) || (readImage !== null && readImage(href) !== null)) {
          note('inline_attachment_image_as_text')
          pushText(out, decodeEntities(img.text ?? '').trim(), effective(), false)
          break
        }
        note('outside_image_as_link')
        const link: DocMark = {
          type: 'link',
          attrs: { href: decodeEntities(img.href), title: img.title ? decodeEntities(img.title) : null },
        }
        const alt = decodeEntities(img.text ?? '').trim()
        pushText(
          out,
          alt || decodeEntities(img.href),
          addMark(
            effective().filter((m) => m.type !== 'link'),
            link,
          ),
          false,
        )
        break
      }
      case 'html':
        readInlineHtml((t as Tokens.HTML).text, marks, out, state)
        break
      case 'checkbox':
        break
      default: {
        const anyT = t as { tokens?: Token[]; text?: string; raw?: string }
        if (anyT.tokens) walkInline(anyT.tokens, marks, out, state)
        else pushText(out, anyT.text ?? anyT.raw ?? '', effective(), false)
      }
    }
  }
}

/**
 * チップ（`@[名前](person:ID)`・`@[日付](date:日付)`）。直前の文字の終わりの `@` は、チップの印として外す。名前の部分は
 * 使わない（ID だけが正）。形が合わなければ、`[…]` の文字のまま残す（頭の `@` も残す）。
 */
function readChip(href: string, l: Tokens.Link, marks: DocMark[], out: Seg[]): void {
  const value = href.startsWith(PERSON_SCHEME) ? href.slice(PERSON_SCHEME.length) : href.slice(DATE_SCHEME.length)
  const chip: DocNode | null = href.startsWith(PERSON_SCHEME)
    ? isPersonId(value)
      ? { type: 'mention', attrs: { person: value } }
      : null
    : isChipDate(value)
      ? { type: 'date', attrs: { date: value } }
      : null
  if (!chip) {
    note('chip_as_text')
    pushText(out, decodeEntities(l.text ?? ''), marks, false)
    return
  }
  const last = out[out.length - 1]
  if (last && !last.br && last.text.endsWith('@')) {
    const rest = last.text.slice(0, -1)
    if (rest === '') out.pop()
    else out[out.length - 1] = { ...last, text: rest }
  }
  out.push({ br: true, chip })
}

function readInlineHtml(html: string, marks: DocMark[], out: Seg[], state: InlineState): void {
  if (/^<!--[\s\S]*-->$/.test(html)) {
    if (!QUIET_COMMENT.test(html)) note('html_comment_removed')
    return
  }
  const brTag = /^<br\s*(\/?)>$/i.exec(html)
  if (brTag) {
    out.push({ br: true, slash: brTag[1] === '/' })
    return
  }
  const open = /^<(strong|b|em|i|del|s|code)>$/i.exec(html)
  if (open) {
    state.html.push({ type: TAG_MARK[open[1]!.toLowerCase()]! })
    return
  }
  const close = /^<\/(strong|b|em|i|del|s|code)>$/i.exec(html)
  if (close) {
    const type = TAG_MARK[close[1]!.toLowerCase()]!
    const at = state.html.map((m) => m.type).lastIndexOf(type)
    if (at >= 0) {
      state.html.splice(at, 1)
      return
    }
  }
  // ほかの HTML は文字。
  htmlNote(html)
  pushText(out, html, state.html.reduce(addMark, marks), false)
}

function pushText(out: Seg[], text: string, marks: DocMark[], plain: boolean): void {
  if (text === '') return
  // 文字の中の改行（Markdown のソフトな改行）は改行にする。コードは文字のまま（改行は空白になる）。
  const isCode = marks.some((m) => m.type === 'code')
  const lines = isCode ? [text.replace(/\n/g, ' ')] : text.split('\n')
  lines.forEach((line, i) => {
    if (i > 0) out.push({ br: true })
    if (line !== '') out.push({ text: line, marks, plain })
  })
}

/**
 * CommonMark は `**「重要」**です` を太字にしない（閉じる `**` が約物の後で、文字の前にあるため）。日本語では、人も
 * エージェントもよく書く。逃がしていない文字の続きの中で、残った `**x**`・`~~x~~`・`*x*` の組を強調として読む。
 * 書き手は文字の `*` と `~` を逃がすので、自分で書いたものがこれで変わることは無い。
 */
function cjkEmphasis(segs: Seg[]): Seg[] {
  const out: Seg[] = []
  for (const s of segs) {
    const last = out[out.length - 1]
    if (!s.br && s.plain && last && !last.br && last.plain && JSON.stringify(last.marks) === JSON.stringify(s.marks)) {
      out[out.length - 1] = { text: last.text + s.text, marks: last.marks, plain: true }
    } else out.push(s)
  }
  const result: Seg[] = []
  for (const s of out) {
    if (s.br || !s.plain || s.marks.some((m) => m.type === 'code')) {
      result.push(s)
      continue
    }
    note('footnote_as_text', (s.text.match(FOOTNOTE) ?? []).length)
    result.push(...splitEmphasis(s.text, s.marks))
  }
  return result
}

const EMPHASIS = /(\*\*|~~|\*)([^\s*~](?:[^*~]*?[^\s*~])?)\1/

function splitEmphasis(text: string, marks: DocMark[]): Seg[] {
  const out: Seg[] = []
  let rest = text
  for (;;) {
    const m = EMPHASIS.exec(rest)
    if (!m) break
    if (m.index > 0) out.push({ text: rest.slice(0, m.index), marks, plain: false })
    const type = m[1] === '**' ? 'bold' : m[1] === '~~' ? 'strike' : 'italic'
    out.push(...splitEmphasis(m[2]!, addMark(marks, { type })))
    rest = rest.slice(m.index + m[0].length)
  }
  if (rest) out.push({ text: rest, marks, plain: false })
  return out
}

function segsToNodes(segs: Seg[]): DocNode[] {
  const out: DocNode[] = []
  for (const s of segs) {
    if (s.br && s.chip) {
      out.push(s.chip)
      continue
    }
    if (s.br) {
      const n: DocNode = { type: 'hardBreak' }
      if (s.slash === false) plainBr.add(n)
      out.push(n)
      continue
    }
    const marks = fixMarks(s.marks)
    out.push(marks.length ? { type: 'text', text: s.text, marks } : { type: 'text', text: s.text })
  }
  return out
}

/** コードはほかの書式と同じ文字に付けられない。リンクとならリンクを残す（URL が情報）。ほかとならコードを残す。 */
function fixMarks(marks: DocMark[]): DocMark[] {
  if (!marks.some((m) => m.type === 'code')) return marks
  if (marks.some((m) => m.type === 'link')) return marks.filter((m) => m.type !== 'code')
  return [{ type: 'code' }]
}

function textNodes(text: string, marks: DocMark[]): DocNode[] {
  const segs: Seg[] = []
  pushText(segs, text, marks, false)
  return segsToNodes(segs)
}

function safeLanguage(lang: unknown): string | null {
  if (typeof lang !== 'string') return null
  const first = lang.trim().split(/\s+/)[0] ?? ''
  return LANGUAGE_RE.test(first) ? first : null
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  times: '×',
  divide: '÷',
  yen: '¥',
  euro: '€',
  pound: '£',
  cent: '¢',
  sect: '§',
  middot: '·',
  bull: '•',
  deg: '°',
  plusmn: '±',
  para: '¶',
}

/** 文字の中の文字参照を戻す（marked は書かれたまま残す）。知らない名前は書かれたまま。 */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
      return String.fromCodePoint(code)
    }
    return NAMED[body] ?? whole
  })
}

// ---------------------------------------------------------------------------------------------------------------
// 書く
// ---------------------------------------------------------------------------------------------------------------

export interface SerializeOptions {
  /**
   * メンションのチップの `[…]` に書く名前（T2b-7）。呼ぶ側が、その文書を今見られる人の名前だけを返す（見られない人には
   * 「見られない人」などの言葉）。無ければ `person`。読むときは名前を使わないので、何を書いても往復は崩れない。
   */
  personLabel?(id: string): string
  /**
   * 画像の行に書く URL（T2b-10 の書き出し。書き出した束の中のファイルの道など）。無ければ、または null を返せば、
   * `attachment:ID`。返した値は、そのまま `(…)` に入るので、呼ぶ側が空白・括弧の無い道を返す。
   */
  imageUrl?(attachment: string): string | null
}

let personLabel: ((id: string) => string) | null = null
let imageUrl: ((attachment: string) => string | null) | null = null

/** いちばん上の階のブロック → Markdown（ブロックの間は空行）。ID は書かない（toMarkedMarkdown を見る）。 */
export function serializeMarkdown(nodes: DocNode[], options: SerializeOptions = {}): string {
  const before = personLabel
  const beforeImage = imageUrl
  personLabel = options.personLabel ?? before
  imageUrl = options.imageUrl ?? beforeImage
  try {
    return childBlocks(nodes).join('\n')
  } finally {
    personLabel = before
    imageUrl = beforeImage
  }
}

/** チップの Markdown。名前は `[…]` の中で崩れないように逃がす（改行は空白に）。 */
function chipMarkdown(chip: DocNode, mode: Mode): string {
  const esc = (v: string) =>
    v
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[\\`*_[\]<>~!]/g, '\\$&')
  let md: string
  if (chip.type === 'date') {
    const d = String(chip.attrs?.date ?? '')
    md = `@[${esc(d)}](${DATE_SCHEME}${d})`
  } else {
    const id = String(chip.attrs?.person ?? '')
    const label = esc((personLabel ? personLabel(id) : 'person').slice(0, 200)) || 'person'
    md = `@[${label}](${PERSON_SCHEME}${id})`
  }
  return mode === 'cell' ? md.replace(/\|/g, '\\|') : md
}

const isChip = (n: DocNode) => n.type === 'mention' || n.type === 'date'

/**
 * ID つきのブロック → ID つきの Markdown: ID のあるブロックの前の行に `<!-- b:ID -->`。
 * ID の無いブロック（例: 部屋がまだ直していない重なり）は、印なしで書く。
 */
export function toMarkedMarkdown(blocks: { id: string | null; node: DocNode }[]): string {
  const parts = blocks.map(({ id, node }) => {
    const md = serializeMarkdown([node])
    return id ? `${marker(id)}\n${md}` : md
  })
  return parts.length ? `${parts.join('\n\n')}\n` : ''
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

/** ブロックを空行でつなぐ。リストが2つ続くときは、間に HTML のコメントを置いて、2つのリストのままにする。 */
function joinBlocks(blocks: string[][], types?: string[]): string[] {
  const out: string[] = []
  blocks.forEach((lines, i) => {
    if (i > 0) {
      out.push('')
      if (types && LIST_TYPES.has(types[i - 1]!) && LIST_TYPES.has(types[i]!)) out.push('<!-- -->', '')
    }
    out.push(...lines)
  })
  return out
}

function childBlocks(children: DocNode[]): string[] {
  return joinBlocks(
    children.map((c) => blockLines(c)),
    children.map((c) => c.type),
  )
}

function blockLines(node: DocNode): string[] {
  switch (node.type) {
    case 'paragraph':
      return writeTextblock(node, 'block').split('\n')
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))
      return [`${'#'.repeat(level)} ${writeTextblock(node, 'heading')}`]
    }
    case 'codeBlock':
      return codeBlockLines(node)
    case 'blockquote': {
      const inner = childBlocks(node.content ?? [])
      return (inner.length ? inner : ['<br>']).map((l) => (l === '' ? '>' : `> ${l}`))
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listLines(node)
    case 'table':
      return tableLines(node)
    case 'horizontalRule':
      return ['---']
    case 'image':
      return [imageMarkdown(node, 'block')]
    case 'callout': {
      // 囲み（TE-1）: `> [!NOTE]` の行と、続く `> 中身`（GitHub と同じ形）。
      const kind = isCalloutKind(node.attrs?.kind) ? node.attrs.kind : 'note'
      const inner = childBlocks(node.content ?? [])
      return [
        `> [!${kind.toUpperCase()}]`,
        ...(inner.length ? inner : ['<br>']).map((l) => (l === '' ? '>' : `> ${l}`)),
      ]
    }
    case 'file': {
      // 書き出し（packages/web/src/doc/export/）は、ここを通さずに名前の1行だけを書く。
      const attachment = node.attrs?.attachment
      const name = normalizeFileName(node.attrs?.name) ?? ''
      // 添付を指さないファイルは決まりの外（検査が断る）。黙って消さず、名前を書く。
      if (!isAttachmentId(attachment)) return [escapeText(name, { lineStart: true, mode: 'block' }) || '<br>']
      // 名前の角括弧は文字参照で書く（marked は、リンクの文字の中の `\[`・`\]` の逃がしを外してから読み直すので、
      // 名前の中の `[…](…)` がリンクやチップになってしまう）。
      const label = escapeText(name, { lineStart: false, mode: 'block' })
        .replace(/\\\[/g, '&#91;')
        .replace(/\\\]/g, '&#93;')
      return [`[${label}](${ATTACHMENT_SCHEME}${attachment})`]
    }
    case 'gallery':
      return galleryLines(node)
    default:
      // 決まりに無い種類: 黙って消えないように、文字を書く。
      return [escapeText(textOf(node), { lineStart: true, mode: 'block' })]
  }
}

/**
 * 画像1つの Markdown: `![代替](attachment:ID "キャプション")`。セルの中（`cell`）では、`|` を逃がす。添付を指さない画像は
 * 決まりの外（検査が断る）。黙って消さず、代替の文字を書く。
 */
function imageMarkdown(node: DocNode, mode: 'block' | 'cell'): string {
  const attachment = node.attrs?.attachment
  const alt = normalizeAlt(node.attrs?.alt) ?? ''
  const text = escapeText(alt, { lineStart: false, mode })
  if (!isAttachmentId(attachment)) return escapeText(alt, { lineStart: true, mode }) || (mode === 'cell' ? '' : '<br>')
  const url = imageUrl?.(attachment)
  const target = url && /^[^\s()<>]+$/.test(url) ? url : `${ATTACHMENT_SCHEME}${attachment}`
  const caption = normalizeCaption(node.attrs?.caption)
  // 読むときは文字参照を戻すので、文字参照に見える `&` は `&amp;` にして書く。
  const title = caption === null ? '' : linkTitle(caption.replace(/&(?=#?[A-Za-z0-9]+;)/g, '&amp;'))
  return `![${text}](${target}${mode === 'cell' ? title.replace(/\|/g, '\\|') : title})`
}

/**
 * 画像の横並び（TE-1）: 画像だけの段落。1行に列の数だけ書き、行を変える（読むときは、1行目の枚数が列の数）。空の並びは
 * 何も書かない。1枚の並びは、ふつうの画像の行。
 */
function galleryLines(node: DocNode): string[] {
  const images = (node.content ?? []).filter((n) => n.type === 'image')
  if (images.length === 0) return []
  if (images.length === 1) return [imageMarkdown(images[0]!, 'block')]
  const columns = Math.max(2, galleryColumns(node.attrs?.columns, images.length))
  const lines: string[] = []
  for (let i = 0; i < images.length; i += columns) {
    lines.push(
      images
        .slice(i, i + columns)
        .map((img) => imageMarkdown(img, 'block'))
        .join(' '),
    )
  }
  return lines
}

function codeBlockLines(node: DocNode): string[] {
  const text = textOf(node)
  let longest = 0
  for (const m of text.matchAll(/`+|~+/g)) longest = Math.max(longest, m[0].length)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  const language = safeLanguage(node.attrs?.language) ?? ''
  return [`${fence}${language}`, ...(text === '' ? [] : text.split('\n')), fence]
}

function listLines(node: DocNode): string[] {
  const out: string[] = []
  const start = Number.isInteger(node.attrs?.start) ? (node.attrs!.start as number) : 1
  ;(node.content ?? []).forEach((item, i) => {
    const bullet =
      node.type === 'orderedList'
        ? `${start + i}. `
        : node.type === 'taskList'
          ? `- [${item.attrs?.checked === true ? 'x' : ' '}] `
          : '- '
    // 続きの行は、印の後の文字にそろえて字下げする（チェックの項目は「- 」の後に）。
    const indent = ' '.repeat(node.type === 'taskList' ? 2 : bullet.length)
    const lines = itemLines(item.content ?? [])
    lines.forEach((l, j) => {
      out.push(j === 0 ? bullet + l : l === '' ? '' : indent + l)
    })
  })
  return out
}

function itemLines(children: DocNode[]): string[] {
  const out: string[] = []
  children.forEach((c, i) => {
    // 入れ子のリストは段落のすぐ後に置く（詰めたリスト）。ほかのブロックは空行をはさむ。空の段落の後のリストも空行を
    // はさむ（`<br>` の行は HTML のブロックを始め、空行まで続くため）。
    const prev = children[i - 1]
    if (i > 0 && !(LIST_TYPES.has(c.type) && prev!.type === 'paragraph' && (prev!.content ?? []).length > 0))
      out.push('')
    if (i > 0 && LIST_TYPES.has(c.type) && LIST_TYPES.has(children[i - 1]!.type)) out.push('<!-- -->', '')
    out.push(...blockLines(c))
  })
  return out.length ? out : ['<br>']
}

function tableLines(node: DocNode): string[] {
  // セルを升目に並べる（結合したセルは2つ以上の升を取る。Markdown では言えない）。
  const rows = node.content ?? []
  const grid: (DocNode | null)[][] = rows.map(() => [])
  rows.forEach((row, r) => {
    let col = 0
    for (const cell of row.content ?? []) {
      while (grid[r]![col] !== undefined) col++
      const colspan = Math.max(1, Number(cell.attrs?.colspan) || 1)
      const rowspan = Math.max(1, Number(cell.attrs?.rowspan) || 1)
      for (let dr = 0; dr < rowspan && r + dr < rows.length; dr++) {
        for (let dc = 0; dc < colspan; dc++) grid[r + dr]![col + dc] = dr === 0 && dc === 0 ? cell : null
      }
      col += colspan
    }
  })
  const width = Math.max(1, ...grid.map((r) => r.length))
  const text = (cell: DocNode | null | undefined) => (cell ? writeCell(cell.content ?? []) : '')
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const header = grid[0] ?? []
  const lines = [line(Array.from({ length: width }, (_, c) => text(header[c])))]
  lines.push(
    line(
      Array.from({ length: width }, (_, c) => {
        const a = header[c]?.attrs?.align
        return a === 'left' ? ':---' : a === 'right' ? '---:' : a === 'center' ? ':---:' : '---'
      }),
    ),
  )
  for (const row of grid.slice(1)) lines.push(line(Array.from({ length: width }, (_, c) => text(row[c]))))
  return lines
}

// ---- 文字のブロック ----------------------------------------------------------------------------------------------

type Mode = 'block' | 'heading' | 'cell'

/**
 * 段落・見出し・セルの段落の中身を書く。まず Markdown の記号で書いて読み戻し、同じに戻らなければ、太字・斜体・
 * 取り消し線を HTML のタグで書き直す。空の文字のブロックは `<br>`。
 */
function writeTextblock(node: DocNode, mode: Mode): string {
  const content = node.content ?? []
  if (content.length === 0) return mode === 'cell' ? '' : '<br>'
  const plain = writeInline(content, mode, false)
  if (sameInline(plain, content, mode)) return plain
  return writeInline(content, mode, true)
}

/**
 * セルの段落を `<br><br>` でつなぐ。全体で確かめる: 2つの段落の記号がつなぎ目をまたいで組になることがあるので、
 * 全体が同じに戻らなければ、そのセルの全部の段落をタグで書く。
 */
function writeCell(paras: DocNode[]): string {
  const write = (tags: boolean) =>
    paras
      .map((para) =>
        para.type === 'image'
          ? imageMarkdown(para, 'cell')
          : (para.content ?? []).length
            ? writeInline(para.content!, 'cell', tags)
            : '',
      )
      .join('<br><br>')
  const plain = write(false)
  let back: DocNode[] | null = null
  try {
    back = parseMarkdown(`| ${plain} |\n| --- |`)[0]?.content?.[0]?.content?.[0]?.content ?? null
  } catch {
    back = null
  }
  const same =
    back !== null &&
    back.length === paras.length &&
    back.every((p, i) => {
      const want = paras[i]!
      if (want.type === 'image' || p.type === 'image') return p.type === want.type
      return JSON.stringify(normalizeInline(p.content ?? [])) === JSON.stringify(normalizeInline(want.content ?? []))
    })
  return same ? plain : write(true)
}

function sameInline(md: string, content: DocNode[], mode: Mode): boolean {
  let back: DocNode[]
  try {
    if (mode === 'heading') back = parseMarkdown(`# ${md}`)[0]?.content ?? []
    else if (mode === 'cell') {
      const cells = parseMarkdown(`| ${md} |\n| --- |`)[0]?.content?.[0]?.content?.[0]?.content ?? []
      back = cells.length === 1 ? (cells[0]!.content ?? []) : [{ type: 'paragraph-split' }]
    } else {
      const blocks = parseMarkdown(md)
      back =
        blocks.length === 1 && blocks[0]!.type === 'paragraph'
          ? (blocks[0]!.content ?? [])
          : [{ type: 'not-one-paragraph' }]
    }
  } catch {
    return false
  }
  return JSON.stringify(normalizeInline(back)) === JSON.stringify(normalizeInline(content))
}

/** Markdown でどのみち見せられない所（端の空白の太字・斜体・取り消し線）を除いた形の、行の中身。 */
function normalizeInline(content: DocNode[]): DocNode[] {
  try {
    const para = canonical([{ type: 'paragraph', content: stripIds(expelEdgeSpaces(content)) }])[0]
    return para?.content ?? []
  } catch {
    return content
  }
}

const FLANKING = new Set(['bold', 'italic', 'strike'])
const RANK: Record<string, number> = { link: 0, bold: 1, italic: 2, strike: 3, code: 4 }

type Item = { br: true } | { br?: false; text: string; marks: DocMark[]; chip?: DocNode }

function itemsOf(content: DocNode[]): Item[] {
  const items: Item[] = []
  for (const n of content) {
    if (n.type === 'hardBreak') items.push({ br: true })
    else if (isChip(n)) items.push({ text: '', marks: [], chip: n })
    else if (typeof n.text === 'string') {
      const marks = [...(n.marks ?? [])].sort((a, b) => (RANK[a.type] ?? 9) - (RANK[b.type] ?? 9))
      const isCode = marks.some((m) => m.type === 'code')
      // 文字の中の "\n"（コードを除く）は改行として書く。
      n.text.split(isCode ? /(?!)/ : '\n').forEach((part, i) => {
        if (i > 0) items.push({ br: true })
        if (part !== '') items.push({ text: part, marks })
      })
    }
  }
  return items
}

/** 太字・斜体・取り消し線の端の空白を、外に出す（Markdown は空白の隣で書式を開けない）。 */
function expelEdgeSpaces(content: DocNode[]): DocNode[] {
  const items = itemsOf(content)
  const flank = (i: number) => {
    const it = items[i]
    return it && !it.br ? it.marks.filter((m) => FLANKING.has(m.type)).map((m) => m.type) : []
  }
  const out: DocNode[] = []
  items.forEach((it, i) => {
    if (it.br) {
      out.push({ type: 'hardBreak' })
      return
    }
    if (it.chip) {
      out.push(it.chip)
      return
    }
    if (it.marks.some((m) => m.type === 'code')) {
      out.push(node(it.text, it.marks))
      return
    }
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(it.text)!
    const [lead, core, trail] = [m[1]!, m[2]!, m[3]!]
    const keep = (others: string[]) => it.marks.filter((mk) => !FLANKING.has(mk.type) || others.includes(mk.type))
    if (core === '') {
      out.push(node(it.text, keep(flank(i - 1).filter((t) => flank(i + 1).includes(t)))))
      return
    }
    if (lead) out.push(node(lead, keep(flank(i - 1))))
    out.push(node(core, it.marks))
    if (trail) out.push(node(trail, keep(flank(i + 1))))
  })
  return out
}

function node(text: string, marks: DocMark[]): DocNode {
  return marks.length ? { type: 'text', text, marks } : { type: 'text', text }
}

function sameMark(a: DocMark, b: DocMark): boolean {
  return a.type === b.type && JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {})
}

function writeInline(content: DocNode[], mode: Mode, tags: boolean): string {
  const items = itemsOf(expelEdgeSpaces(content))
  let out = ''
  const stack: DocMark[] = []
  let atLineStart = true
  const open = (m: DocMark) => {
    if (m.type === 'link') {
      // 「[」の直前の「!」は画像になる。逃がす（すでに逃がしてあれば、そのまま）。
      const bang = /(\\*)!$/.exec(out)
      if (bang && bang[1]!.length % 2 === 0) out = `${out.slice(0, -1)}\\!`
      out += '['
    } else if (m.type === 'bold') out += tags ? '<strong>' : '**'
    else if (m.type === 'italic') out += tags ? '<em>' : '*'
    else if (m.type === 'strike') out += tags ? '<del>' : '~~'
  }
  const close = (m: DocMark) => {
    if (m.type === 'link') {
      const dest = `${linkDestination(String(m.attrs?.href ?? ''))}${linkTitle(m.attrs?.title)}`
      out += `](${mode === 'cell' ? dest.replace(/\|/g, '\\|') : dest})`
    } else if (m.type === 'bold') out += tags ? '</strong>' : '**'
    else if (m.type === 'italic') out += tags ? '</em>' : '*'
    else if (m.type === 'strike') out += tags ? '</del>' : '~~'
  }
  items.forEach((it, i) => {
    const marks = it.br ? [] : it.marks.filter((m) => m.type !== 'code')
    // 開いている書式のうち、この文字も持つ前の部分を残し、残りを閉じ、新しいものを開く。
    let keep = 0
    if (!it.br) while (keep < stack.length && keep < marks.length && sameMark(stack[keep]!, marks[keep]!)) keep++
    else keep = stack.length // a hard break does not close marks
    while (stack.length > keep) close(stack.pop()!)
    if (it.br) {
      // 後ろに文字が無い改行（段落の終わりの改行）は、全部 `<br>` で同じ行に書く（T2b-6。v07 の L7）。逆斜線の改行の
      // 後に `<br>` だけの行を置くと、リストと引用の中で、読み手がその行を HTML の塊として読み、`\` が文字に残って
      // 空の段落が増えていた。
      const textAfter = items.slice(i + 1).some((x) => !x.br)
      // 逆斜線の改行は、その行に前の文字が要る。
      const lineHasText = out !== '' && !out.endsWith('\n')
      if (mode === 'block' && textAfter && stack.length === 0 && lineHasText) {
        out += '\\\n'
        atLineStart = true
      } else out += mode === 'cell' ? '<br/>' : '<br>'
      return
    }
    for (const m of marks.slice(keep)) {
      open(m)
      stack.push(m)
      atLineStart = false
    }
    const lastOnLine = i === items.length - 1 || items[i + 1]!.br === true
    if (it.chip) {
      out += chipMarkdown(it.chip, mode)
      atLineStart = false
      return
    }
    if (it.marks.some((m) => m.type === 'code')) {
      // 表では、コードの中でも縦棒がセルを終えるので、そこでも逃がす（GFM）。
      // 表のセルの中で縦棒を含むコードも <code> にする（逆斜線の直後の縦棒は、コードの形では書けない）。
      if (it.text.includes('\t') || (mode === 'cell' && it.text.includes('|'))) {
        // リストの中では、読み手がタブを空白に変える（コードの中でも）。<code> なら、タブを文字参照にできる。
        out += `<code>${escapeText(it.text, { lineStart: false, mode })}</code>`
      } else out += mode === 'cell' ? codeSpan(it.text).replace(/\|/g, '\\|') : codeSpan(it.text)
    } else {
      out += escapeText(it.text, {
        lineStart: atLineStart && mode === 'block',
        lineEnd: lastOnLine,
        mode,
        headingStart: atLineStart && mode !== 'block',
      })
    }
    atLineStart = false
  })
  while (stack.length) close(stack.pop()!)
  return out
}

function codeSpan(text: string): string {
  let longest = 0
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  const ticks = '`'.repeat(longest + 1)
  const pad = /^[` ]|[` ]$/.test(text) && text.trim() !== '' ? ' ' : ''
  return `${ticks}${pad}${text}${pad}${ticks}`
}

function linkDestination(href: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字があれば <…> の形にする
  if (/[\s<>()\\]|[\u0000-\u001f]/.test(href) || href === '') {
    return `<${href.replace(/[\n\r]/g, (c) => encodeURIComponent(c)).replace(/[<>\\]/g, '\\$&')}>`
  }
  return href
}

function linkTitle(title: unknown): string {
  if (typeof title !== 'string' || title === '') return ''
  return ` "${title.replace(/["\\]/g, '\\$&').replace(/\n/g, ' ')}"`
}

/**
 * Markdown の読み手が、ちょうどこの文字を返すように逃がす。
 * - どこでも意味のある字: \ ` * _ [ ] < ~ | と、文字参照に見える所の前の `&`。
 * - 自動リンク: `www.`、`スキーム://`、アドレスの中の `@`。
 * - 行の頭（段落）: `#`、`>`、`-`、`+`、`=`、`.` か `)` が続く数字。
 * - 頭と末尾の空白（見出し・セルの頭も）とタブは、文字参照にする（読み手が削るため）。
 */
function charRefs(ws: string): string {
  return [...ws].map((c) => `&#x${c.codePointAt(0)!.toString(16)};`).join('')
}

function escapeText(
  text: string,
  at: { lineStart: boolean; lineEnd?: boolean; mode: Mode; headingStart?: boolean },
): string {
  let s = text.replace(/[\\`*_[\]<~|]/g, '\\$&')
  s = s.replace(/&(?=#?[A-Za-z0-9]+;)/g, '\\&')
  s = s.replace(/(www)\./gi, '$1\\.')
  // タブ: リストの項目の中で空白に変わるので、文字参照で書く。
  s = s.replace(/\t/g, '&#9;')
  s = s.replace(/([A-Za-z]):(?=\/\/)/g, '$1\\:')
  s = s.replace(/([A-Za-z0-9._%+-])@(?=[A-Za-z0-9-])/g, '$1\\@')
  // 読み手は、段落の行・見出し・セルの頭と末尾の空白（ノーブレークスペースと全角空白も）を削る。残るように文字参照で書く。
  if (at.lineStart || at.headingStart) {
    const lead = /^\s+/.exec(s)?.[0] ?? ''
    if (lead) s = charRefs(lead) + s.slice(lead.length)
  }
  if (at.lineStart && /^\s*/.exec(text)![0] === '') {
    s = s.replace(/^([#>+=-])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2')
    // 段落の頭の `$$` は、数式の塊に見える（読むと math_as_text を知らせる）。自分の書いた物で知らせないように逃がす。
    if (s.startsWith('$$')) s = `\\${s}`
  }
  // 「#」で終わる見出しは、それを失う（閉じの記号）。頭の処理より先にするので、「#」だけの見出しも1回だけ逃がす。
  if (at.mode === 'heading' && at.lineEnd) s = s.replace(/#(#*)$/, '\\#$1')
  if (at.mode === 'heading' && at.headingStart) s = s.replace(/^(#)/, '\\$1')
  if (at.lineEnd) {
    const trail = /\s+$/.exec(s)?.[0] ?? ''
    if (trail) s = s.slice(0, s.length - trail.length) + charRefs(trail)
  }
  return s
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown で言えないもの
// ---------------------------------------------------------------------------------------------------------------

/** ブロックが、自分の Markdown から同じに戻らない理由。 */
export type MarkdownLoss =
  | 'table_header_layout'
  | 'table_merged_cells'
  | 'table_shape'
  | 'table_column_width'
  | 'table_cell_align'
  | 'code_language'
  | 'line_break_in_inline_code'
  | 'line_break_in_text'
  | 'lone_hard_break'
  | 'tab_in_nested_code'
  | 'other'

/**
 * このブロックを Markdown で書いて読み戻すと失うもの（例: エージェントがブロックを読んで差し替えるとき）。
 * 往復で同じに戻るなら空。端の空白の太字・斜体・取り消し線は数えない（見えないため）。
 */
export function markdownLosses(block: DocNode): MarkdownLoss[] {
  const found = new Set<MarkdownLoss>()
  const walk = (n: DocNode, parent: DocNode | null, nested: boolean) => {
    if (n.type === 'table') tableLosses(n, found)
    // リストの項目や引用の中のコードブロックは、読むとタブが空白になる。
    if (n.type === 'codeBlock' && nested && textOf(n).includes('\t')) found.add('tab_in_nested_code')
    if (n.type === 'codeBlock' && n.attrs?.language != null && safeLanguage(n.attrs.language) !== n.attrs.language)
      found.add('code_language')
    if (typeof n.text === 'string' && n.text.includes('\n') && parent?.type !== 'codeBlock') {
      found.add(n.marks?.some((m) => m.type === 'code') ? 'line_break_in_inline_code' : 'line_break_in_text')
    }
    const c = n.content ?? []
    if ((n.type === 'paragraph' || n.type === 'heading') && c.length === 1 && c[0]!.type === 'hardBreak')
      found.add('lone_hard_break')
    const inside = nested || n.type === 'listItem' || n.type === 'taskItem' || n.type === 'blockquote'
    for (const child of c) walk(child, n, inside)
  }
  walk(block, null, false)
  if (found.size === 0) {
    let same = false
    try {
      const back = parseMarkdown(serializeMarkdown([block]))
      same = JSON.stringify(back) === JSON.stringify(normalizeForMarkdown([block]))
    } catch {
      same = false
    }
    if (!same) found.add('other')
  }
  return [...found]
}

function tableLosses(table: DocNode, found: Set<MarkdownLoss>): void {
  const rows = table.content ?? []
  const aligns = new Map<number, unknown>()
  const widths = new Set<number>()
  rows.forEach((row, r) => {
    widths.add((row.content ?? []).reduce((n, c) => n + (Number(c.attrs?.colspan) || 1), 0))
    let col = 0
    for (const cell of row.content ?? []) {
      if ((r === 0) !== (cell.type === 'tableHeader')) found.add('table_header_layout')
      if ((Number(cell.attrs?.colspan) || 1) > 1 || (Number(cell.attrs?.rowspan) || 1) > 1)
        found.add('table_merged_cells')
      if (Array.isArray(cell.attrs?.colwidth) && cell.attrs.colwidth.some((w) => w != null))
        found.add('table_column_width')
      const a = cell.attrs?.align ?? null
      if (aligns.has(col) && aligns.get(col) !== a) found.add('table_cell_align')
      if (!aligns.has(col)) aligns.set(col, a)
      col += Number(cell.attrs?.colspan) || 1
    }
  })
  // 長さの違う行は、空のセルで埋まる（結合したセルは上で知らせる）。
  if (widths.size > 1 && !found.has('table_merged_cells')) found.add('table_shape')
}

/** Markdown からせいぜい戻る形の節: 正しい形、ID なし、太字・斜体・取り消し線の端の空白は外。 */
export function normalizeForMarkdown(nodes: DocNode[]): DocNode[] {
  const walk = (n: DocNode): DocNode[] => {
    if (n.type === 'codeBlock') return [n]
    if (n.type === 'image')
      return [
        { ...n, attrs: { ...n.attrs, alt: normalizeAlt(n.attrs?.alt), caption: normalizeCaption(n.attrs?.caption) } },
      ]
    if (n.type === 'file') return [{ ...n, attrs: { ...n.attrs, name: normalizeFileName(n.attrs?.name) } }]
    // 画像の横並び（TE-1）: 空は消え、1枚はふつうの画像、列の数は書いた1行目の枚数（自動の列も数になる）。
    if (n.type === 'gallery') {
      const images = (n.content ?? []).flatMap(walk)
      if (images.length <= 1) return images
      const columns = Math.min(images.length, Math.max(2, galleryColumns(n.attrs?.columns, images.length)))
      return [{ ...n, attrs: { ...n.attrs, columns }, content: images }]
    }
    if (n.content?.some((c) => typeof c.text === 'string' || c.type === 'hardBreak' || isChip(c))) {
      return [{ ...n, content: expelEdgeSpaces(n.content) }]
    }
    return [n.content ? { ...n, content: n.content.flatMap(walk) } : n]
  }
  return canonical(stripIds(nodes.flatMap(walk)))
}
