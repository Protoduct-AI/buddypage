// 文書の本文のチップ（T2b-7。メンションと日付）。エディター（@app/editor/browser の chips）に、名前と日付の言葉を渡し、
// `@` の候補の窓を出す。
//
// - 名前は、文書には無い（ID だけ）。本文にある ID の名前を GET /api/artifacts/:id/people で引く。答えに入るのは、
//   その文書を今見られる人だけ。**答えに無い人は「見られない人」**（名前を出さない）。読み込むまでは「…」。
// - 候補は GET /api/artifacts/:id/mentionable?in=body（編集できる人だけが引ける。見られる人だけを返す）。日付は、
//   今日・明日と、打った日付（2026-12-01、12/1 など）。
// - メンションを入れたら、少し待って（部屋に届くのを待つ）、POST /api/artifacts/:id/mentions で知らせを頼む。サーバーは、
//   部屋の今の中身にその人のチップがあるか、今見られるかを確かめる。共有は広げない。
import { mentionedPeople } from '@app/editor'
import type { ChipOptions, DocEditor } from '@app/editor/browser'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { MentionMenu, type MenuItem, dateFromQuery, dayFrom, optionId, useMentionSearch } from '@/comments/mention-menu'
import { mentionLabel } from '@/comments/mentions'
import { t, formatDate } from '@/i18n'
import { settleRoom } from '@/lib/room-settle'

/** 名前を読み直す間（共有を外された人の名前を、開いたままの画面に長く残さない）。 */
export const NAMES_REFRESH_MS = 60_000

/**
 * 届いていなかったときの2回目を頼むまでの時間（ミリ秒）。1回目は、部屋に送り切って、部屋が受け取ったと分かってから頼む
 * （TY-1 の S4。上限 3 秒。前は固定の 1.5 秒を待っていた。まとめて送る間が長いと間に合わないことがあった）。
 */
export const MENTION_RETRY_MS = 6000

export const formatChipDate = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number)
  return formatDate(new Date(y!, (m ?? 1) - 1, d ?? 1), { dateStyle: 'medium' })
}

/** 名前の置き場（エディターは、描くたびにここを読む）。 */
export interface ChipNames {
  options: ChipOptions
  /** 名前を読み直す（本文の ID が変わった。`force` は、ID が同じでも読む: 共有が変わったかもしれない）。 */
  reload(editor: DocEditor | null, force?: boolean): void
}

/**
 * チップの描き方と、名前の読み込み。`onKey` は、候補の窓が開いている間のキー（窓の側が入れる）。
 */
export function useChipNames(
  artifactId: string | undefined,
  fetcher: typeof fetch = fetch,
): ChipNames & { keyHandler: { current: ((key: string) => boolean) | null } } {
  const names = useRef(new Map<string, string | null>())
  const loaded = useRef(new Set<string>())
  const keyHandler = useRef<((key: string) => boolean) | null>(null)
  const last = useRef('')
  const options = useMemo<ChipOptions>(
    () => ({
      personName: (id) => {
        if (!loaded.current.has(id)) return '…'
        if (!names.current.has(id)) return null
        return names.current.get(id)?.trim() || t('doc.mention.unnamed')
      },
      hiddenLabel: t('doc.mention.hidden'),
      dateLabel: formatChipDate,
      mentionAria: (name) => t('doc.mention.aria', { name }),
      dateAria: (date) => t('doc.date.aria', { date }),
      onKey: (key) => keyHandler.current?.(key) ?? false,
    }),
    [],
  )
  const reload = useCallback(
    (editor: DocEditor | null, force = false) => {
      if (!editor || !artifactId) return
      const ids = mentionedPeople(editor.content()).slice(0, 200)
      const key = ids.join(',')
      if (key === last.current && !force) return
      last.current = key
      if (ids.length === 0) return
      void (async () => {
        try {
          const res = await fetcher(
            `/api/artifacts/${encodeURIComponent(artifactId)}/people?ids=${encodeURIComponent(key)}`,
            { credentials: 'include', cache: 'no-store' },
          )
          if (!res.ok) return
          const body = (await res.json()) as { people?: { id: string; name: string | null }[] }
          // 答えに無い人は、名前を消す（共有を外された人の名前を、手元にも残さない）。
          for (const id of ids) {
            loaded.current.add(id)
            names.current.delete(id)
          }
          for (const p of body.people ?? []) names.current.set(p.id, p.name ?? null)
          editor.refreshChips()
        } catch {
          last.current = '' // 次の変更で読み直す
        }
      })()
    },
    [artifactId, fetcher],
  )
  return { options, reload, keyHandler }
}

interface PickerProps {
  editor: DocEditor
  artifactId: string
  keyHandler: { current: ((key: string) => boolean) | null }
  fetcher?: typeof fetch
}

/** 本文の `@` の候補の窓（打てる人だけ）。 */
export function DocMentionPicker({ editor, artifactId, keyHandler, fetcher = fetch }: PickerProps) {
  const menuId = useId()
  const [query, setQuery] = useState(() => editor.mentionQuery())
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  useEffect(() => editor.on('mention', () => setQuery(editor.mentionQuery())), [editor])
  useEffect(() => editor.on('blur', () => setQuery(null)), [editor])
  const open = query !== null && dismissed !== query.from
  const { people, loading } = useMentionSearch(artifactId, 'body', open ? query.query : null, fetcher)
  const items = useMemo<MenuItem[]>(() => {
    if (!open) return []
    const out: MenuItem[] = people.map((person) => ({
      kind: 'person',
      person,
      label: mentionLabel(person, t('doc.mention.unnamed')),
    }))
    const typed = dateFromQuery(query.query)
    if (typed) out.push({ kind: 'date', date: typed, label: t('doc.date.pick', { date: formatChipDate(typed) }) })
    if (query.query === '') {
      const today = dayFrom(0)
      const tomorrow = dayFrom(1)
      out.push({ kind: 'date', date: today, label: t('doc.date.today', { date: formatChipDate(today) }) })
      out.push({ kind: 'date', date: tomorrow, label: t('doc.date.tomorrow', { date: formatChipDate(tomorrow) }) })
    }
    return out
  }, [open, people, query])
  // biome-ignore lint/correctness/useExhaustiveDependencies: 打った言葉が変わったら、選びを頭に戻す
  useEffect(() => setActive(0), [query?.query, query?.from])

  const notify = useCallback(
    (person: string) => {
      // サーバーは、部屋の今の中身にメンションがあるかを見てから知らせる。2回頼んでも、読んでいない知らせは1つにまとまる（routes/mentions.ts）。
      const send = () =>
        void fetcher(`/api/artifacts/${encodeURIComponent(artifactId)}/mentions`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ people: [person] }),
        }).catch(() => {})
      void settleRoom(artifactId).then(send)
      setTimeout(send, MENTION_RETRY_MS)
    },
    [artifactId, fetcher],
  )

  const pick = useCallback(
    (item: MenuItem) => {
      const q = editor.mentionQuery()
      if (!q) return
      const ok =
        item.kind === 'person'
          ? editor.run({ type: 'insertMention', person: item.person.id, from: q.from, to: q.to })
          : editor.run({ type: 'insertDate', date: item.date, from: q.from, to: q.to })
      if (ok && item.kind === 'person') notify(item.person.id)
    },
    [editor, notify],
  )

  // 候補の窓が開いている間のキー（エディターの chips.onKey から呼ばれる）。
  useEffect(() => {
    keyHandler.current = (key) => {
      if (!open) return false
      if (key === 'Escape') {
        setDismissed(query.from)
        return true
      }
      if (items.length === 0) return false
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        setActive((i) => (i + (key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
        return true
      }
      if (key === 'Enter' || key === 'Tab') {
        pick(items[Math.min(active, items.length - 1)]!)
        return true
      }
      return false
    }
    return () => {
      keyHandler.current = null
    }
  }, [keyHandler, open, items, active, pick, query])

  // 読み上げ: 本文の欄に、開いている窓と、選んでいる候補を結ぶ。
  useEffect(() => {
    const dom = document.querySelector<HTMLElement>('.doc-editor .ProseMirror')
    if (!dom) return
    if (open) {
      dom.setAttribute('aria-controls', menuId)
      if (items.length > 0) dom.setAttribute('aria-activedescendant', optionId(menuId, active))
      else dom.removeAttribute('aria-activedescendant')
    }
    return () => {
      dom.removeAttribute('aria-controls')
      dom.removeAttribute('aria-activedescendant')
    }
  }, [open, menuId, active, items.length])

  if (!open) return null
  const box = editor.mentionBox()
  if (!box) return null
  return (
    <MentionMenu
      id={menuId}
      items={items}
      active={active}
      loading={loading}
      at={{ top: box.bottom + 4, left: box.left }}
      labels={{ title: t('doc.mention.menu'), loading: t('doc.mention.loading'), empty: t('doc.mention.empty') }}
      onPick={pick}
      onHover={setActive}
    />
  )
}
