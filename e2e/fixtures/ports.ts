// e2e のサーバーの番号（playwright.config.ts と同じ決め）。同じ Mac でほかの作業のテストと番号がぶつかるときは、
// `E2E_PORT_SHIFT` で全部をずらす（TL-5）。本物の Worker を使う e2e は、番号を直に書かずに、ここから読む（TL-6。
// 直に書いた e2e は、ずらしたときに、ずらしたサーバーを見つけられずに落ちていた）。
const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0

/** 2つ目のサーバー（本物の Worker と作り物の Access のログイン）。手で回すときだけ BOARD_E2E_BASE で別に立てたものを指せる。 */
export const REAL = process.env.BOARD_E2E_BASE ?? `http://127.0.0.1:${8798 + SHIFT}`
/** 3つ目のサーバー（部屋の行き先の形を切り替えられる Worker。doc-editor-real だけ）。 */
export const CONVERT = `http://127.0.0.1:${8799 + SHIFT}`
