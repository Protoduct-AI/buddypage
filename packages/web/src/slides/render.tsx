// 欄の中身を、読むだけの絵に描く（左の並びの縮めた絵。TL-5 の見せる画面も使える形）。中身は素の JSON（DocNode）で、
// **文字としてだけ**描く（HTML として読まない。React が文字を逃がす）。描くのは欄の部品だけ（段落、箇条書き・番号つき、
// 太字・斜体・コード・リンク、改行、画像）。ほかの節は、中の文字だけを段落で描く（部屋の決まりで入らないはずのもの）。
// リンクは、縮めた絵では押せない文字として描く。見せる画面と公開リンクの画面は、`onLink` を渡すと押せる（TL-6a の Q10。
// 仮。本人の答え待ち）: 押せるのは http・https だけ（`isSafeUrl` を通り、かつ http・https。javascript: などは文字のまま）。
// 開き方（すぐ新しいタブ／確かめてから）は `LiveLinks` が決める。ここでは既定の動き（ページの移動）を止め、絵を押した時の
// 「次へ」に届かないようにするだけ。
// 表とグラフ（TQ-12）: 表は <table>（1行めが見出しの行なら <th>）、言語 `chart` のコードの塊はグラフの絵（本体の中で作る。
// 通信しない）。絵の色は画面の色（明・暗）に合わせる。印刷は紙の色なので、`ChartThemeProvider` で明るい色に固定する。
import type { DocNode } from '@app/editor'
import { isAttachmentId, isSafeUrl, LINK_REL, linkRenderAttrs, textOf } from '@app/editor'
import { CHART_LANGUAGE } from '@app/slides'
import { createContext, Fragment, type MouseEvent, type ReactNode, useContext, useMemo } from 'react'
import { chartResult, type DiagramTheme } from '@/doc/diagram/render'
import { attachmentUrl } from '@/doc/images'
import { t } from '@/i18n'
import { useColorScheme } from '@/tokens/color-scheme'

/** 並びの中の鍵（ID のある節は ID。中身は読むだけで、並びは描くたびに読み直す）。 */
const keyOf = (n: DocNode, i: number): string => {
  const id = n.attrs?.id
  return typeof id === 'string' ? id : `i${i}`
}

/** リンクを押したとき（確かめた http・https の URL だけが来る）。 */
export type LinkHandler = (href: string) => void

/** 押せるリンクの描き方。`bare` は、href を付けない（公開リンクの画面。右クリックのメニュー・長押し・引く操作で、確かめを
 * 通らずに開かれないように。TL-6a のレビュー (2)）。 */
export interface LiveLinks {
  onLink: LinkHandler
  bare?: boolean
}

/** 向きを変える字（見える並びを入れ替えて、行き先をごまかせる）。 */
export const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

/**
 * 押せる外への URL（http・https だけ）。ほかは null（文字のまま描く）。行き先をごまかせる形も押せなくする（TL-6a の
 * レビュー (1)）: `user@host` のような userinfo のある URL、向きを変える字を含む URL。返すのは、URL の読み方で整えた形
 * （ホストは Punycode。開く先と、確かめに見せる先を同じにする）。
 */
export function outsideHref(href: unknown): string | null {
  if (!isSafeUrl(href)) return null
  const clean = linkRenderAttrs(href).href
  if (!clean || !/^https?:\/\//i.test(clean) || BIDI_CONTROLS.test(clean)) return null
  let url: URL
  try {
    url = new URL(clean)
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname)
    return null
  return url.href
}

function liveLink(el: ReactNode, href: string, links: LiveLinks): ReactNode {
  const take = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    links.onLink(href)
  }
  const aux = (e: MouseEvent) => {
    if (e.button === 1) take(e)
  }
  if (links.bare) {
    // href を付けない（公開リンクの画面）。押すのはマウスとタッチだけ（絵は読み上げから隠れ、キーは板が受ける）。
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: 読み上げから隠した絵の中。キーでの開き方は報告に（TL-6a）
      <span
        className="slide-link slide-link-live"
        onMouseDown={(e) => e.preventDefault()}
        onClick={take}
        onAuxClick={aux}
        onContextMenu={(e) => e.preventDefault()}
      >
        {el}
      </span>
    )
  }
  return (
    <a
      href={href}
      target="_blank"
      rel={LINK_REL}
      // 絵は読み上げから隠す（aria-hidden）ので、焦点も入れない。押すのはマウスとタッチ（報告の「確かめていないこと」）。
      tabIndex={-1}
      className="slide-link slide-link-live"
      draggable={false}
      // 押しても焦点を移さない（絵は読み上げから隠れているので、焦点を中に入れない）。
      onMouseDown={(e) => e.preventDefault()}
      onClick={take}
      onAuxClick={aux}
    >
      {el}
    </a>
  )
}

function inline(nodes: readonly DocNode[] | undefined, links?: LiveLinks): ReactNode[] {
  return (nodes ?? []).map((n, i) => {
    if (n.type === 'hardBreak') return <br key={keyOf(n, i)} />
    if (typeof n.text !== 'string') return <Fragment key={keyOf(n, i)}>{textOf(n)}</Fragment>
    let el: ReactNode = n.text
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') el = <strong>{el}</strong>
      else if (m.type === 'italic') el = <em>{el}</em>
      else if (m.type === 'code') el = <code>{el}</code>
      else if (m.type === 'link') {
        const href = links ? outsideHref(m.attrs?.href) : null
        el = href && links ? liveLink(el, href, links) : <span className="slide-link">{el}</span>
      }
    }
    return <Fragment key={keyOf(n, i)}>{el}</Fragment>
  })
}

function block(n: DocNode, key: string, links?: LiveLinks): ReactNode {
  switch (n.type) {
    case 'paragraph':
      return <p key={key}>{inline(n.content, links)}</p>
    case 'bulletList':
      return (
        <ul key={key}>
          {(n.content ?? []).map((item, i) => (
            <li key={keyOf(item, i)}>{blocks(item.content, links)}</li>
          ))}
        </ul>
      )
    case 'orderedList':
      return (
        <ol key={key}>
          {(n.content ?? []).map((item, i) => (
            <li key={keyOf(item, i)}>{blocks(item.content, links)}</li>
          ))}
        </ol>
      )
    case 'table':
      return <SlideTable key={key} node={n} links={links} />
    case 'codeBlock':
      if (n.attrs?.language === CHART_LANGUAGE) return <SlideChart key={key} source={textOf(n)} />
      return (
        <pre key={key} className="slide-code">
          <code>{textOf(n)}</code>
        </pre>
      )
    default:
      return <p key={key}>{textOf(n)}</p>
  }
}

/** グラフの色を決める（null は画面の色に合わせる）。印刷は 'light' を渡す。 */
const ChartThemeContext = createContext<DiagramTheme | null>(null)
export const ChartThemeProvider = ChartThemeContext.Provider

function SlideTable({ node, links }: { node: DocNode; links?: LiveLinks }) {
  const rows = (node.content ?? []).filter((r) => r.type === 'tableRow')
  const isHead = (r: DocNode | undefined) => !!r?.content?.length && r.content.every((c) => c.type === 'tableHeader')
  const head = isHead(rows[0]) ? rows[0] : undefined
  const body = head ? rows.slice(1) : rows
  const cells = (r: DocNode, as: 'th' | 'td') =>
    (r.content ?? []).map((c, i) => {
      const Tag = c.type === 'tableHeader' ? 'th' : as
      return <Tag key={keyOf(c, i)}>{blocks(c.content, links)}</Tag>
    })
  return (
    <table className="slide-table">
      {head && (
        <thead>
          <tr>{cells(head, 'th')}</tr>
        </thead>
      )}
      <tbody>
        {body.map((r, i) => (
          <tr key={keyOf(r, i)}>{cells(r, 'td')}</tr>
        ))}
      </tbody>
    </table>
  )
}

function SlideChart({ source }: { source: string }) {
  const fixed = useContext(ChartThemeContext)
  const scheme = useColorScheme()
  const theme: DiagramTheme = fixed ?? (scheme === 'dark' ? 'dark' : 'light')
  const result = useMemo(() => chartResult(source, theme), [source, theme])
  if (!result.ok)
    return (
      <p className="slide-chart-failed" role="note">
        {t('slides.chart.failed')}
      </p>
    )
  return (
    <figure className="slide-chart">
      <img src={result.src} alt={result.alt} width={result.width} height={result.height} draggable={false} />
    </figure>
  )
}

export function blocks(nodes: readonly DocNode[] | undefined, links?: LiveLinks): ReactNode[] {
  return (nodes ?? []).map((n, i) => block(n, keyOf(n, i), links))
}

/** 画像の欄の中身（画像1つ）。添付の ID でなければ null。 */
export function imageOf(nodes: readonly DocNode[]): { attachment: string; alt: string } | null {
  const img = nodes.find((n) => n.type === 'image')
  const id = img?.attrs?.attachment
  if (!isAttachmentId(id)) return null
  const alt = img?.attrs?.alt
  return { attachment: id, alt: typeof alt === 'string' ? alt : '' }
}

/** 画像の欄を描く（読むだけ）。 */
export function SlideImage({ artifactId, nodes }: { artifactId: string; nodes: readonly DocNode[] }) {
  const img = imageOf(nodes)
  const src = img ? attachmentUrl(artifactId, img.attachment) : null
  if (!img || !src) return null
  return <img src={src} alt={img.alt} className="slide-image" draggable={false} />
}
