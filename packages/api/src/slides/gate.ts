// HTML のスライド・テーマ・共通の CSS の門（M2。SPEC_slides_ext_v03 5.4）。本体（Worker）の道具・経路が、部屋に頼む前に見る版。
//
// 部屋は自分の版（`RoomTuning.slidesRules`。既定は `SLIDES_RULES_TARGET`）から、本体はここの `slidesGate.rules` から、
// どちらも `@app/shared` の `htmlSlidesEnabled` 1つで判じる。M3 で `SLIDES_RULES_TARGET` を html（4）に上げ、両方がそろって開いた。
// 門を閉じた形（版 3。M3 の前、または戻したあと）は、テストが `slidesGate.rules` と tuning を notes にして確かめる。

import { htmlSlidesEnabled, SLIDES_RULES_TARGET, slidesHtmlOnly } from '@app/shared'

export const slidesGate: { rules: number } = { rules: SLIDES_RULES_TARGET }

/** 本体で、HTML を書いてよいか。 */
export const workerHtmlEnabled = (): boolean => htmlSlidesEnabled(slidesGate.rules)

/** 本体で、型のスライドをやめたか（TJ-10。版 5。読む口が型の版をメモリーで HTML にする）。 */
export const workerHtmlOnly = (): boolean => slidesHtmlOnly(slidesGate.rules)
