// アイコンの名前だけ（決まりの検査 rules.ts と、頼み方の確かめ request.ts が使う。要素を作る部品には頼らない）。
import { ICON_STROKES } from './icons.generated'

/** アイコンの名前。 */
export type IconName = keyof typeof ICON_STROKES

/** 使えるアイコンの名前（案内に出す順）。 */
export const BOARD_ICON_NAMES = Object.keys(ICON_STROKES) as readonly IconName[]

const NAME_SET = new Set<string>(BOARD_ICON_NAMES)

export function isIconName(v: unknown): v is IconName {
  return typeof v === 'string' && NAME_SET.has(v)
}
