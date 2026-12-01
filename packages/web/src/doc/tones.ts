// 人の色（トークンの4色）。上の帯の丸いアイコン（shell/topbar/parts.tsx の colorOf）と、同じ人に同じ色が付くように、
// 同じ並びと同じ計算にしてある（帯の部品は T1-6b の持ち物なので、ここで線と文字の色も持つ）。
// 色だけで人を分けない: カーソルには、いつも名前の札を付ける。
// `wash` は、その人が選んだ範囲の薄い色（文書のエディター。T2a-5）。
const TONES = [
  { bg: 'bg-(--color-person-matsuba)', text: 'text-(--color-person-matsuba)', wash: 'bg-(--color-person-matsuba)/20' },
  { bg: 'bg-(--color-person-akane)', text: 'text-(--color-person-akane)', wash: 'bg-(--color-person-akane)/20' },
  { bg: 'bg-(--color-person-kuchiba)', text: 'text-(--color-person-kuchiba)', wash: 'bg-(--color-person-kuchiba)/20' },
  { bg: 'bg-(--color-person-asagi)', text: 'text-(--color-person-asagi)', wash: 'bg-(--color-person-asagi)/20' },
] as const

/** エージェントの色（人の4色と分ける。名前の札にも「エージェント」と書く）。 */
export const AGENT_TONE = {
  bg: 'bg-(--color-agent)',
  text: 'text-(--color-agent)',
  wash: 'bg-(--color-agent-wash)',
} as const

export function toneOf(id: string): (typeof TONES)[number] {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return TONES[hash % TONES.length]
}
