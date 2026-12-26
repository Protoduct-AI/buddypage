// エージェントの質問のカード（T2a-10）の置き場。文書の画面（doc/index.tsx）が、編集できる人にだけ使う。
//
// - 一覧は `GET /api/artifacts/:id/questions`（サーバーが、編集できる人だけに答える。ほかは 404）。
// - **その場の配信**: 部屋が「カードが変わった」の合図（`{ type: 'questions' }`。中身なし）を、編集できる人の接続に
//   だけ送る。画面は合図を受けたら、この経路で読み直す（権限は、ここでも確かめる）。つないだ・つなぎ直した直後と、
//   タブが見えるようになったときも読み直す。合図が欠けたときの備えに、見えている間は 60 秒ごとに読み直す。
// - 答えは `POST /api/questions/:id/answer`。もう答えがある・時間切れ（409）は、知らせて読み直す。
// - 期限を過ぎたカードは、読み直しを待たずに画面から外す（サーバーも、期限の後は答えを受けない）。

import { useCallback, useEffect, useRef, useState } from 'react'
import { settleRoom } from '@/lib/room-settle'

export interface QuestionOption {
  label: string
  description: string | null
}

export interface QuestionCard {
  id: string
  prompt: string
  options: QuestionOption[]
  allowOther: boolean
  createdAt: number
  expiresAt: number
  askedBy: { kind: 'agent'; userId: string | null; name: string | null; agentName: string | null }
}

export type Answer = { choice: number } | { text: string } | { decline: true }

export type AnswerOutcome = 'ok' | 'closed' | 'rejected' | 'failed'

/** 備えの読み直しの間（ミリ秒）。合図が届いていれば、これを待たない。 */
export const QUESTIONS_POLL_MS = 60_000

// ---- 部屋の合図を、開いている置き場に渡す ----

const listeners = new Map<string, Set<() => void>>()

/** 部屋の合図（`{ type: 'questions' }`）とつなぎ直しを、その文書の置き場に渡す（使っていなければ何もしない）。 */
export function signalQuestions(artifactId: string): void {
  for (const fn of listeners.get(artifactId) ?? []) fn()
}

function listen(artifactId: string, fn: () => void): () => void {
  let set = listeners.get(artifactId)
  if (!set) {
    set = new Set()
    listeners.set(artifactId, set)
  }
  set.add(fn)
  return () => {
    set.delete(fn)
    if (set.size === 0) listeners.delete(artifactId)
  }
}

const isCard = (value: unknown): value is QuestionCard => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.prompt === 'string' &&
    Array.isArray(v.options) &&
    v.options.every(
      (o) => typeof o === 'object' && o !== null && typeof (o as { label?: unknown }).label === 'string',
    ) &&
    typeof v.allowOther === 'boolean' &&
    typeof v.expiresAt === 'number' &&
    typeof v.askedBy === 'object' &&
    v.askedBy !== null
  )
}

export interface QuestionsView {
  cards: QuestionCard[]
  answer(id: string, answer: Answer): Promise<AnswerOutcome>
  refresh(): void
}

/**
 * その文書の待っているカード。`enabled` が false（編集できない人）の間は、読みに行かない。
 * `fetcher` と `now` はテストが差し替える。
 */
export function useQuestions(
  artifactId: string,
  enabled: boolean,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
): QuestionsView {
  const [cards, setCards] = useState<QuestionCard[]>([])
  // ブラウザーの fetch は、ほかの物の関数として呼ぶと断られる（`ref.current(…)` は this が ref になる）。
  // 素の関数に包んでから持つ。
  const fetchRef = useRef<typeof fetch>((input, init) => fetcher(input, init))
  fetchRef.current = (input, init) => fetcher(input, init)
  const nowRef = useRef(now)
  nowRef.current = now
  const reading = useRef<AbortController | null>(null)

  const refresh = useCallback(() => {
    if (!enabled) return
    reading.current?.abort()
    const request = new AbortController()
    reading.current = request
    const run = async () => {
      try {
        const res = await fetchRef.current(`/api/artifacts/${encodeURIComponent(artifactId)}/questions`, {
          signal: request.signal,
          cache: 'no-store',
          credentials: 'include',
        })
        if (request.signal.aborted) return
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          setCards([])
          return
        }
        if (!res.ok) return
        const body = (await res.json()) as { questions?: unknown }
        if (request.signal.aborted) return
        const list = Array.isArray(body.questions) ? body.questions.filter(isCard) : []
        setCards(list)
      } catch {
        // 読めなかった: 出ているカードはそのまま（次の合図か、備えの読み直しで追いつく）。
      }
    }
    void run()
  }, [artifactId, enabled])

  // 開いた・合図・タブが見えた・備えの読み直し。
  useEffect(() => {
    if (!enabled) {
      setCards([])
      return
    }
    refresh()
    const off = listen(artifactId, refresh)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, QUESTIONS_POLL_MS)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
      reading.current?.abort()
    }
  }, [artifactId, enabled, refresh])

  // 期限が来たカードを外す（いちばん早い期限に合わせて1回だけ起きる）。
  useEffect(() => {
    if (cards.length === 0) return
    const soonest = Math.min(...cards.map((c) => c.expiresAt))
    const wait = Math.max(0, soonest - nowRef.current()) + 50
    const timer = setTimeout(() => {
      setCards((list) => list.filter((c) => c.expiresAt > nowRef.current()))
    }, wait)
    return () => clearTimeout(timer)
  }, [cards])

  const answer = useCallback(
    async (id: string, body: Answer): Promise<AnswerOutcome> => {
      try {
        // TY-1 の S4: 答えを受けたエージェントは、続けて本文を読む。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
        await settleRoom(artifactId)
        const res = await fetchRef.current(`/api/questions/${encodeURIComponent(id)}/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'include',
        })
        if (res.ok) {
          setCards((list) => list.filter((c) => c.id !== id))
          refresh()
          return 'ok'
        }
        if (res.status === 409 || res.status === 404) {
          setCards((list) => list.filter((c) => c.id !== id))
          refresh()
          return 'closed'
        }
        if (res.status === 422 || res.status === 413) return 'rejected'
        return 'failed'
      } catch {
        return 'failed'
      }
    },
    [artifactId, refresh],
  )

  return { cards, answer, refresh }
}
