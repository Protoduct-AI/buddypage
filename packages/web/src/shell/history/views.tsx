// 前の版の中身を、種類ごとに読むだけで描く表（T2b-3・TC-8。SPEC v08 の A8）。
//
// 種類を足すときは、この表と、サーバーの packages/api/src/routes/version-content.ts の `VERSION_READERS` に1つずつ足す。
// 表に無い種類は、一覧の行に「見る」を出さない。どの種類も、**公開リンクの画面と同じ読むだけの部品**で描く（部屋にはつながない）:
// - 文書: shell/public/blocks.tsx（決まった節・書式・属性だけ。危ない URL は href なし。文字は React の文字としてだけ）。
// - ボード: shell/public/board.tsx（Excalidraw の読むだけの表示。要素は、画面でも決まり `checkElement` で確かめる）。
// - スライド: shell/public/slides.tsx（見せる画面の部品。見えている欄だけ）。
// - シート: shell/public/sheet.tsx（今の値だけ。計算は画面の Web Worker）。
// - ページ: shell/public/page.tsx（**中身のオリジンの枠の中でだけ動かす**。本体のオリジンでは動かさない。上に、いつも帯）。
// 画像は、その文書の添付だけ（ID の形を確かめた URL。木の中の URL は使わない）。
import { type ReactNode, useEffect, useState } from 'react'
import { attachmentUrl } from '@/doc/images'
import { t } from '@/i18n'
import { ChipNamesContext, type PublicNode, PublicBlocks } from '@/shell/public/blocks'
import { PublicBoard } from '@/shell/public/board'
import { PublicPageKind } from '@/shell/public/page'
import { PublicSheet } from '@/shell/public/sheet'
import { PublicSlides } from '@/shell/public/slides'
import type { VersionContent } from './api'

export interface VersionViewProps {
  artifactId: string
  content: VersionContent
  /** 見出しに出している題（スライドの見せる画面・ページの枠の名前に使う）。 */
  title: string
}

/** 版の中のメンションの人（T2b-7）。名前は、今その文書を見られる人の分だけ引く（版に名前は無い）。 */
function useVersionNames(artifactId: string, content: VersionContent): ReadonlyMap<string, string | null> {
  const [names, setNames] = useState<ReadonlyMap<string, string | null>>(new Map())
  const ids = new Set<string>()
  const walk = (n: PublicNode) => {
    if (n.type === 'mention' && typeof n.attrs?.person === 'string') ids.add(n.attrs.person)
    for (const c of n.content ?? []) walk(c)
  }
  if (content.type === 'doc' && Array.isArray(content.tabs))
    for (const tab of content.tabs) for (const b of tab.blocks ?? []) walk(b as PublicNode)
  const key = [...ids].slice(0, 200).join(',')
  useEffect(() => {
    if (!key) return
    const ctl = new AbortController()
    fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/people?ids=${encodeURIComponent(key)}`, {
      credentials: 'include',
      signal: ctl.signal,
    })
      .then((r) => (r.ok ? r.json() : { people: [] }))
      .then((body: { people?: { id: string; name: string | null }[] }) =>
        setNames(new Map((body.people ?? []).map((p) => [p.id, p.name ?? null] as const))),
      )
      .catch(() => {})
    return () => ctl.abort()
  }, [artifactId, key])
  return names
}

function DocVersionView({ artifactId, content }: VersionViewProps): ReactNode {
  const names = useVersionNames(artifactId, content)
  if (content.type !== 'doc') return null
  const imageUrl = (attachment: string) => attachmentUrl(artifactId, attachment)
  const tabs = Array.isArray(content.tabs) ? content.tabs : []
  const empty = tabs.every((tab) => !Array.isArray(tab.blocks) || tab.blocks.length === 0)
  return (
    <ChipNamesContext.Provider value={names}>
      {/* 列は minmax(0, 1fr)（grid-cols-1）。長い行のコードで版の本文とページが横に広がらない（2026-12-07）。 */}
      <div className="grid grid-cols-1 gap-8">
        {empty ? <p className="text-muted-foreground">{t('history.view.empty')}</p> : null}
        {tabs.length > 1 ? (
          tabs.map((tab, i) => (
            // タブが2つ以上なら、タブの名前の見出しで分ける（名前は人が書いた文字。React の文字としてだけ出す）。
            // biome-ignore lint/suspicious/noArrayIndexKey: 読むだけの並び（並べ替えない）
            <section key={i} aria-label={tab.title?.trim() || t('history.view.untitledTab', { no: i + 1 })}>
              <p className="mb-3 text-caption font-semibold text-muted-foreground">
                {tab.title?.trim() || t('history.view.untitledTab', { no: i + 1 })}
              </p>
              <PublicBlocks nodes={tab.blocks} imageUrl={imageUrl} />
            </section>
          ))
        ) : tabs.length === 1 ? (
          <PublicBlocks nodes={tabs[0].blocks} imageUrl={imageUrl} />
        ) : null}
      </div>
    </ChipNamesContext.Provider>
  )
}

function Empty(): ReactNode {
  return <p className="text-muted-foreground">{t('history.view.empty')}</p>
}

function BoardVersionView({ content }: VersionViewProps): ReactNode {
  if (content.type !== 'board') return null
  const elements = Array.isArray(content.elements) ? content.elements : []
  return elements.length === 0 ? <Empty /> : <PublicBoard elements={elements} />
}

function SlidesVersionView({ artifactId, content, title }: VersionViewProps): ReactNode {
  if (content.type !== 'slides') return null
  const slides = Array.isArray(content.slides) ? content.slides : []
  if (slides.length === 0) return <Empty />
  // 画像は、その文書の添付の経路だけ（サーバーは、見えている欄の画像だけを中身に入れている）。
  // テーマと共通の CSS も渡す（渡さないと、HTML のスライドが今の見た目と違って出る。TJ-12）。
  return (
    <PublicSlides
      slides={slides}
      title={title}
      theme={content.theme}
      css={content.css}
      images={(attachment) => attachmentUrl(artifactId, attachment)}
    />
  )
}

function SheetVersionView({ content }: VersionViewProps): ReactNode {
  if (content.type !== 'sheet') return null
  return <PublicSheet book={content.book} />
}

function PageVersionView({ content, title }: VersionViewProps): ReactNode {
  if (content.type !== 'page') return null
  // 公開リンクと同じ部品: ソースは中身のオリジンの枠にだけ渡し、上に「利用者が作ったもの」の帯を出す（作った組織は出さない）。
  return <PublicPageKind format={content.format} source={content.source} title={title} orgName={null} />
}

/** 種類 → 読むだけの描き方。 */
export const VERSION_VIEWS: Partial<Record<string, (props: VersionViewProps) => ReactNode>> = {
  doc: DocVersionView,
  board: BoardVersionView,
  slides: SlidesVersionView,
  sheet: SheetVersionView,
  page: PageVersionView,
}

/** 版の画面の幅（公開リンクの画面と同じ考え。文書は紙の幅、スライド・ページ・ボードは広く、シートは全部）。 */
export function versionViewWidth(kind: string): string {
  if (kind === 'sheet') return 'max-w-none'
  if (kind === 'slides' || kind === 'page' || kind === 'board') return 'max-w-5xl'
  return 'max-w-3xl'
}

/** この種類の前の版を、画面で見られるか。 */
export function canViewVersion(kind: string): boolean {
  return Object.hasOwn(VERSION_VIEWS, kind)
}
