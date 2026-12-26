// HTML のスライドを開けた形・閉じた形の MCP の道具（TJ-6・M3）。道具の入力の形と説明は読み込み時の定数（`HTML_SLIDES_OPEN`。
// M3 から本番は true）で決まるので、門（`slidesGate`）を替えただけでは形は替わらない。閉じた形（M3 より前・前のコードへ戻した時）
// を見るテストは `htmlClosedTools()` を、開いた形を明示するテストは `htmlOpenTools()` を `makeMcpWorld({ tools })` に渡す。

import type { ToolDefinition } from '../mcp/tool'
import { STAGE1_TOOLS } from '../mcp/tools/index'
import { createSlidesCreateTool } from '../mcp/tools/slides-create'
import { createSlidesEditTool } from '../mcp/tools/slides-edit'
import { createSlidesReadTool } from '../mcp/tools/slides-read'

/** `slides_create` と `slides_edit` を開いた形に替えた道具の一覧。 */
// biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
export function htmlOpenTools(): readonly ToolDefinition<any>[] {
  return [
    ...STAGE1_TOOLS.filter((t) => t.name !== 'slides_create' && t.name !== 'slides_edit'),
    createSlidesCreateTool(true),
    createSlidesEditTool(true),
  ]
}

/**
 * `slides_create` と `slides_edit` を閉じた形（説明・`starter` なし・layout 必須）に替えた道具の一覧。
 * 定数 `HTML_SLIDES_OPEN` を読むほかの文（NOT_YET、slides_edit・slides_read・get_guide・events の説明など）は開いた形のまま。
 */
// biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
export function htmlClosedTools(): readonly ToolDefinition<any>[] {
  return [
    ...STAGE1_TOOLS.filter((t) => t.name !== 'slides_create' && t.name !== 'slides_edit'),
    createSlidesCreateTool(false),
    createSlidesEditTool(false),
  ]
}

/**
 * 版 5（M4 の後。TJ-11）の形の `slides_create`・`slides_edit`・`slides_read`（型の名前・`slots`・`set_slot`・`set_layout` が
 * 無く、説明に型の話が無い）に替えた道具の一覧。門（`htmlOnlyGate`）と部屋（`HTML_ONLY_TUNING`）は、テストが別に替える。
 */
// biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
export function htmlOnlyTools(): readonly ToolDefinition<any>[] {
  const names = new Set(['slides_create', 'slides_edit', 'slides_read'])
  return [
    ...STAGE1_TOOLS.filter((t) => !names.has(t.name)),
    createSlidesCreateTool(true, true),
    createSlidesEditTool(true, true),
    createSlidesReadTool(true, true),
  ]
}
