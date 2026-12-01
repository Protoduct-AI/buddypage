// エージェントの質問のカード（T2a-10）: 文字は文字としてだけ出す、だれのエージェントかを出す、選ぶ・書く・閉じる、
// 編集できない人は読みに行かない、部屋の合図で読み直す、もう閉じたカードは消える、期限で消える。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { QuestionCards } from './QuestionCards'
import { type AnswerOutcome, type QuestionCard, signalQuestions, useQuestions } from './use-questions'

beforeEach(() => setLocale('ja'))
afterEach(cleanup)

const NOW = 1_800_000_000_000

const card = (o: Partial<QuestionCard> = {}): QuestionCard => ({
  id: 'q1',
  prompt: 'どちらの構成で書きますか？',
  options: [
    { label: '章ごと', description: null },
    { label: '時系列', description: '古い順に並べる' },
  ],
  allowOther: false,
  createdAt: NOW,
  expiresAt: NOW + 10 * 60_000,
  askedBy: { kind: 'agent', userId: 'u1', name: 'うめ', agentName: 'Writer App' },
  ...o,
})

describe('QuestionCards — how a card is shown', () => {
  test('the agent mark, whose agent it is, the time left, the question and the options', () => {
    render(<QuestionCards cards={[card()]} onAnswer={async () => 'ok'} now={() => NOW} />)
    expect(screen.getByRole('region', { name: 'エージェントからの質問' })).toBeTruthy()
    expect(screen.getByText('エージェント')).toBeTruthy()
    expect(screen.getByText('うめ さんのエージェント（Writer App）')).toBeTruthy()
    expect(screen.getByText('あと 10 分')).toBeTruthy()
    expect(screen.getByRole('article', { name: 'どちらの構成で書きますか？' })).toBeTruthy()
    const group = screen.getByRole('group', { name: '選択肢' })
    expect(group.querySelectorAll('button').length).toBe(2)
    expect(screen.getByText('古い順に並べる')).toBeTruthy()
  })

  test('without an agent name (a guest viewing an API key agent) only the person and the agent mark are shown', () => {
    render(
      <QuestionCards
        cards={[card({ askedBy: { kind: 'agent', userId: 'u1', name: 'うめ', agentName: null } })]}
        onAnswer={async () => 'ok'}
        now={() => NOW}
      />,
    )
    expect(screen.getByText('うめ さんのエージェント')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Writer App')
  })

  test('without the display name of the person, エージェント is not shown twice: the agent name alone, or nothing (T2a-12)', () => {
    const { unmount } = render(
      <QuestionCards
        cards={[card({ askedBy: { kind: 'agent', userId: 'u1', name: null, agentName: null } })]}
        onAnswer={async () => 'ok'}
        now={() => NOW}
      />,
    )
    const header = document.querySelector('article header') as HTMLElement
    expect(header.textContent?.match(/エージェント/g)?.length).toBe(1)
    unmount()
    render(
      <QuestionCards
        cards={[card({ askedBy: { kind: 'agent', userId: 'u1', name: '', agentName: 'Writer App' } })]}
        onAnswer={async () => 'ok'}
        now={() => NOW}
      />,
    )
    const named = document.querySelector('article header') as HTMLElement
    expect(named.textContent?.match(/エージェント/g)?.length).toBe(1)
    expect(named.textContent).toContain('Writer App')
    expect(named.textContent).not.toContain('さんの')
  })

  test('markup in the question and the options stays plain text: no element is made from it', () => {
    const { container } = render(
      <QuestionCards
        cards={[
          card({
            prompt: '<img src=x onerror="window.__hit=1">?',
            options: [
              { label: '<script>window.__hit=1</script>', description: '<a href="javascript:x">link</a>' },
              { label: '[click](javascript:alert(1))', description: null },
            ],
          }),
        ]}
        onAnswer={async () => 'ok'}
        now={() => NOW}
      />,
    )
    expect(container.querySelector('img')).toBe(null)
    expect(container.querySelector('script')).toBe(null)
    expect(container.querySelector('a')).toBe(null)
    expect(screen.getByText('<script>window.__hit=1</script>')).toBeTruthy()
    expect(screen.getByText('[click](javascript:alert(1))')).toBeTruthy()
    expect((window as unknown as { __hit?: number }).__hit).toBe(undefined)
  })

  test('choosing an option, writing an answer and closing send the right answer', async () => {
    const sent: unknown[] = []
    const onAnswer = async (id: string, answer: unknown): Promise<AnswerOutcome> => {
      sent.push([id, answer])
      return 'ok'
    }
    render(<QuestionCards cards={[card({ allowOther: true })]} onAnswer={onAnswer} now={() => NOW} />)
    fireEvent.click(screen.getByRole('button', { name: /時系列/ }))
    await waitFor(() => expect(sent).toEqual([['q1', { choice: 1 }]]))
    cleanup()
    sent.length = 0
    render(<QuestionCards cards={[card({ allowOther: true })]} onAnswer={onAnswer} now={() => NOW} />)
    fireEvent.click(screen.getByRole('button', { name: '自分で答える' }))
    const box = screen.getByRole('textbox', { name: '答え（自分で書く）' })
    expect((screen.getByRole('button', { name: '答えを送る' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box, { target: { value: '  両方を使う  ' } })
    fireEvent.click(screen.getByRole('button', { name: '答えを送る' }))
    await waitFor(() => expect(sent).toEqual([['q1', { text: '両方を使う' }]]))
    cleanup()
    sent.length = 0
    render(<QuestionCards cards={[card()]} onAnswer={onAnswer} now={() => NOW} />)
    expect(screen.queryByRole('button', { name: '自分で答える' })).toBe(null)
    fireEvent.click(screen.getByRole('button', { name: '答えずに閉じる' }))
    await waitFor(() => expect(sent).toEqual([['q1', { decline: true }]]))
  })

  test('a refused answer is announced and the buttons work again', async () => {
    render(<QuestionCards cards={[card()]} onAnswer={async () => 'closed'} now={() => NOW} />)
    fireEvent.click(screen.getByRole('button', { name: /章ごと/ }))
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('この質問には、もう答えが届いたか、時間が過ぎました。'),
    )
    expect((screen.getByRole('button', { name: /章ごと/ }) as HTMLButtonElement).disabled).toBe(false)
  })
})

/** useQuestions を描いて、カードの ID を出す小さな画面。 */
function Probe({ enabled, fetcher, now }: { enabled: boolean; fetcher: typeof fetch; now?: () => number }) {
  const view = useQuestions('doc-1', enabled, fetcher, now)
  return (
    <div>
      <p data-testid="ids">{view.cards.map((c) => c.id).join(',')}</p>
      <button type="button" onClick={() => void view.answer('q1', { choice: 0 }).then((o) => (window.__out = o))}>
        answer
      </button>
    </div>
  )
}
declare global {
  interface Window {
    __out?: AnswerOutcome
  }
}

function fakeFetch(answers: { list: () => Response; answer?: () => Response }) {
  const calls: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (url.endsWith('/answer')) return answers.answer?.() ?? Response.json({ ok: true })
    return answers.list()
  }) as typeof fetch
  return { fetcher, calls }
}

const ids = () => screen.getByTestId('ids').textContent

describe('useQuestions — reading and answering', () => {
  test('people who cannot edit do not read the cards at all', async () => {
    const { fetcher, calls } = fakeFetch({ list: () => Response.json({ questions: [card()] }) })
    render(<Probe enabled={false} fetcher={fetcher} />)
    await act(async () => {
      signalQuestions('doc-1')
    })
    expect(calls).toEqual([])
    expect(ids()).toBe('')
  })

  test('reads on open and again on the room signal; a card with a bad shape is dropped', async () => {
    let list = [card()]
    const { fetcher, calls } = fakeFetch({
      list: () => Response.json({ questions: [...list, { id: 'broken' }] }),
    })
    render(<Probe enabled fetcher={fetcher} now={() => NOW} />)
    await waitFor(() => expect(ids()).toBe('q1'))
    list = [card(), card({ id: 'q2' })]
    await act(async () => {
      signalQuestions('doc-1')
    })
    await waitFor(() => expect(ids()).toBe('q1,q2'))
    expect(calls).toEqual(['GET /api/artifacts/doc-1/questions', 'GET /api/artifacts/doc-1/questions'])
    // ほかの文書の合図では読まない。
    await act(async () => {
      signalQuestions('doc-2')
    })
    expect(calls.length).toBe(2)
  })

  test('fetch is called as a plain function (the browser refuses fetch called on another object)', async () => {
    const seen: unknown[] = []
    const strict = function (this: unknown, _input: RequestInfo | URL) {
      seen.push(this)
      if (this !== undefined && this !== globalThis) return Promise.reject(new TypeError('Illegal invocation'))
      return Promise.resolve(Response.json({ questions: [card()] }))
    } as unknown as typeof fetch
    render(<Probe enabled fetcher={strict} now={() => NOW} />)
    await waitFor(() => expect(ids()).toBe('q1'))
    expect(seen.length).toBeGreaterThan(0)
  })

  test('losing access (404) clears the cards', async () => {
    let status = 200
    const { fetcher } = fakeFetch({
      list: () => (status === 200 ? Response.json({ questions: [card()] }) : Response.json({}, { status })),
    })
    render(<Probe enabled fetcher={fetcher} now={() => NOW} />)
    await waitFor(() => expect(ids()).toBe('q1'))
    status = 404
    await act(async () => {
      signalQuestions('doc-1')
    })
    await waitFor(() => expect(ids()).toBe(''))
  })

  test('an answer that comes too late (409) removes the card and says "closed"', async () => {
    let list = [card()]
    const { fetcher } = fakeFetch({
      list: () => Response.json({ questions: list }),
      answer: () => {
        list = []
        return Response.json({ error: 'question_closed' }, { status: 409 })
      },
    })
    render(<Probe enabled fetcher={fetcher} now={() => NOW} />)
    await waitFor(() => expect(ids()).toBe('q1'))
    fireEvent.click(screen.getByRole('button', { name: 'answer' }))
    await waitFor(() => expect(window.__out).toBe('closed'))
    expect(ids()).toBe('')
  })

  test('a card whose time has run out leaves the screen without waiting for a reload', async () => {
    const clock = { ms: NOW }
    const { fetcher } = fakeFetch({ list: () => Response.json({ questions: [card({ expiresAt: NOW + 30 })] }) })
    render(<Probe enabled fetcher={fetcher} now={() => clock.ms} />)
    await waitFor(() => expect(ids()).toBe('q1'))
    clock.ms = NOW + 31
    await waitFor(() => expect(ids()).toBe(''), { timeout: 1000 })
  })
})
