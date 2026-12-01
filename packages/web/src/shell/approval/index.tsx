// 承認の画面の入口（T1-8b）。道は /approvals/:id（router.tsx。触らない）。
// router.tsx は、このファイルの `Component` を、開いたときに読み込む。
import { useParams } from 'react-router'
import { ApprovalScreen } from './ApprovalScreen'

export function Component() {
  const { id } = useParams()
  return <ApprovalScreen id={id ?? ''} />
}
