// 読み込みの状態（読み込み中・失敗・読めた）と、読み直し。古い答えが新しい答えを上書きしないよう、番号で比べる。
import { useCallback, useEffect, useRef, useState } from 'react'

export type Loaded<T> = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T }

export function useLoad<T>(load: (() => Promise<T>) | null) {
  const [state, setState] = useState<Loaded<T>>({ status: 'loading' })
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  const loadRef = useRef(load)
  loadRef.current = load

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は読み直しの合図
  useEffect(() => {
    const run = loadRef.current
    if (!run) return
    const mine = ++seq.current
    run().then(
      (data) => mine === seq.current && setState({ status: 'ready', data }),
      (error: unknown) => mine === seq.current && setState({ status: 'error', error }),
    )
  }, [tick, load === null])

  /** 読み直す。`quiet` なら、読み込み中の表示に戻さない（操作の後の読み直し）。 */
  const reload = useCallback((quiet = false) => {
    if (!quiet) setState({ status: 'loading' })
    setTick((value) => value + 1)
  }, [])

  return { state, setState, reload }
}
