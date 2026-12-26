// 公開リンクの本文（新しい形の文書）を、読むだけで描く（T2a-5。SPEC v05 3章 T2a-5、6章「画面で描くときも確かめる」）。
//
// サーバー（packages/api/src/doc/read/public.ts）は、決まった要素だけの無害な木を返す。画面も、同じ決まり
// （@app/editor の checkAttribute・linkRenderAttrs・MAX_DEPTH）で、もう1度確かめながら React の要素にする（二重）。
// - 知らない節は、子ごと描かない。知らない書式は落とす（文字は残す）。属性は決まりの値だけ。
// - 文字は React の文字としてだけ出す（HTML として解釈しない）。
// - リンクの属性は、サーバーの値を使わず、href と title から linkRenderAttrs で作り直す。危ない URL は href なし。
// - 画像（T2a-7）: リンクが指す版の添付だけを <img> で描く（URL は画面が添付の ID から作る。サーバーの木の値の URL は
//   使わない）。読めなければ代替の文字を出す。URL を作れない（印が無い）ときは、代替の文字だけ。
import {
  checkAttribute,
  diagramKind,
  galleryColumns,
  isCalloutKind,
  isNodeType,
  linkRenderAttrs,
  MAX_DEPTH,
} from '@app/editor'
import { createContext, type ReactNode, useContext, useState } from 'react'
import { formatChipDate } from '@/doc/chips'
import { DiagramBlock } from '@/doc/diagram/block'
import { t } from '@/i18n'

/**
 * メンションのチップの名前（T2b-7）。前の版を見る画面（ログインした人）だけが渡す: ID → 名前（今見られる人だけ）。
 * 渡さない画面（公開リンク）は、だれのメンションも「@メンバー」と出す（サーバーも ID を返さない）。
 */
export const ChipNamesContext = createContext<ReadonlyMap<string, string | null> | null>(null)

/** サーバーが返す木の1つ（packages/api/src/doc/read/public.ts の PublicNode と同じ形）。 */
export interface PublicNode {
  type: string
  attrs?: Record<string, unknown>
  content?: PublicNode[]
  text?: string
  marks?: { type: string; attrs?: Record<string, unknown> }[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 決まりに合う属性の値だけを返す（合わなければ undefined）。 */
function attr(node: PublicNode, key: string): unknown {
  const value = isRecord(node.attrs) ? node.attrs[key] : undefined
  if (value === undefined) return undefined
  return checkAttribute(node.type, key, value) === null ? value : undefined
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

function children(node: PublicNode, depth: number): ReactNode[] {
  if (!Array.isArray(node.content)) return []
  return node.content.map((c, i) => draw(c, depth + 1, i))
}

function text(node: PublicNode, key: number): ReactNode {
  if (typeof node.text !== 'string' || node.text === '') return null
  let out: ReactNode = node.text
  const seen = new Set<string>()
  for (const mark of Array.isArray(node.marks) ? node.marks : []) {
    if (!isRecord(mark) || typeof mark.type !== 'string' || seen.has(mark.type)) continue
    seen.add(mark.type)
    if (mark.type === 'bold') out = <strong>{out}</strong>
    else if (mark.type === 'italic') out = <em>{out}</em>
    else if (mark.type === 'strike') out = <s>{out}</s>
    else if (mark.type === 'code') out = <code>{out}</code>
    else if (mark.type === 'link') {
      const a = isRecord(mark.attrs) ? mark.attrs : {}
      const { href, target, rel, title } = linkRenderAttrs(a.href, a.title)
      out = (
        <a href={href} target={target} rel={rel} title={title}>
          {out}
        </a>
      )
    }
  }
  return <span key={key}>{out}</span>
}

/** 節の中の文字だけ（コードの塊の文。文字の節の text をつなぐ）。 */
function plainText(node: PublicNode): string {
  return (Array.isArray(node.content) ? node.content : [])
    .map((c) => (isRecord(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .join('')
}

function draw(node: PublicNode, depth: number, key: number): ReactNode {
  if (!isRecord(node) || typeof node.type !== 'string' || depth > MAX_DEPTH) return null
  if (node.type === 'text') return text(node, key)
  if (!isNodeType(node.type)) return null
  const inner = () => children(node, depth)
  switch (node.type) {
    case 'paragraph':
      return <p key={key}>{inner()}</p>
    case 'heading': {
      // 文書の見出し1は、ページの題（h1）の下なので h2 から。
      const level = Math.min(6, Math.max(2, num(attr(node, 'level'), 6) + 1))
      const Tag = `h${level}` as 'h2'
      return <Tag key={key}>{inner()}</Tag>
    }
    case 'bulletList':
      return <ul key={key}>{inner()}</ul>
    case 'orderedList':
      return (
        <ol key={key} start={num(attr(node, 'start'), 1)}>
          {inner()}
        </ol>
      )
    case 'listItem':
      return <li key={key}>{inner()}</li>
    case 'taskList':
      return (
        <ul key={key} data-type="taskList">
          {inner()}
        </ul>
      )
    case 'taskItem': {
      const checked = attr(node, 'checked') === true
      return (
        <li key={key} data-type="taskItem" data-checked={checked ? 'true' : 'false'}>
          <label>
            <input
              type="checkbox"
              checked={checked}
              disabled
              readOnly
              aria-label={t(checked ? 'public.taskDone' : 'public.taskOpen')}
            />
          </label>
          <div>{inner()}</div>
        </li>
      )
    }
    case 'blockquote':
      return <blockquote key={key}>{inner()}</blockquote>
    case 'callout': {
      // 囲み（TE-4）: 種類の名前は見る人の言語で（文書には入れない）。絵は飾り。種類は名前と線でも分かる（印刷）。
      const raw = attr(node, 'kind')
      const kind = isCalloutKind(raw) ? raw : 'note'
      return (
        <div key={key} className="doc-callout" data-callout={kind} role="note">
          <div className="doc-callout-head">
            <span className="doc-callout-icon" aria-hidden="true" />
            <span className="doc-callout-name">{t(`doc.callout.${kind}`)}</span>
          </div>
          <div className="doc-callout-body">{inner()}</div>
        </div>
      )
    }
    case 'gallery': {
      // 画像の横並び（TE-4）: 空は描かず、1枚はふつうの画像（サーバーの木も、そう直して返す）。
      const images = (Array.isArray(node.content) ? node.content : []).filter((c) => isRecord(c) && c.type === 'image')
      if (images.length === 0) return null
      if (images.length === 1) return draw(images[0]!, depth, key)
      const cols = galleryColumns(attr(node, 'columns') ?? null, images.length)
      return (
        <div key={key} className="doc-gallery" data-gallery="" data-cols={String(cols)}>
          {images.map((c, i) => draw(c, depth + 1, i))}
        </div>
      )
    }
    case 'codeBlock': {
      // 図とグラフ（T2b-12）: 言語が mermaid・chart の塊は、絵にして描く（文は「文を見る」で開ける）。
      const kind = diagramKind(attr(node, 'language'))
      if (kind !== null) return <DiagramBlock key={key} kind={kind} source={plainText(node)} />
      return (
        <pre key={key}>
          <code>{inner()}</code>
        </pre>
      )
    }
    case 'horizontalRule':
      return <hr key={key} />
    case 'hardBreak':
      return <br key={key} />
    case 'mention':
      return <MentionChip key={key} person={attr(node, 'person')} />
    case 'date': {
      const date = attr(node, 'date')
      if (typeof date !== 'string') return null
      const label = formatChipDate(date)
      return (
        <span key={key} className="chip chip-date">
          {label}
        </span>
      )
    }
    case 'table':
      // 編集の欄と同じ形の箱（2026-12-06）。狭い画面では、列が最小の幅を持ち、箱の中で横にスクロールする
      // （doc/editor.css の .tableWrapper）。箱はキーボードの焦点を取れる場所にし、矢印で動かせるようにする。
      return (
        <section
          key={key}
          className="tableWrapper outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
          aria-label={t('toolbar.table')}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 横にスクロールする箱を、キーボードでも動かせるようにする
          tabIndex={0}
          data-testid="public-table-scroll"
        >
          <table>
            <tbody>{inner()}</tbody>
          </table>
        </section>
      )
    case 'tableRow':
      return <tr key={key}>{inner()}</tr>
    case 'tableCell':
    case 'tableHeader': {
      const Tag = node.type === 'tableHeader' ? 'th' : 'td'
      const align = attr(node, 'align')
      return (
        <Tag
          key={key}
          colSpan={num(attr(node, 'colspan'), 1)}
          rowSpan={num(attr(node, 'rowspan'), 1)}
          style={align === 'left' || align === 'center' || align === 'right' ? { textAlign: align } : undefined}
        >
          {inner()}
        </Tag>
      )
    }
    case 'image': {
      const alt = attr(node, 'alt')
      const attachment = attr(node, 'attachment')
      const caption = attr(node, 'caption')
      return (
        <PublicImage
          key={key}
          attachment={typeof attachment === 'string' ? attachment : null}
          alt={typeof alt === 'string' ? alt : ''}
          caption={typeof caption === 'string' && caption !== '' ? caption : null}
        />
      )
    }
    default:
      return null
  }
}

/** 画像の URL を作る（公開リンクの印から）。無ければ、画像は代替の文字だけ。 */
const ImageSource = createContext<((attachment: string) => string | null) | null>(null)
/** 画像が読めなかったときに呼ぶ（公開リンクの画面: 署名の道の期限切れかもしれないので、答えを静かに取り直す。T2b-8）。 */
const ImageFailed = createContext<(() => void) | null>(null)

function PublicImage({ attachment, alt, caption }: { attachment: string | null; alt: string; caption: string | null }) {
  const source = useContext(ImageSource)
  const failed = useContext(ImageFailed)
  // 壊れた道を覚える（道が新しくなれば、もう一度描く。スライドの picture.tsx と同じ）。
  const [broken, setBroken] = useState<string | null>(null)
  const src = attachment && source ? source(attachment) : null
  const label = t('public.image', { alt: alt.trim() ? alt : t('public.imageNoAlt') })
  if (!src || broken === src) {
    return (
      <figure className="doc-image" data-slot="public-image-alt">
        <p className="text-muted-foreground">{label}</p>
        {caption !== null && <figcaption className="doc-image-caption">{caption}</figcaption>}
      </figure>
    )
  }
  return (
    <figure className="doc-image" data-attachment={attachment ?? undefined}>
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          setBroken(src)
          failed?.()
        }}
      />
      {caption !== null && <figcaption className="doc-image-caption">{caption}</figcaption>}
    </figure>
  )
}

/**
 * 本文の木を描く。何も描けなければ null。`imageUrl` は画像の URL を作る関数: 公開リンクの画面は、答えの署名の道から引く
 * （T2b-8。shell/public/index.tsx の `publicImageSource`）。ログインした画面の読むだけの表示（前の版。T2b-3）は、文書の添付の
 * URL。どちらも、添付の ID の形を確かめた URL だけを返す関数にする（木の中の URL は使わない）。無ければ画像を描かない。
 */
export function PublicBlocks({
  nodes,
  imageUrl,
  onImageError,
}: {
  nodes: unknown
  imageUrl?: (attachment: string) => string | null
  /** 画像が読めなかったとき（T2b-8。公開リンクの画面が、答えを静かに取り直す）。 */
  onImageError?: () => void
}) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null
  const source = imageUrl ?? null
  return (
    <ImageSource.Provider value={source}>
      <ImageFailed.Provider value={onImageError ?? null}>
        <div data-slot="public-body" className="doc-content break-words">
          {nodes.map((n, i) => draw(n as PublicNode, 1, i))}
        </div>
      </ImageFailed.Provider>
    </ImageSource.Provider>
  )
}

/** メンション（T2b-7）。名前は、渡された名前（今見られる人）だけ。ほかは「見られない人」、公開リンクは「メンバー」。 */
function MentionChip({ person }: { person: unknown }) {
  const names = useContext(ChipNamesContext)
  const label =
    names === null || typeof person !== 'string'
      ? t('doc.mention.member')
      : names.has(person)
        ? names.get(person)?.trim() || t('doc.mention.unnamed')
        : t('doc.mention.hidden')
  const hidden = names !== null && typeof person === 'string' && !names.has(person)
  return <span className={hidden ? 'chip chip-mention chip-hidden' : 'chip chip-mention'}>@{label}</span>
}
