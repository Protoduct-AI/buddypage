// 段1の形（素の文字の欄 `body`）のままの文書を、読むだけで出す（T2a-5）。
// 新しい形に変えられなかった文書（上限を越えた。部屋は編集を止めて開く。T2a-2）だけがここに来る。
// 人が書いた文字は、React の文字としてだけ出す（HTML として入れない）。
import { DOC_TEXT_FIELD } from '@app/shared'
import { useEffect, useMemo, useState } from 'react'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import { RoomHint } from './room-notice'

export function LegacyText({ doc }: { doc: Y.Doc }) {
  const ytext = useMemo(() => doc.getText(DOC_TEXT_FIELD), [doc])
  const [text, setText] = useState(() => ytext.toString())
  useEffect(() => {
    const read = () => setText(ytext.toString())
    read()
    ytext.observe(read)
    return () => ytext.unobserve(read)
  }, [ytext])
  return (
    <div className="grid gap-4">
      <div role="status" className="grid gap-1 rounded-(--radius-box) bg-(--color-bg-sunken) px-5 py-4">
        <p className="text-ui font-semibold">{t('doc.legacy.title')}</p>
        <p className="text-small text-(--color-text-sub)">{t('doc.legacy.body')}</p>
      </div>
      <textarea
        readOnly
        aria-label={t('doc.body.label')}
        value={text}
        rows={Math.min(40, Math.max(8, text.split('\n').length + 1))}
        className="block min-h-64 w-full resize-none border-0 bg-transparent p-0 font-sans text-doc text-foreground outline-none"
      />
      {text.length === 0 ? <RoomHint text={t('doc.empty.readOnly')} /> : null}
    </div>
  )
}
