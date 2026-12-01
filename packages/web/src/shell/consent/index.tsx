// 同意の画面の入口（T1-8a1）。道は /consent、/oauth/authorize（router.tsx。触らない）。
// サーバーが HTML に埋めた中身（view.ts）を1回だけ読んで、描く。追加の API は呼ばない。
import { useState } from 'react'
import { ConsentScreen } from './ConsentScreen'
import { readConsentView } from './view'

export function Component() {
  const [view] = useState(() => readConsentView())
  return <ConsentScreen view={view} />
}
