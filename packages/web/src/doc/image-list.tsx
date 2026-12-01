// 文書の画像の一覧（T2b-5）: 上げた画像と、その使われ方。使っていない画像を、1つずつ・まとめて取り消す。
//
// - 使われ方はサーバーが決める（routes/attachments.ts の一覧。今の中身は部屋に、版は版の行に聞く）。画面は、
//   その答えで「取り消す」を出すかを決めるだけ（取り消せるかは、サーバーがもう一度確かめる）。
// - 版に入っている画像は取り消せない（版が欠けないように）。本文で使っている画像は、本文から外してから。
// - まとめての取り消しは、確かめの窓を出してから（取り消した画像は、上げ直すまで出せないため）。
// - 画像の縮みは、その文書の添付の経路（attachmentUrl）だけから描く。名前（記録だけ）は出さない。
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { t } from '@/i18n'
import {
  type DocImage,
  ImageRemoveError,
  attachmentUrl,
  cleanupImages,
  listImages,
  removeImage,
  removeProblemText,
} from './images'
import { formatBytes } from './text-binding'

interface Props {
  artifactId: string
  open: boolean
  onOpenChange(open: boolean): void
}

type Loaded = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; images: DocImage[]; limit: number }

const isUnused = (image: DocImage) => !image.inBody && !image.inVersion

export function ImageList({ artifactId, open, onOpenChange }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  const load = useCallback(async () => {
    setLoaded({ state: 'loading' })
    try {
      const answer = await listImages(artifactId)
      setLoaded({ state: 'ready', images: answer.images, limit: answer.limit })
    } catch {
      setLoaded({ state: 'failed' })
    }
  }, [artifactId])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const removeOne = async (image: DocImage) => {
    setBusy(image.id)
    try {
      await removeImage(artifactId, image.id)
      toast.success(t('doc.images.removed'))
    } catch (err) {
      toast.error(removeProblemText(err instanceof ImageRemoveError ? err.problem : 'failed'))
    } finally {
      setBusy(null)
      await load()
    }
  }

  const removeUnused = async () => {
    setBusy('all')
    try {
      const { removed } = await cleanupImages(artifactId)
      toast.success(t('doc.images.cleaned', { count: removed }))
    } catch (err) {
      toast.error(removeProblemText(err instanceof ImageRemoveError ? err.problem : 'failed'))
    } finally {
      setBusy(null)
      await load()
    }
  }

  const unused = loaded.state === 'ready' ? loaded.images.filter(isUnused).length : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl" data-testid="doc-image-list">
        <DialogHeader>
          <DialogTitle>{t('doc.images.title')}</DialogTitle>
          <DialogDescription>{t('doc.images.body')}</DialogDescription>
        </DialogHeader>
        {loaded.state === 'loading' ? (
          <p role="status" className="text-small text-(--color-text-sub)">
            {t('doc.images.loading')}
          </p>
        ) : loaded.state === 'failed' ? (
          <p role="alert" className="text-small text-destructive">
            {t('doc.images.loadFailed')}
          </p>
        ) : loaded.images.length === 0 ? (
          <p className="text-small text-(--color-text-sub)">{t('doc.images.empty')}</p>
        ) : (
          <div className="grid gap-3">
            <p className="text-small text-(--color-text-sub)" data-testid="doc-image-count">
              {t('doc.images.count', { count: loaded.images.length, limit: loaded.limit })}
            </p>
            <ul className="grid max-h-[50vh] gap-2 overflow-y-auto" aria-label={t('doc.images.title')}>
              {loaded.images.map((image, i) => {
                const n = i + 1
                const status = image.inBody
                  ? t('doc.images.inBody')
                  : image.inVersion
                    ? t('doc.images.inVersion')
                    : t('doc.images.unused')
                const src = attachmentUrl(artifactId, image.id)
                return (
                  <li
                    key={image.id}
                    className="flex items-center gap-3 rounded-(--radius-box) bg-(--color-bg-sunken) p-2"
                    data-testid="doc-image-item"
                    data-attachment={image.id}
                    aria-label={`${t('doc.images.itemLabel', { n })}: ${status}`}
                  >
                    {src ? (
                      <img
                        src={src}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="size-14 flex-none rounded-(--radius-item) bg-(--color-bg-paper) object-contain"
                      />
                    ) : null}
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="text-ui">{status}</span>
                      <span className="text-small text-(--color-text-sub)">{formatBytes(image.sizeBytes)}</span>
                    </div>
                    {isUnused(image) ? (
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={t('doc.images.removeLabel', { n })}
                        disabled={busy !== null}
                        onClick={() => void removeOne(image)}
                      >
                        {t('doc.images.remove')}
                      </Button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        <DialogFooter>
          {unused > 0 ? (
            <Button
              type="button"
              variant="destructive"
              disabled={busy !== null}
              onClick={() => setConfirming(true)}
              data-testid="doc-image-cleanup"
            >
              {t('doc.images.cleanup', { count: unused })}
            </Button>
          ) : null}
          <Button type="button" variant="quiet" onClick={() => onOpenChange(false)}>
            {t('doc.images.close')}
          </Button>
        </DialogFooter>
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('doc.images.cleanupConfirm.title', { count: unused })}</AlertDialogTitle>
              <AlertDialogDescription>{t('doc.images.cleanupConfirm.body')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  setConfirming(false)
                  void removeUnused()
                }}
              >
                {t('doc.images.remove')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
