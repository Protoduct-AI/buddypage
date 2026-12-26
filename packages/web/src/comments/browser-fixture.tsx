import { canRole } from '@app/shared'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { loadMessages } from '@/i18n'
import { setActiveLocale } from '@/i18n/locale'
import { CommentsPanel } from './index'

function Example() {
  const role = new URLSearchParams(location.search).has('viewer') ? 'viewer' : 'commenter'
  const [open, setOpen] = useState(false)
  return (
    <>
      <header className="flex justify-end px-4 py-2">
        {canRole(role, 'comment.read') && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
            コメント
          </button>
        )}
      </header>
      <main className="flex gap-8 p-4">
        <article className="flex-1">
          <h1>テスト文書</h1>
          <p>コメントを書いても本文はこのまま。</p>
        </article>
        <CommentsPanel
          artifactId="example"
          artifactRole={role}
          viewerId="writer"
          open={open}
          onClose={() => setOpen(false)}
        />
      </main>
    </>
  )
}

// 画面の辞書は言語ごとに後から読む（TI-1）。描く前に日本語の辞書を読む（ページの lang="ja" と同じ）。
const container = document.getElementById('root')
if (container) {
  setActiveLocale('ja')
  void loadMessages('ja').then(() => {
    createRoot(container).render(<Example />)
  })
}
