// スライドの PDF の書き出し（TQ-13。SPEC_parity_v01 8.1）: ブラウザーの印刷を使う（「PDF に保存」を選ぶ）。追加のライブラリなし。
//
// - 1ページに1枚。紙の大きさはスライドと同じ 13.333×7.5 in（1280×720 px）、余白なし（print.css）。
// - 1枚の絵は、見せる画面・公開リンクと同じ部品（present/picture.tsx の `SlidePicture`）で、幅 1280 px のまま描く
//   （縮めない。直す画面と同じ組み方・はみ出しの見積もり）。欄は型が見せている欄だけ（`liveSlides`。隠れた欄は出さない）。
// - 発表者のノートは入れない（3.2「ノートつきの PDF」はやらない）。リンクは押せない文字（紙）。
// - 画像は、同じオリジンの添付の道だけ（`liveImages`）。印刷の前に読み込んで確かめ、読めない画像は、見せる画面と同じ
//   代替の文字にする（数を知らせる）。外へは読みに行かない。
// - 紙は、画面のテーマ（暗い画面も）によらず明るい見た目（印刷用の中身に、明るい方のテーマを付ける）。
// - 題は、印刷の間だけページの題にする（ブラウザーが、PDF のファイルの名前に使う）。片付けは文書の印刷（doc/export/print.ts）と
//   同じ形（afterprint・印刷の見た目が外れた時・人がページに戻った時・長めの時間）。
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import { fileBaseName } from '@/doc/export/model'
import { liveImages, liveSlides } from '../present/live'
import { type ImageSource, type PictureSlide, SlidePicture } from '../present/picture'
import { ChartThemeProvider, imageOf } from '../render'
import './print.css'

export const SLIDES_PRINT_ATTR = 'data-slides-print'
export const SLIDES_PRINTING_CLASS = 'slides-printing'
/** 印刷の幅（px）。紙の幅 13.333 in × 96 = 1280。 */
export const PRINT_WIDTH = 1280
/** 画像1枚を待つ時間（ミリ秒）。越えたら読めない画像として扱う。 */
export const IMAGE_WAIT_MS = 15_000
/** afterprint が来ないときに片付けるまでの時間。 */
export const PRINT_CLEANUP_FALLBACK_MS = 60_000
/** 印刷の間だけ head の最後に足す、名前なしの紙の大きさ（下の `pageStyle`）の印。 */
export const SLIDES_PAGE_STYLE_ATTR = 'data-slides-print-page'
/** 名前なしの紙の大きさ。print.css の名前つきのページ（`@page slides`）を知らない・使わないブラウザー（WebKit で未確認）でも、
 *  A4 に落ちて端が切れないように、印刷の間だけ足す。文書の印刷の `@page { size: A4 }` より後に置くので、こちらが勝つ。 */
export const SLIDES_PAGE_CSS = '@page { size: 13.333in 7.5in; margin: 0 }'

export interface RunSlidesPrint {
  artifactId: string
  doc: Y.Doc
  title: string
  /** 印刷の画面を開く窓（テストが差し替える）。 */
  win?: Window
  /** 画像の道（テストが差し替える）。 */
  imageSrc?: ImageSource
  /** 画像を読み込んで確かめる（テストが差し替える）。読めたら true。 */
  loadImage?(src: string): Promise<boolean>
  /** 画像を読み終えた時に、まだ同じデッキを開いているか（別のデッキへ移っていたら印刷しない）。 */
  isCurrent?(): boolean
}

export interface SlidesPrintResult {
  /** 印刷の画面に渡した名前。 */
  file: string
  /** 何枚を印刷用に描いたか。 */
  pages: number
  /** 読めなかった画像の数（代替の文字にした）。 */
  skippedImages: number
  /** スライドが無かった（印刷しない）。 */
  empty: boolean
  /** 画像を読む間に、別のデッキへ移った（印刷しない）。 */
  cancelled?: boolean
}

/** 画像を読み込み、描けるかを確かめる（時間を越えたら、読めない）。 */
export function loadImage(src: string, waitMs = IMAGE_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    img.decoding = 'async'
    const timer = setTimeout(() => finish(false), waitMs)
    let settled = false
    function finish(ok: boolean) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      img.onload = null
      img.onerror = null
      if (!ok) img.src = ''
      resolve(ok)
    }
    img.onload = () => {
      const decoded = img.decode?.()
      if (decoded)
        decoded.then(
          () => finish(true),
          () => finish(false),
        )
      else finish(true)
    }
    img.onerror = () => finish(false)
    img.src = src
  })
}

/** 並びの中の画像（添付の ID → 道）を集める。道が作れない画像は入れない（描く時に代替の文字になる）。 */
function imageSources(slides: readonly PictureSlide[], src: ImageSource): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const slide of slides) {
    for (const nodes of slide.slots.values()) {
      const img = imageOf(nodes)
      if (img && !out.has(img.attachment)) out.set(img.attachment, src(img.attachment))
    }
  }
  return out
}

/** 明るい方のテーマ（暗い画面の設定でも、紙は明るい）。 */
export function paperTheme(theme: string | undefined): string | undefined {
  return theme ? theme.replace(/-dark$/, '') : undefined
}

/** 印刷用の中身（ページにはまだ入れない）。描くのは React（文字は React が逃がす）。 */
export function buildSlidesPrintRoot(
  slides: readonly PictureSlide[],
  imageSrc: ImageSource,
): {
  root: HTMLElement
  react: Root
} {
  const root = document.createElement('div')
  root.className = 'slides-print'
  root.setAttribute(SLIDES_PRINT_ATTR, '')
  root.setAttribute('aria-hidden', 'true')
  root.lang = document.documentElement.lang || 'ja'
  const theme = paperTheme(document.documentElement.dataset.theme)
  if (theme) root.dataset.theme = theme
  const react = createRoot(root)
  flushSync(() => {
    // グラフも紙の色（明るい方）で描く（TQ-12）。
    react.render(
      <ChartThemeProvider value="light">
        {slides.map((slide, i) => (
          <section key={slide.key} className="slides-print-page" data-page={i + 1}>
            <SlidePicture slide={slide} width={PRINT_WIDTH} imageSrc={imageSrc} />
          </section>
        ))}
      </ChartThemeProvider>,
    )
  })
  return { root, react }
}

/** 済んでいない印刷の片付け（1つだけ）。 */
let pending: (() => void) | null = null

/** 並びを印刷用に描き、印刷の画面を開く。閉じたら、印刷用の中身を外し、ページの題を戻す。 */
export async function runSlidesPrint(input: RunSlidesPrint): Promise<SlidesPrintResult> {
  const win = input.win ?? window
  const base = fileBaseName(input.title, t('frame.untitled.slides'))
  // HTML のスライドは、まだ PDF に出さない（TG-5。M3〜M4 の間。出さない数は、押した時に知らせる。index.ts）。
  const slides = liveSlides(input.doc).filter((s) => s.html === undefined)
  if (slides.length === 0) return { file: `${base}.pdf`, pages: 0, skippedImages: 0, empty: true }

  // 画像を先に読み込んで確かめる。読めない画像は、道を渡さない（描く時に代替の文字になる）。
  const src = input.imageSrc ?? liveImages(input.artifactId)
  const load = input.loadImage ?? loadImage
  const wanted = imageSources(slides, src)
  const ok = new Set<string>()
  let skipped = 0
  await Promise.all(
    [...wanted].map(async ([id, url]) => {
      if (url && (await load(url))) ok.add(id)
      else skipped++
    }),
  )
  if (input.isCurrent && !input.isCurrent())
    return { file: `${base}.pdf`, pages: 0, skippedImages: skipped, empty: false, cancelled: true }
  const printSrc: ImageSource = (attachment) => (ok.has(attachment) ? src(attachment) : null)

  // 前の印刷の片付けが残っていれば、先に済ませる（題を戻し、見張りを外す）。
  pending?.()
  for (const old of document.querySelectorAll(`[${SLIDES_PRINT_ATTR}]`)) old.remove()
  const { root, react } = buildSlidesPrintRoot(slides, printSrc)
  document.body.append(root)
  // 画像を描き終えてから印刷する（確かめた画像なので、すぐ済む。描けない画像・終わらない描画は、上限の時間で進める）。
  let decodeTimer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all([...root.querySelectorAll('img')].map((img) => img.decode?.().catch(() => {}))),
    new Promise<void>((resolve) => {
      decodeTimer = setTimeout(resolve, IMAGE_WAIT_MS)
    }),
  ])
  clearTimeout(decodeTimer)
  for (const old of document.querySelectorAll(`[${SLIDES_PAGE_STYLE_ATTR}]`)) old.remove()
  const pageStyle = document.createElement('style')
  pageStyle.setAttribute(SLIDES_PAGE_STYLE_ATTR, '')
  pageStyle.media = 'print'
  pageStyle.textContent = SLIDES_PAGE_CSS

  const title = document.title
  let done = false
  const media = typeof win.matchMedia === 'function' ? win.matchMedia('print') : null
  const onMedia = (e: MediaQueryListEvent) => {
    if (!e.matches) cleanup()
  }
  const onBack = () => cleanup()
  let fallback: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    if (done) return
    done = true
    if (pending === cleanup) pending = null
    document.title = title
    document.body.classList.remove(SLIDES_PRINTING_CLASS)
    react.unmount()
    root.remove()
    pageStyle.remove()
    win.removeEventListener('afterprint', cleanup)
    media?.removeEventListener?.('change', onMedia)
    document.removeEventListener('pointerdown', onBack, true)
    document.removeEventListener('keydown', onBack, true)
    if (fallback !== undefined) clearTimeout(fallback)
  }
  pending = cleanup
  document.title = base
  document.head.append(pageStyle)
  document.body.classList.add(SLIDES_PRINTING_CLASS)
  win.addEventListener('afterprint', cleanup)
  media?.addEventListener?.('change', onMedia)
  try {
    win.print()
  } catch (error) {
    cleanup()
    throw error
  }
  // 片付けは afterprint（と、印刷の見た目が外れたとき）で行う。印刷の画面を待たずに print() が戻るブラウザーで、写す前に
  // 外さないように、すぐには片付けない（文書の印刷と同じ）。
  if (!done) {
    document.addEventListener('pointerdown', onBack, true)
    document.addEventListener('keydown', onBack, true)
    fallback = setTimeout(cleanup, PRINT_CLEANUP_FALLBACK_MS)
  }
  return { file: `${base}.pdf`, pages: slides.length, skippedImages: skipped, empty: false }
}
