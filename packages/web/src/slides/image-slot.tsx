// 画像の欄（TL-4）。画像の欄は「画像1つ」だけを持つ（`@app/slides` の欄の決まり）ので、文のエディターは使わない
// （文のエディターは空の段落を持ち、画像の後ろにも段落を足すため、欄の決まりに合わない）。中身は丸ごと置き換える
// （`setSlotNodes`。画像1つと代替の文字だけなので、同時の編集で困らない）。
//
// 上げるのは、文書の画像の仕組み（doc/images.ts。`POST /api/artifacts/<デッキ>/attachments`）。TL-4a（SPEC v07 5.5 L10）で、
// API がスライドのデッキにも上げさせるようになった。上げた画像の ID は、そのデッキの添付だけを指す（読むのも、そのデッキの
// 経路から）。直せない人（閲覧・コメント）には、ボタンを出さない（API も断る）。
import { MAX_ALT } from '@app/editor'
import { setSlotNodes } from '@app/slides'
import { ImageIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type * as Y from 'yjs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { t } from '@/i18n'
import {
  altFromName,
  checkImageFile,
  IMAGE_ACCEPT,
  type ImageProblem,
  ImageUploadError,
  imageProblemText,
  uploadImage,
} from '@/doc/images'
import { DECK_ORIGIN } from './deck'
import { imageOf, SlideImage } from './render'
import type { DocNode } from '@app/editor'

/** 断られた理由を、スライドの言葉に（文書の言葉は「この文書」と言うため、数・権限・ごみ箱だけ替える）。 */
export function slideImageProblemText(problem: ImageProblem): string {
  switch (problem) {
    case 'tooMany':
      return t('slides.image.tooMany')
    case 'forbidden':
      return t('slides.image.forbidden')
    case 'gone':
      return t('slides.image.gone')
    default:
      return imageProblemText(problem)
  }
}

export function ImageSlot({
  doc,
  artifactId,
  slideId,
  nodes,
  canType,
  label,
}: {
  doc: Y.Doc
  artifactId: string
  slideId: string
  nodes: readonly DocNode[]
  canType: boolean
  label: string
}) {
  const img = imageOf(nodes)
  const fileRef = useRef<HTMLInputElement>(null)
  const [alt, setAlt] = useState(img?.alt ?? '')
  useEffect(() => setAlt(img?.alt ?? ''), [img?.alt])

  const write = (next: { attachment: string; alt: string } | null) => {
    doc.transact(() => {
      setSlotNodes(
        doc,
        slideId,
        'image',
        next ? [{ type: 'image', attrs: { attachment: next.attachment, alt: next.alt || null } }] : [],
      )
    }, DECK_ORIGIN)
  }

  const upload = async (file: File) => {
    const problem = checkImageFile(file)
    if (problem) {
      toast.error(slideImageProblemText(problem))
      return
    }
    const id = toast.loading(t('doc.image.uploading', { percent: 0 }))
    try {
      const up = await uploadImage(artifactId, file, (percent) =>
        toast.loading(t('doc.image.uploading', { percent }), { id }),
      )
      write({ attachment: up.id, alt: altFromName(file.name) })
      toast.dismiss(id)
    } catch (err) {
      toast.error(
        err instanceof ImageUploadError && err.problem === 'limit'
          ? imageProblemText('limit', err.limitText)
          : slideImageProblemText(err instanceof ImageUploadError ? err.problem : 'failed'),
        { id },
      )
    }
  }

  return (
    <section
      aria-label={label}
      className="slide-image-slot relative grid h-full place-items-center overflow-hidden rounded-(--radius-box) bg-(--color-bg-sunken)"
      data-testid="slot-image"
    >
      {img ? (
        <SlideImage artifactId={artifactId} nodes={nodes} />
      ) : (
        <div className="grid place-items-center gap-2 text-(--color-text-sub)">
          <ImageIcon className="size-8" strokeWidth={1.5} aria-hidden="true" />
          <p className="text-small">{t('slides.image.empty')}</p>
        </div>
      )}
      {canType ? (
        <div className="slide-image-tools absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-2 rounded-(--radius-box) bg-(--color-bg-paper)/90 p-2 shadow-(--shadow-float)">
          <Button type="button" size="sm" onClick={() => fileRef.current?.click()}>
            {img ? t('slides.image.replace') : t('slides.image.pick')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept={IMAGE_ACCEPT}
            hidden
            aria-label={t('slides.image.pick')}
            data-testid="slot-image-file"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void upload(file)
            }}
          />
          {img ? (
            <>
              <Input
                aria-label={t('slides.image.alt')}
                placeholder={t('slides.image.alt')}
                value={alt}
                maxLength={MAX_ALT}
                className="h-8 min-w-0 flex-1"
                onChange={(e) => setAlt(e.currentTarget.value)}
                onBlur={() => {
                  if (alt !== img.alt) write({ attachment: img.attachment, alt })
                }}
              />
              <Button type="button" size="sm" variant="secondary" onClick={() => write(null)}>
                {t('slides.image.remove')}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
