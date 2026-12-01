// 外枠（上の帯）と、中の画面（文書・ボード。T1-9）が分け合う状態。
//
// 中の画面は `useArtifactFrame()` で、次を読む・知らせる:
//   artifact / me / role      いま開いているもの（GET /api/artifacts/:id）、自分、役割（目安。本当の判定はサーバー）
//   mode, canEdit             編集できる人が「閲覧する」を選ぶと mode は 'view'。canEdit は「打てるか」の目安
//   reportStatus(status, retry?)   部屋の様子（保存済み・再接続中・つながらない・保存できない）を帯に出す
//   reportPeople(people)      開いている人（部屋のカーソルの相手）を帯の丸いアイコンに出す
//   applyTitle(title, metaRev?)    部屋から届いた題の変更を帯に出す（オーナーが題を直したとき）
//   reload()                  開いているものを読み直す（権限が変わったと部屋が言ったときなど）
import type { ArtifactRole } from '@app/shared'
import { createContext, useContext } from 'react'
import type { ArtifactInfo, MeUser } from './api'

/** 部屋の様子。null は「まだ何も言われていない」（帯に何も出さない）。 */
export type ConnectionStatus = 'saved' | 'saving' | 'reconnecting' | 'offline' | 'save-failed'

/** 開いている人。人は丸、エージェントは角の丸い四角で出す（色だけで分けない。名前と「エージェント」の字も出す）。 */
export interface PresencePerson {
  id: string
  name: string | null
  kind: 'person' | 'agent'
}

export type FrameMode = 'edit' | 'view'

export interface ArtifactFrame {
  artifact: ArtifactInfo | null
  me: MeUser | null
  role: ArtifactRole | null
  mode: FrameMode
  canEdit: boolean
  reportStatus: (status: ConnectionStatus | null, retry?: () => void) => void
  reportPeople: (people: PresencePerson[]) => void
  applyTitle: (title: string, metaRev?: number) => void
  reload: () => void
}

const noop = () => {}

export const ArtifactFrameContext = createContext<ArtifactFrame>({
  artifact: null,
  me: null,
  role: null,
  mode: 'edit',
  canEdit: false,
  reportStatus: noop,
  reportPeople: noop,
  applyTitle: noop,
  reload: noop,
})

export const useArtifactFrame = () => useContext(ArtifactFrameContext)
