// エージェントの質問のカード（T2a-10。SPEC v05 の T2a-10 の行、5章の名前の見せ方、6章「質問のカード」）。
// 文書の本文の上に出す。出すのは、その文書を編集できる人にだけ（doc/index.tsx が決め、サーバーも同じ判定をする）。
//
// - 問い・選択肢・名前は、**文字としてだけ出す**（React の文字。HTML・Markdown・リンクにしない）。サーバーで
//   見えない字と改行（選択肢）を除いてあるが、ここでも長い語は折り返し、選択肢の札の外にはみ出させない。
// - だれのエージェントかを、いつも「エージェント」の印と頼んだ人の名前で出す（人のふりができない）。エージェントの
//   名前は、サーバーが見る人ごとに出し分けた値（API キーの名前はゲストには来ない）。
// - 選ぶ・自分で書く・答えずに閉じる、の全部がキーボードで届く。送った結果は、読み上げの欄（status）で知らせる。
// - 見た目は C（丸みの大きい箱、線を減らす、主なボタンは塗り）。色と丸みはトークンから。

import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { Answer, AnswerOutcome, QuestionCard } from './use-questions'

const MINUTE = 60_000

/**
 * 見出しの「エージェント」の札の横に出す、だれのエージェントか。頼んだ人の表示名が無いときは、エージェントの名前
 * だけ（あれば）。どちらも無ければ出さない（札と同じ「エージェント」を2回並べない。T2a-12 の検証で見つけた）。
 */
function whoAsked(card: QuestionCard): string | null {
  const { name, agentName } = card.askedBy
  if (name && agentName) return t('doc.ask.fromNamed', { name, agent: agentName })
  if (name) return t('doc.ask.from', { name })
  return agentName || null
}

function timeLeft(card: QuestionCard, now: number): string {
  const minutes = Math.floor((card.expiresAt - now) / MINUTE)
  return minutes < 1 ? t('doc.ask.leftUnder') : t('doc.ask.left', { minutes })
}

const MESSAGE: Record<AnswerOutcome, Parameters<typeof t>[0]> = {
  ok: 'doc.ask.sent',
  closed: 'doc.ask.closed',
  rejected: 'doc.ask.rejected',
  failed: 'doc.ask.failed',
}

export function QuestionCards({
  cards,
  onAnswer,
  now = Date.now,
}: {
  cards: QuestionCard[]
  onAnswer(id: string, answer: Answer): Promise<AnswerOutcome>
  now?: () => number
}) {
  const [notice, setNotice] = useState<AnswerOutcome | null>(null)
  // 残りの時間の表示を、1分ごとに描き直す。
  const [, setTick] = useState(0)
  useEffect(() => {
    if (cards.length === 0) return
    const timer = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [cards.length])

  const send = async (id: string, answer: Answer) => {
    const outcome = await onAnswer(id, answer)
    setNotice(outcome)
    return outcome
  }

  return (
    <>
      {cards.length > 0 ? (
        <section aria-label={t('doc.ask.region')} className="grid gap-3">
          {cards.map((card) => (
            <Card key={card.id} card={card} now={now()} onSend={(answer) => send(card.id, answer)} />
          ))}
        </section>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only" data-testid="ask-status">
        {notice ? t(MESSAGE[notice]) : ''}
      </p>
      {notice && notice !== 'ok' ? (
        <p className="rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-3 text-small" data-testid="ask-notice">
          {t(MESSAGE[notice])}
        </p>
      ) : null}
    </>
  )
}

function Card({
  card,
  now,
  onSend,
}: {
  card: QuestionCard
  now: number
  onSend(answer: Answer): Promise<AnswerOutcome>
}) {
  const titleId = useId()
  const otherId = useId()
  const [busy, setBusy] = useState(false)
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState('')

  const submit = async (answer: Answer) => {
    if (busy) return
    setBusy(true)
    const outcome = await onSend(answer)
    // 送れたら、カードは一覧から消える。送れなかったときだけ、また押せるようにする。
    if (outcome !== 'ok') setBusy(false)
  }

  const asker = whoAsked(card)
  return (
    <article
      aria-labelledby={titleId}
      className="grid gap-4 rounded-(--radius-box) bg-(--color-agent-wash) px-5 py-5 sm:px-6"
      data-question-id={card.id}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="rounded-(--radius-chip) bg-(--color-agent) px-2 py-0.5 text-caption font-semibold text-(--color-on-person)">
          {t('doc.ask.agent')}
        </span>
        {asker ? <span className="min-w-0 break-words text-small text-(--color-text-sub)">{asker}</span> : null}
        <span className="ml-auto text-caption text-(--color-text-muted)">{timeLeft(card, now)}</span>
      </header>
      <p id={titleId} className="whitespace-pre-wrap break-words text-ui font-semibold [overflow-wrap:anywhere]">
        {card.prompt}
      </p>
      <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
        <legend className="sr-only">{t('doc.ask.options')}</legend>
        {card.options.map((option, index) => (
          <Button
            // 選択肢は並びが変わらない（サーバーが決めた順）。
            // biome-ignore lint/suspicious/noArrayIndexKey: 番号が答えの値そのもの
            key={index}
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => submit({ choice: index })}
            className="h-auto min-h-(--size-hit-main) w-full flex-col items-start gap-0.5 whitespace-normal rounded-(--radius-box) px-4 py-3 text-left"
          >
            <span className="break-words font-semibold [overflow-wrap:anywhere]">{option.label}</span>
            {option.description ? (
              <span className="break-words text-small text-(--color-text-sub) [overflow-wrap:anywhere]">
                {option.description}
              </span>
            ) : null}
          </Button>
        ))}
      </fieldset>
      {card.allowOther ? (
        writing ? (
          <form
            className="grid gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const value = text.trim()
              if (value) void submit({ text: value })
            }}
          >
            <label htmlFor={otherId} className="text-small font-semibold">
              {t('doc.ask.otherLabel')}
            </label>
            <textarea
              id={otherId}
              value={text}
              maxLength={1000}
              rows={3}
              disabled={busy}
              onChange={(e) => setText(e.currentTarget.value)}
              className="w-full resize-y rounded-(--radius-input) border border-input bg-background px-3 py-2 font-sans text-small"
            />
            <div>
              <Button type="submit" disabled={busy || text.trim().length === 0}>
                {t('doc.ask.send')}
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setWriting(true)}>
              {t('doc.ask.other')}
            </Button>
          </div>
        )
      ) : null}
      <footer className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-(--color-text-muted)">{t('doc.ask.note')}</p>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => submit({ decline: true })}>
          {t('doc.ask.decline')}
        </Button>
      </footer>
    </article>
  )
}
