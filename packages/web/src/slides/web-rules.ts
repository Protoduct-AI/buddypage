// 部屋の外（一覧の「新しいデッキ」・承認の画面）で見る、スライドの決まりの版（TJ-12）。部屋の中は、部屋が名乗る版で分ける。
// 既定は `SLIDES_RULES_TARGET`（今は 4）。M4 で行き先を 5 に上げると、本体の門（`slidesGate.rules`）と一緒に替わる。
// テストだけが替える。一覧のかたまりに `@app/slides` を入れないため、このファイルは `@app/shared` だけを読む。
import { SLIDES_RULES_TARGET, slidesHtmlOnly } from '@app/shared'

/** 部屋の外で見る、スライドの決まりの版（テストが替える）。 */
export const slidesWeb: { rules: number } = { rules: SLIDES_RULES_TARGET }

/** 部屋の外で、型のスライドをやめたか（版 5）。 */
export const webSlidesHtmlOnly = (): boolean => slidesHtmlOnly(slidesWeb.rules)
