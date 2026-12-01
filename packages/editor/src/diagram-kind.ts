// 図とグラフの塊（T2b-12）: どのコードの塊を、図・グラフとして描くか。文書の決まりは変えない（ただのコードの塊。
// 言語の名前が `mermaid` か `chart` のもの）。Markdown の往復も、部屋の検査も、今までのコードの塊のまま。

export const DIAGRAM_LANGUAGES = ['mermaid', 'chart'] as const
export type DiagramKind = (typeof DIAGRAM_LANGUAGES)[number]

/** コードの塊の言語の名前から、図の種類。違えば null（ふつうのコードの塊）。大文字・小文字は区別しない。 */
export function diagramKind(language: unknown): DiagramKind | null {
  if (typeof language !== 'string') return null
  const l = language.trim().toLowerCase()
  return l === 'mermaid' ? 'mermaid' : l === 'chart' ? 'chart' : null
}
