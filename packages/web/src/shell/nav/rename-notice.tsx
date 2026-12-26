// 左のメニューの、1回だけの知らせ（閉じられる。SPEC_projects 4.4）。
// - 切り替えが `off` の間（10章「切り替えと画面」）: T1 の「ピン留めは『スター』に」だけ（`StarRenameNotice`。今の場所、今の鍵）。
// 以下は、切り替えが `on` のときだけ:
// - 名前が替わったこと:「ピン留めは『スター』に、フォルダは『プロジェクト』に」（T1 の「ピン留めは『スター』に」に、T4a で
//   フォルダの分を足した。プロジェクトの分は新しいので鍵を替えて出す。T1 の知らせを閉じた人には、スターの分を省いて
//   「フォルダは『プロジェクト』に」だけを出す）。
// - 新しく作れなくなったこと（上限 `topFolders` が 0 の組織で、プロジェクトがあるとき）。名前替えの知らせとは別の鍵で、
//   名前替えの知らせを閉じた人にも出す（作れなくなる日は、名前替えの日より後になりうる。v06）。
// 閉じたことは、このブラウザーに覚える（サーバーの設定には入れない。消えても、もう一度出るだけ）。
import { storageKey } from '@app/shared'
import { X } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@/i18n'

export const RENAME_NOTICE_KEY = storageKey('notice-projects-renamed')
/** T1 の「ピン留めは『スター』に」の知らせを閉じた印。`on` では読むだけ（スターの分を、もう一度は言わない）。 */
export const STAR_RENAME_NOTICE_KEY = storageKey('notice-star-renamed')
export const CREATE_CLOSED_NOTICE_KEY = storageKey('notice-projects-create-closed')

function wasDismissed(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/** `onDismissed`: 閉じた後に焦点を置く所へ移す（閉じるボタンが消えて、焦点が頁の頭に落ちないように。WCAG 2.4.3）。 */
function OnceNotice({
  storeKey,
  text,
  testId,
  onDismissed,
}: {
  storeKey: string
  text: string
  testId: string
  onDismissed?: () => void
}) {
  const [hidden, setHidden] = useState(() => wasDismissed(storeKey))
  if (hidden) return null
  const dismiss = () => {
    try {
      localStorage.setItem(storeKey, '1')
    } catch {
      /* 覚えられなくても、この画面の間は閉じる */
    }
    setHidden(true)
    onDismissed?.()
  }
  return (
    <div
      data-testid={testId}
      className="mx-1 mb-1.5 flex items-start gap-1 rounded-(--radius-box) bg-(--color-bg-sunken) py-1 pr-1 pl-(--size-nav-pad) text-caption text-(--color-text-sub)"
    >
      <p className="min-w-0 flex-1 py-1.5 break-words">{text}</p>
      <IconButton label={t('nav.starRenamedDismiss')} size="icon-sm" className="flex-none" onClick={dismiss}>
        <X className="size-4" aria-hidden="true" />
      </IconButton>
    </div>
  )
}

/** T1 の知らせ（切り替えが `off` の間。スターの見出しの下）。 */
export function StarRenameNotice({ onDismissed }: { onDismissed?: () => void }) {
  return (
    <OnceNotice
      storeKey={STAR_RENAME_NOTICE_KEY}
      text={t('nav.starRenamed')}
      testId="star-rename-notice"
      onDismissed={onDismissed}
    />
  )
}

export function RenameNotice({ onDismissed }: { onDismissed?: () => void }) {
  return (
    <OnceNotice
      storeKey={RENAME_NOTICE_KEY}
      text={wasDismissed(STAR_RENAME_NOTICE_KEY) ? t('nav.foldersRenamed') : t('nav.projectsRenamed')}
      testId="rename-notice"
      onDismissed={onDismissed}
    />
  )
}

export function CreateClosedNotice({ onDismissed }: { onDismissed?: () => void }) {
  return (
    <OnceNotice
      storeKey={CREATE_CLOSED_NOTICE_KEY}
      text={t('nav.projectsCreateClosed')}
      testId="create-closed-notice"
      onDismissed={onDismissed}
    />
  )
}
