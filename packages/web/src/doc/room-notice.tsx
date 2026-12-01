// 部屋とのつながりの「読み込み中」と「止まった理由」（文書・ボード共通）。
// SPEC 6.2「閉じるコードと画面の動き」、T1-4b の画面の状態（signed-out・forbidden・retrying など）。
// 帯（外枠）には短い言葉だけが出るので、何をすればよいかは、ここに文で出す。
import { LIMITS } from '@app/shared'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { t } from '@/i18n'
import { formatBytes } from './text-binding'
import type { StoppedStatus } from './use-room'

/** つながるまでの「読み込み中」（T1-4c: 大勢が一斉につなぐと、5 MiB で4〜5秒かかる）。 */
export function RoomLoading({ variant }: { variant: 'doc' | 'board' }) {
  return (
    <div aria-busy="true" className={variant === 'doc' ? 'grid gap-4 pt-2' : 'grid h-full place-items-center'}>
      <p role="status" className={variant === 'doc' ? 'sr-only' : 'text-small text-muted-foreground'}>
        {t('doc.loading')}
      </p>
      {variant === 'doc' ? (
        <>
          <Skeleton className="h-4 w-full rounded-(--radius-chip)" />
          <Skeleton className="h-4 w-5/6 rounded-(--radius-chip)" />
          <Skeleton className="h-4 w-2/3 rounded-(--radius-chip)" />
        </>
      ) : null}
    </div>
  )
}

const reloadPage = () => window.location.reload()

/** 止まった理由と、できること。読み上げにすぐ伝える（role="alert"）。 */
export function RoomStopped({ status, onReconnect }: { status: StoppedStatus; onReconnect: () => void }) {
  const view = (() => {
    switch (status) {
      case 'signed-out':
        return {
          title: t('doc.room.signedOut.title'),
          body: t('doc.room.signedOut.body'),
          actions: (
            <>
              <Button asChild variant="secondary">
                <a href="/" target="_blank" rel="noopener noreferrer">
                  {t('doc.room.signedOut.login')}
                </a>
              </Button>
              <Button type="button" onClick={onReconnect}>
                {t('doc.room.reconnect')}
              </Button>
            </>
          ),
        }
      case 'forbidden':
        return { title: t('doc.room.forbidden.title'), body: t('doc.room.forbidden.body'), actions: null }
      case 'too-large':
        return {
          title: t('doc.room.tooLarge.title'),
          body: t('doc.room.tooLarge.body', { limit: formatBytes(LIMITS.artifactBytes) }),
          actions: (
            <Button type="button" variant="secondary" onClick={reloadPage}>
              {t('doc.room.reload')}
            </Button>
          ),
        }
      case 'reload-required':
        return {
          title: t('doc.room.reloadRequired.title'),
          body: t('doc.room.reloadRequired.body'),
          actions: (
            <Button type="button" onClick={reloadPage}>
              {t('doc.room.reload')}
            </Button>
          ),
        }
    }
  })()
  return (
    <div role="alert" className="grid gap-2 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4">
      <p className="text-ui font-semibold">{view.title}</p>
      <p className="text-small text-(--color-text-sub)">{view.body}</p>
      {view.actions ? <div className="mt-2 flex flex-wrap gap-2">{view.actions}</div> : null}
    </div>
  )
}

/** 部屋が編集を止めている・つなぎ直している、の短い知らせ（打てないときに理由を出す）。 */
export function RoomHint({ text }: { text: string }) {
  return (
    <p role="status" className="text-small text-muted-foreground">
      {text}
    </p>
  )
}
