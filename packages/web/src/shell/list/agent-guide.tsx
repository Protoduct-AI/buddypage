// 「エージェントから作る」の手引き（鍵を作る → MCP の接続先を入れる → 頼む）。
// 空の一覧の中と、タイル・左のメニューから開く窓の両方で使う。
import { Bot } from 'lucide-react'
import { Link } from 'react-router'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

export function mcpEndpoint(): string {
  const origin = typeof location === 'undefined' ? '' : location.origin
  return `${origin}/mcp`
}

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
      extra: (
        <Link
          to="/settings"
          onClick={onNavigate}
          className="mt-1.5 inline-block rounded-(--radius-focus) font-semibold underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        >
          {t('agentGuide.openSettings')}
        </Link>
      ),
    },
    {
      text: t('agentGuide.step2'),
      extra: (
        <code className="mt-1.5 inline-block rounded-(--radius-row) bg-(--color-bg-paper) px-3 py-1.5 font-mono text-small break-all">
          {mcpEndpoint()}
        </code>
      ),
    },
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
            <span className="min-w-0">
              {step.text}
              <br />
              {step.extra}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
