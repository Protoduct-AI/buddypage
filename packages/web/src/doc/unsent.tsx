// 部屋に断られて手元の文書を捨てたときに、手元にしか無かった文字を見せる（完了の条件 (2)。T2a-5）。
// 文字は、読むだけの欄に、文字としてだけ出す（HTML にしない）。写す・閉じるは、キーボードで届く。
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'

export function UnsentText({
  text,
  onDismiss,
  title = t('doc.unsent.title'),
  body = t('doc.unsent.body'),
}: {
  text: string
  onDismiss: () => void
  /** 見出しと説明（スライドの画面が、消されたスライドの文に使う。TL-4）。無ければ文書の言葉。 */
  title?: string
  body?: string
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // 写せない（権限が無い）: 欄の文字を選べば、手で写せる。
      setCopied(false)
    }
  }
  return (
    <section
      role="alert"
      aria-label={title}
      className="grid gap-3 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4"
    >
      <p className="text-ui font-semibold">{title}</p>
      <p className="text-small text-(--color-text-sub)">{body}</p>
      <textarea
        readOnly
        aria-label={t('doc.unsent.label')}
        value={text}
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        className="w-full resize-y rounded-(--radius-input) border border-input bg-background px-3 py-2 font-sans text-small"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={copy}>
          {copied ? t('doc.unsent.copied') : t('doc.unsent.copy')}
        </Button>
        <Button type="button" variant="secondary" onClick={onDismiss}>
          {t('doc.unsent.dismiss')}
        </Button>
      </div>
    </section>
  )
}
