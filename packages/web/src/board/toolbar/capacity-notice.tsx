// ボードの構造の数の知らせ（T3a-6。SPEC v06 R14 の (5)。T3a-2 の報告 5b）。
// - `near`（8 割から）: 「もうすぐいっぱい」。閉じられる（同じ段のうちは、閉じたら出さない）。
// - `full`（上限に達した、または書き込みが「いっぱい」で断られた）: 「いっぱい。複製して続ける」。
// 「軽くする」（TC-2）: 編集の人に出す。今の中身だけの文書に部屋が入れ替え、続けて描ける（doc/compact.tsx）。
// 「複製して続ける」は、外枠と同じ複製の経路（`frameApi.duplicate`。複製したばかりのボードは今の要素だけから始まり、書ける。
// T3a-2 の R14）で複製し、新しいボードを開く。複製できる役割の人だけにボタンを出す。
// 文書（T2b-17。SPEC v08 2f 章 F14）も、この部品を `kind="doc"` で使う。文書は軽くできないので「軽くする」は出さず、主の
// ボタン（黒地）は「複製して続ける」。複製に写らないもの（コメント・版の履歴・共有など）を、知らせの中に書く。
import { type ArtifactRole, canRole } from '@app/shared'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { CompactButton } from '@/doc/compact'
import { type MessageKey, t } from '@/i18n'
import { type ArtifactInfo, artifactPathOf, frameApi } from '@/shell/topbar/api'

export interface CapacityNoticeProps {
  artifactId: string
  /** どの種類の知らせか（言葉とボタンが変わる）。既定はボード。 */
  kind?: 'board' | 'doc'
  level: 'near' | 'full'
  role: ArtifactRole | null
  onDismiss(): void
  /** 複製する（テストだけが差し替える。本体は外枠と同じ `frameApi.duplicate`）。 */
  duplicateBoard?: (artifactId: string) => Promise<Pick<ArtifactInfo, 'id' | 'kind'>>
}

const WORDS = {
  board: {
    nearTitle: 'board.capacity.nearTitle',
    nearBody: 'board.capacity.nearBody',
    fullTitle: 'board.capacity.fullTitle',
    fullBody: 'board.capacity.fullBody',
    duplicate: 'board.capacity.duplicate',
    dismiss: 'board.capacity.dismiss',
    failed: 'board.capacity.failed',
  },
  doc: {
    nearTitle: 'doc.capacity.nearTitle',
    nearBody: 'doc.capacity.nearBody',
    fullTitle: 'doc.capacity.fullTitle',
    fullBody: 'doc.capacity.fullBody',
    duplicate: 'doc.capacity.duplicate',
    dismiss: 'doc.capacity.dismiss',
    failed: 'doc.capacity.failed',
  },
} as const satisfies Record<'board' | 'doc', Record<string, MessageKey>>

export function CapacityNotice({
  artifactId,
  kind = 'board',
  level,
  role,
  onDismiss,
  duplicateBoard = frameApi.duplicate,
}: CapacityNoticeProps) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const full = level === 'full'
  const words = WORDS[kind]
  const doc = kind === 'doc'
  const title = t(full ? words.fullTitle : words.nearTitle)
  const duplicate = () => {
    setBusy(true)
    duplicateBoard(artifactId).then(
      (copy) => {
        setBusy(false)
        navigate(artifactPathOf(copy))
      },
      () => {
        setBusy(false)
        toast.error(t(words.failed))
      },
    )
  }
  return (
    <section
      role={full ? 'alert' : 'status'}
      aria-label={title}
      data-testid={`${kind}-capacity-${level}`}
      // 文書は本文の上の並び（浮かせない）に出すので、影を付けない。ボードは絵の上に浮かせる。
      className={`grid gap-3 rounded-(--radius-box) px-5 py-4 ${doc ? '' : 'shadow-(--shadow-float)'} ${full ? 'bg-(--color-warn-wash)' : doc ? 'bg-(--color-bg-sunken)' : 'bg-(--color-bg-paper)'}`}
    >
      <p className="text-ui font-semibold">{title}</p>
      <p className="text-small text-(--color-text-sub)">{t(full ? words.fullBody : words.nearBody)}</p>
      {doc ? <p className="text-small text-(--color-text-sub)">{t('doc.capacity.notCopied')}</p> : null}
      <div className="flex flex-wrap gap-2">
        {!doc && role && canRole(role, 'content.edit') ? <CompactButton artifactId={artifactId} /> : null}
        {role && canRole(role, 'artifact.duplicate') ? (
          <Button type="button" variant={doc ? 'default' : 'secondary'} onClick={duplicate} disabled={busy}>
            {t(words.duplicate)}
          </Button>
        ) : null}
        <Button type="button" variant="secondary" onClick={onDismiss}>
          {t(words.dismiss)}
        </Button>
      </div>
    </section>
  )
}
