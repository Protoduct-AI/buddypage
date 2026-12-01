// 作るメニューに出す種類（TP-4 × TC-3）。組織の管理者が「ページ」を切った組織では、ページを出さない（作る経路は API も
// 403 `pages_off` で断る。今あるページは、役割のある人が開ける）。設定は `GET /api/me` の `pagesEnabled`（作る経路と同じ
// 既定の組織）。無い（古いサーバー、読めない）ときは、今までどおり全部出す（断るのは API）。
import type { ArtifactKind } from '@app/shared'
import { useEffect, useState } from 'react'
import { CREATABLE_KINDS } from '@/lib/kinds'
import { listApi } from './api'

export function creatableKinds(me: { pagesEnabled?: unknown } | null | undefined): readonly ArtifactKind[] {
  return me?.pagesEnabled === false ? CREATABLE_KINDS.filter((k) => k !== 'page') : CREATABLE_KINDS
}

export function useCreatableKinds(): readonly ArtifactKind[] {
  const [kinds, setKinds] = useState<readonly ArtifactKind[]>(CREATABLE_KINDS)
  useEffect(() => {
    let live = true
    listApi.me().then(
      (me) => live && setKinds(creatableKinds(me)),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  return kinds
}
