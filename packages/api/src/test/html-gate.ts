// テストで HTML のスライドの門を開け閉めする（M2・M3。SPEC_slides_ext_v03 5.4）。M3 から本番の設定（`SLIDES_RULES_TARGET`）は
// html（4）で、部屋も本体も開いている。閉じた門の動き（版 3 の部屋。M3 より前・前のコードへ戻した時）を見るテストは、部屋を
// 版 3（`CLOSED_TUNING`）にし、本体の門も閉じる（`shutHtmlGate`）。替えたら `afterEach(closeHtmlGate)` で本番の版に戻す。

import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import type { RoomTuning } from '../room/room'
import { slidesGate } from '../slides/gate'
import { SLIDES_LIMITS, type SlidesLimits } from '../slides/check'

/** 部屋を版 4（html）にする tuning。 */
export const HTML_TUNING: Partial<RoomTuning> = { slidesRules: SLIDES_RULES.html }

/** 部屋を版 5（html_only。型のスライドをやめた版。TJ-10）にする tuning。 */
export const HTML_ONLY_TUNING: Partial<RoomTuning> = { slidesRules: SLIDES_RULES.html_only }

/** 本体の門を版 5（html_only）にする（TJ-10。読む口が型の版をメモリーで HTML にする）。 */
export function htmlOnlyGate(): void {
  slidesGate.rules = SLIDES_RULES.html_only
}

/** 部屋を版 3（notes。HTML の門が閉じた版）にする tuning（M3）。 */
export const CLOSED_TUNING: Partial<RoomTuning> = { slidesRules: SLIDES_RULES.notes }

/** 部屋の検査（`slidesRules`）を直に呼ぶときの、HTML を開けた上限。 */
export const HTML_OPEN_LIMITS: SlidesLimits = { ...SLIDES_LIMITS, htmlEnabled: true }

/** 本体の門を開ける。 */
export function openHtmlGate(): void {
  slidesGate.rules = SLIDES_RULES.html
}

/** 本体の門を版 3（notes）にして閉じる（M3）。 */
export function shutHtmlGate(): void {
  slidesGate.rules = SLIDES_RULES.notes
}

/** 本体の門を本番の版（`SLIDES_RULES_TARGET`。M3 から開いている）に戻す。 */
export function closeHtmlGate(): void {
  slidesGate.rules = SLIDES_RULES_TARGET
}
