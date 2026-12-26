// 上の帯の「要素を足す」メニュー（TJ-5。SPEC_slides_ext_v03 の 4.1・4.4）。HTML のスライドを直している時だけ出す。
//
// - 文字・四角・丸・線（横・縦）・画像・グラフ。決まった文字の要素を、ソースの末尾（一番外）に丸ごと入れる（ops.ts）。
// - 画像は、添付を選んで上げてから足す（`alt` は空。板の「代わりの文字」で書く）。グラフは見本の数字で、1枚に 8 個まで。
// - 足したら、その要素を選ぶ（文字なら、すぐ打てる。overlay.tsx）。閉じた後の焦点は覆いへ（Radix の既定を止める）。
//   足せない時（閉じていないタグ・上限）は、覆いが理由を出し、焦点はメニューのボタンへ戻る。
import { ChartColumn, Circle, Image, Minus, Square, SquarePlus, Type } from 'lucide-react'
import { type ComponentType, useRef } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { checkImageFile, IMAGE_ACCEPT, ImageUploadError, imageProblemText, uploadImage } from '@/doc/images'
import { ToolButton } from '@/doc/toolbar/parts'
import { t } from '@/i18n'
import { slideImageProblemText } from '../image-slot'
import { chartSample } from '../toolbar'
import type { AddKind } from './ops'
import type { HtmlAdder } from './overlay'

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>

const ITEMS: readonly { kind: AddKind; key: Parameters<typeof t>[0]; Icon: Icon }[] = [
  { kind: 'text', key: 'slides.html.adjust.addText', Icon: Type },
  { kind: 'rect', key: 'slides.html.adjust.addRect', Icon: Square },
  { kind: 'circle', key: 'slides.html.adjust.addCircle', Icon: Circle },
  { kind: 'hline', key: 'slides.html.adjust.addHline', Icon: Minus },
  { kind: 'vline', key: 'slides.html.adjust.addVline', Icon: VerticalLine },
  { kind: 'image', key: 'slides.html.adjust.addImage', Icon: Image },
  { kind: 'chart', key: 'slides.html.adjust.addChart', Icon: ChartColumn },
]

function VerticalLine({ className }: { className?: string }) {
  return <Minus aria-hidden="true" className={className} style={{ transform: 'rotate(90deg)' }} />
}

export interface HtmlAddMenuProps {
  adder: HtmlAdder | null
  artifactId: string
  showLabel: boolean
}

export function HtmlAddMenu({ adder, artifactId, showLabel }: HtmlAddMenuProps) {
  const added = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const add = (kind: AddKind, opts?: { imageId?: string }) => {
    if (!adder) return false
    const res = adder.add(kind, {
      ...opts,
      ...(kind === 'text' ? { text: t('slides.html.adjust.addTextSample') } : {}),
      ...(kind === 'chart' ? { chart: chartSample() } : {}),
    })
    return res.ok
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
      toast.dismiss(id)
      add('image', { imageId: up.id })
    } catch (err) {
      toast.error(
        err instanceof ImageUploadError && err.problem === 'limit'
          ? imageProblemText('limit', err.limitText)
          : slideImageProblemText(err instanceof ImageUploadError ? err.problem : 'failed'),
        { id },
      )
    }
  }

  const charts = adder?.canChart() ?? false

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton
            tool="html-add"
            label={t('slides.html.adjust.add')}
            showLabel={showLabel}
            enabled={adder !== null}
            aria-haspopup="menu"
            data-testid="slides-html-add"
          >
            <SquarePlus aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-48 p-1.5"
          onCloseAutoFocus={(event) => {
            if (!added.current) return
            added.current = false
            event.preventDefault()
          }}
        >
          <DropdownMenuLabel className="text-caption text-muted-foreground">
            {t('slides.html.adjust.addMenu')}
          </DropdownMenuLabel>
          {ITEMS.map(({ kind, key, Icon }) => (
            <DropdownMenuItem
              key={kind}
              disabled={kind === 'chart' && !charts}
              data-testid={`slides-html-add-${kind}`}
              onSelect={() => {
                if (kind === 'image') {
                  fileRef.current?.click()
                  return
                }
                added.current = add(kind)
              }}
            >
              <Icon aria-hidden="true" className="size-4" />
              {t(key)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={fileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        aria-label={t('slides.html.adjust.addImagePick')}
        data-testid="slides-html-add-file"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void upload(file)
        }}
      />
    </>
  )
}
