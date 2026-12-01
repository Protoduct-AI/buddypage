// 版をそろえる（SPEC v07 S12）。
//
// - `@ironcalc/wasm` は、このパッケージだけが、版を固定（`^` なし）で持つ。ほかのパッケージは `@app/sheet/engine` から読む。
// - **シートの決まりの版に、IronCalc の版を入れる。** 画面はつなぐ時に `SHEET_RULES_TARGET` を名乗り、部屋は違えば書き込みを
//   断って読み直しを頼む（今の部屋の仕組み。TS-2 で `packages/shared` の決まりの版につなぐ）。版の写しにも `sheetRulesStamp()`
//   を入れる（どの版の決まりと IronCalc で作ったかが、後で分かるように）。
// - **IronCalc の版を上げるときは**、`IRONCALC_VERSION` と `IRONCALC_WASM_SHA256` と `SHEET_RULES_ENGINE` に新しい版を足して
//   `SHEET_RULES_TARGET` を進める（テストがそれを求める）。作業を1つ立てて、見本のブックで結果の差を報告する。
// このファイルは IronCalc を読み込まない（部屋と本体の Worker が読んでよい）。

/** 固定した IronCalc の版。package.json の版と、入っている版がこれと同じでないと、テストが落ちる。 */
export const IRONCALC_VERSION = '0.9.1'

/** 固定した wasm（`@ironcalc/wasm/wasm_bg.wasm`）の SHA-256。画面の束と計算の Worker の束の wasm も、これと同じであること。 */
export const IRONCALC_WASM_SHA256 = '04fa0f077d11782a30f5b6a47be91fb0e26a19f7efc403cbbc175a5cb85e9569'

/**
 * シートの決まりの版。決まり（セルの形、参照の形、断る関数、入力の読み替え、組み立て）か、IronCalc の版を変えたら、
 * 版を足して `SHEET_RULES_TARGET` を進める。
 *   first  TS-1 の決まり。IronCalc 0.9.1。部屋はシートへの書き込みを全部断っていた（TC-1 の間は `ROOM_RULES_VERSION` 1 を名乗った）。
 *   room   TS-2 の部屋の決まり（構造の場所と形の検査、同じキーを2つ足さない、上限、止める式の印 `crashMarks`、片づけ）。IronCalc 0.9.1。
 *          部屋は、シートの接続にこの版を名乗らせる（違えば編集できない）。版の写しの形にも入る。
 *   styles TS-5: シートのマップに、書式の配列 `styles` と列の幅のマップ `colWidths` を足した。IronCalc 0.9.1。前の版の画面は
 *          この2つを読まず、前の部屋は書かせないので、版をそろえる。
 */
export const SHEET_RULES = { first: 1, room: 2, styles: 3 } as const
export type SheetRulesVersion = (typeof SHEET_RULES)[keyof typeof SHEET_RULES]
export const SHEET_RULES_TARGET: SheetRulesVersion = SHEET_RULES.styles

/** 決まりの版ごとの IronCalc の版。今の版の値は `IRONCALC_VERSION` と同じであること（テスト）。 */
export const SHEET_RULES_ENGINE: Readonly<Record<SheetRulesVersion, string>> = { 1: '0.9.1', 2: '0.9.1', 3: '0.9.1' }

/** 版の写しに入れる印。 */
export function sheetRulesStamp(): { rules: SheetRulesVersion; engine: string } {
  return { rules: SHEET_RULES_TARGET, engine: SHEET_RULES_ENGINE[SHEET_RULES_TARGET] }
}
