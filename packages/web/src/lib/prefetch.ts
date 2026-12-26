// 行き先の画面の束を、押す前に読んでおく（リンクに触れた・焦点が当たったとき）。データは読まない（押すまで API を呼ばない）。
// 道は router.tsx と同じ。読めなくても黙っておく（押したときに router がもう一度読む）。
const LOADERS: readonly [RegExp, () => Promise<unknown>][] = [
  [/^\/d\//, () => import('@/doc')],
  [/^\/b\//, () => import('@/board')],
  [/^\/l\//, () => import('@/slides')],
  [/^\/t\//, () => import('@/sheet')],
  [/^\/p\//, () => import('@/page')],
  [/^\/trash$/, () => import('@/shell/trash')],
  [/^\/settings$/, () => import('@/shell/settings')],
]
const asked = new Set<number>()

export function prefetchPath(pathname: string): void {
  const at = LOADERS.findIndex(([path]) => path.test(pathname))
  if (at < 0 || asked.has(at)) return
  asked.add(at)
  LOADERS[at][1]().catch(() => asked.delete(at))
}

/** 外枠に1つ付ける: 中のリンクに触れたら、その行き先を先に読む。 */
export function prefetchFrom(event: { target: EventTarget | null }): void {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (link instanceof HTMLAnchorElement && link.origin === window.location.origin) prefetchPath(link.pathname)
}
