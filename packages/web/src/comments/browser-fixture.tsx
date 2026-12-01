import { canRole } from '@app/shared'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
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

const container = document.getElementById('root')
if (container) createRoot(container).render(<Example />)
