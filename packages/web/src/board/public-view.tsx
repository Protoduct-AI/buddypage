// 公開リンクの画面のボード（読むだけ。SPEC v06 2.5 の表の1行目。T3a-5）。shell/public が、ボードのときだけ読み込む（束を分ける）。
//
// 中身は、サーバーが決まった項目だけにした要素（`content.elements`。T3a-2 の publicBoard）。ここでも同じ決まり（`checkElement`）で
// 確かめ、合わない要素は出さない（3か所で切る）。部屋にはつながない。Excalidraw の読むだけの表示（viewModeEnabled）で出す。
import './guards-install'
import '@excalidraw/excalidraw/index.css'
import './board.css'
import { LOCALE_INFO } from '@app/shared'
import { checkElement, isElementLike } from '@app/board'
import { Excalidraw, restoreElements } from '@excalidraw/excalidraw'
import { useEffect, useMemo } from 'react'
import { getLocale } from '@/i18n'
import { preloadBoardFonts } from './fonts'

type ExProps = React.ComponentProps<typeof Excalidraw>
type ExElements = NonNullable<Parameters<typeof restoreElements>[0]>

/**
 * 公開の中身から、出してよい要素だけを取る（決まりに合わない要素は出さない）。公開の中身は生きた要素だけで、版の印
 * （version・versionNonce・isDeleted）を持たない（T3a-2 の publicBoard）ので、決まりで見る前に、決まった値で補う。
 */
export function publicElements(raw: unknown[]): ExElements {
  const ok = raw
    .filter(isElementLike)
    .map((v) => ({ ...v, version: 1, versionNonce: 0, isDeleted: false }))
    .filter((v) => checkElement(v, v.id).length === 0)
  return restoreElements(ok as unknown as ExElements, null, { refreshDimensions: false, repairBindings: true })
}

const UI_OPTIONS: ExProps['UIOptions'] = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    saveAsImage: false,
    toggleTheme: null,
  },
  tools: { image: false },
}

export default function PublicBoardView({ elements }: { elements: unknown[] }) {
  const shown = useMemo(() => publicElements(elements), [elements])
  useEffect(() => {
    void preloadBoardFonts()
  }, [])
  return (
    <div
      className="board-canvas relative h-[70dvh] min-h-80 overflow-clip rounded-(--radius-section)"
      data-public-board
    >
      <Excalidraw
        initialData={{
          elements: shown,
          appState: { viewBackgroundColor: 'transparent' },
          scrollToContent: true,
        }}
        viewModeEnabled
        gridModeEnabled
        langCode={LOCALE_INFO[getLocale()].excalidraw}
        UIOptions={UI_OPTIONS}
        validateEmbeddable={() => false}
        renderEmbeddable={() => null}
        aiEnabled={false}
        handleKeyboardGlobally={false}
        autoFocus={false}
      />
    </div>
  )
}
