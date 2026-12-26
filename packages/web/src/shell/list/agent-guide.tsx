// 「エージェントから作る」の手引き（URL を足す → ブラウザーで許す → 頼む。SPEC v08 2g.3 の TA-1）。
// 空の一覧の中と、タイル・左のメニューから開く窓の両方で使う。API キーは、下に小さく（スクリプト・サーバー向け）。
// 画面には、仕組みの名前（OAuth）も、クライアントの名前も書かない（2g.2 の G1・G6）。
import { Bot, Copy } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

/** `/mcp` の接続先。末尾に `/` を付けない（入れた URL と案内の `resource` が完全に同じであることを求めるクライアントがある）。 */
export function mcpEndpoint(): string {
  const origin = typeof location === 'undefined' ? '' : location.origin
  return `${origin}/mcp`
}

/**
 * URL と「写す」ボタン。写すのは URL だけ（秘密ではない）。写せたら「写しました」を、写せなかったら URL を選んだ
 * 状態にして「選んで写してください」を、画面読み上げにも伝える（role="status"）。
 */
export function CopyUrl({
  value,
  label,
  surface = 'page',
  className,
}: {
  value: string
  label: string
  /** 置く面。`page` は白い画面の上（くぼんだ面で見せる）、`sunken` はくぼんだ面の上（紙の面で見せる）。 */
  surface?: 'page' | 'sunken'
  className?: string
}) {
  const text = useRef<HTMLElement>(null)
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')

  // 写せなかったら、URL の文字を選んだ状態にする（そのまま ⌘C・Ctrl+C で写せる）。焦点はボタンのまま。
  // 入力欄にしないのは、窓が開いたときに最初の焦点が入って、文字が選ばれた状態で出てしまうため。
  const failed = () => {
    setState('failed')
    const node = text.current
    const selection = typeof window === 'undefined' ? null : window.getSelection()
    if (node && selection) selection.selectAllChildren(node)
  }
  const copy = () => {
    setState('idle')
    try {
      const writing = navigator.clipboard?.writeText(value)
      if (!writing) return failed()
      writing.then(() => setState('copied'), failed)
    } catch {
      failed()
    }
  }

  return (
    <div className={cn('grid gap-1.5', className)}>
      <div
        className={cn(
          'flex items-center gap-2 rounded-(--radius-row) py-1.5 pr-1.5 pl-4',
          surface === 'sunken' ? 'bg-(--color-bg-paper)' : 'bg-(--color-bg-sunken)',
        )}
      >
        <span className="sr-only">{label}: </span>
        <code ref={text} data-slot="mcp-url" className="min-w-0 flex-1 font-mono text-small break-all text-foreground">
          {value}
        </code>
        <Button type="button" variant="secondary" size="sm" onClick={copy}>
          <Copy aria-hidden="true" />
          {t('agentGuide.copy')}
        </Button>
      </div>
      <p role="status" className="min-h-5 text-caption text-(--color-text-sub)">
        {state === 'copied' ? t('agentGuide.copied') : state === 'failed' ? t('agentGuide.copyFailed') : ''}
      </p>
    </div>
  )
}

const linkClass =
  'rounded-(--radius-focus) font-semibold underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-(--color-focus)'

export function AgentGuide({
  headingLevel = 3,
  className,
  onNavigate,
}: {
  headingLevel?: 2 | 3
  className?: string
  onNavigate?: () => void
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  const steps = [
    {
      text: t('agentGuide.step1'),
      extra: <CopyUrl value={mcpEndpoint()} label={t('agentGuide.urlLabel')} surface="sunken" className="mt-1.5" />,
    },
    { text: t('agentGuide.step2'), extra: null },
    {
      text: t('agentGuide.step3'),
      extra: (
        <span className="mt-1.5 inline-block rounded-(--radius-row) bg-(--color-bg-paper) px-3 py-1.5 text-small">
          {t('agentGuide.example')}
        </span>
      ),
    },
  ]
  return (
    <section className={cn('rounded-(--radius-box) bg-(--color-bg-sunken) px-7 py-6 text-left', className)}>
      <Heading className="mb-3 flex items-center gap-2.5 font-sans text-ui font-semibold">
        <Bot className="size-4.5" aria-hidden="true" />
        {t('agentGuide.title')}
      </Heading>
      <ol className="grid">
        {steps.map((step, index) => (
          <li key={step.text} className="flex items-start gap-3.5 py-2 leading-relaxed">
            <span
              aria-hidden="true"
              className="mt-px grid size-6.5 flex-none place-items-center rounded-(--radius-chip) bg-(--color-bg-paper) text-caption font-semibold"
            >
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              {step.text}
              {step.extra ? <div>{step.extra}</div> : null}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-small text-(--color-text-sub)">
        <Link to="/settings#settings-agents" onClick={onNavigate} className={cn(linkClass, 'text-foreground')}>
          {t('agentGuide.openSettings')}
        </Link>
        <span>
          {t('agentGuide.keysNote')}{' '}
          <Link to="/settings#settings-keys" onClick={onNavigate} className={linkClass}>
            {t('agentGuide.keysLink')}
          </Link>
        </span>
      </p>
    </section>
  )
}
