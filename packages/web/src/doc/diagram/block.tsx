// 読むだけの画面（公開リンク、前の版を見る画面）の、図とグラフの塊（T2b-12）。エディターの中の図の部品と同じ絵の作り方
// （render.ts）と、同じ見た目（editor.css の .doc-diagram）。文は閉じておき、「文を見る」で開ける。描けないときは、
// 理由と文を見せる。
import type { DiagramKind } from '@app/editor'
import type { DiagramResult } from '@app/editor/browser'
import { useEffect, useId, useState } from 'react'
import { t } from '@/i18n'
import { useColorScheme } from '@/tokens/color-scheme'
import { chartResult, mermaidResult } from './render'

export function DiagramBlock({ kind, source }: { kind: DiagramKind; source: string }) {
  const scheme = useColorScheme()
  const theme = scheme === 'dark' ? 'dark' : 'light'
  const [result, setResult] = useState<DiagramResult | null>(null)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const sourceId = useId()

  useEffect(() => {
    void attempt
    const ac = new AbortController()
    if (source.trim() === '') {
      setResult({ ok: false, message: t('diagram.empty') })
      return
    }
    setResult(null)
    const job = kind === 'chart' ? Promise.resolve(chartResult(source, theme)) : mermaidResult(source, theme, ac.signal)
    job
      .catch((e: unknown): DiagramResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
      .then((r) => {
        if (!ac.signal.aborted) setResult(r)
      })
    return () => ac.abort()
  }, [kind, source, theme, attempt])

  const ok = result?.ok === true && /^data:image\/(svg\+xml|png);/.test(result.src)
  const failed = result !== null && !ok
  const showSource = open || failed
  const state = result === null ? 'loading' : ok ? 'ready' : 'error'
  return (
    <div className="doc-diagram" data-kind={kind} data-state={state} data-source={showSource ? 'open' : 'closed'}>
      <div className="doc-diagram-head">
        <span className="doc-diagram-kind">{t(`diagram.kind.${kind}`)}</span>
        {failed ? null : (
          <button
            type="button"
            className="doc-diagram-toggle"
            aria-expanded={showSource}
            aria-controls={sourceId}
            onClick={() => setOpen((v) => !v)}
          >
            {showSource ? t('diagram.hideSource') : t('diagram.showSource')}
          </button>
        )}
        {failed ? (
          <button type="button" className="doc-diagram-retry" onClick={() => setAttempt((n) => n + 1)}>
            {t('diagram.retry')}
          </button>
        ) : null}
      </div>
      <div className="doc-diagram-view">
        {ok && result?.ok ? (
          <>
            <img
              className="doc-diagram-img"
              src={result.src}
              alt={result.alt}
              width={Math.round(result.width)}
              height={Math.round(result.height)}
              draggable={false}
            />
            {result.note ? <p className="doc-diagram-note">{result.note}</p> : null}
            {result.table ? (
              <table className="sr-only">
                <thead>
                  <tr>
                    {result.table.head.map((h, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: 見出しの並びは変わらない
                      <th key={i} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.table.rows.map((r, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 行の並びは変わらない
                    <tr key={i}>
                      {r.map((c, j) =>
                        j === 0 ? (
                          // biome-ignore lint/suspicious/noArrayIndexKey: 列の並びは変わらない
                          <th key={j} scope="row">
                            {c}
                          </th>
                        ) : (
                          // biome-ignore lint/suspicious/noArrayIndexKey: 列の並びは変わらない
                          <td key={j}>{c}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        ) : null}
        <p className="doc-diagram-status" role="status">
          {result === null ? t('diagram.loading') : result.ok ? '' : result.message}
        </p>
      </div>
      <pre className="doc-diagram-source" id={sourceId}>
        <code>{source}</code>
      </pre>
    </div>
  )
}
