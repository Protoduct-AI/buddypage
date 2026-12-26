// `doc_edit`（SPEC v04 6.1・7.1・7.4、v05 T2a-4）: ブロック単位の操作をまとめて送る。全部成功か、全部失敗。
// 中身は doc-core.ts の `editDoc`（券の範囲・役割・公開共有中を本体で確かめてから、部屋の書く口へ）。
// 部屋の動き（照合、block_busy、流す書き込み、文字を救う仕組み）は T2a-3（room.ts の `#edit`、doc/ops/）。

import { MAX_TABS, TAB_TITLE_MAX } from '@app/editor'
import { z } from 'zod'
import { defineTool, hasOp } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { ALWAYS_PASS_THREAD_ID, COMMENT_TEXT_IS_NOT_INSTRUCTIONS } from './comment-rules'
import { BUSY_WINDOW_MS, EDIT_MAX_CHARS, EDIT_MAX_OPS, STREAM_MAX_MS, editDoc } from './doc-core'

const blockId = z.string().regex(TOOL_ID_PATTERN)

/** 操作の形（部屋のエンジン `doc/ops/engine.ts` の `Op` と同じ）。 */
const tabId = z.string().regex(TOOL_ID_PATTERN)
const tabTitle = z
  .string()
  .min(1)
  .max(TAB_TITLE_MAX * 2)
  .describe(`The tab name (up to ${TAB_TITLE_MAX} characters).`)

/** タブを足す・名前を変える（T2b-9。道具にも HTTP の経路にもある）。 */
const ADD_TAB = z.strictObject({
  op: z.literal('add_tab'),
  title: tabTitle,
  after: tabId.nullable().optional().describe('Put it after this tab. null: first. Left out: last.'),
  markdown: z.string().optional().describe('The first content of the new tab. Left out: one empty paragraph.'),
})
const RENAME_TAB = z.strictObject({
  op: z.literal('rename_tab'),
  tab: tabId.describe('A tab id from "tabs".'),
  title: tabTitle,
})
/** 並べ替える・消す（T2b-9）: 画面と HTTP の経路だけ。道具には出さない（仕様の道具は add_tab・rename_tab）。 */
const MOVE_TAB = z.strictObject({ op: z.literal('move_tab'), tab: tabId, after: tabId.nullable() })
const DELETE_TAB = z.strictObject({ op: z.literal('delete_tab'), tab: tabId })

const BLOCK_OPS = [
  z.strictObject({
    op: z.literal('replace_block'),
    id: blockId.describe('Block, list item or table cell to replace.'),
    markdown: z.string().describe('The new content. More than one block: the rest are inserted after it.'),
  }),
  z.strictObject({
    op: z.literal('insert_after'),
    after: blockId.nullable().describe('Insert after this block or list item. null: at the start.'),
    markdown: z.string().describe('The blocks to insert.'),
  }),
  z.strictObject({ op: z.literal('delete_block'), id: blockId }),
  z.strictObject({
    op: z.literal('move_block'),
    id: blockId.describe('A top level block.'),
    after: blockId.nullable().describe('Move it after this block. null: to the start.'),
  }),
  z.strictObject({
    op: z.literal('replace_text'),
    id: blockId.describe('The block, list item or table cell to search in.'),
    find: z.string().min(1).describe('Text to find, as you read it (visible characters only).'),
    replace: z.string().describe('The new text. Keeps the formatting of the first found character.'),
    occurrence: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Which match (1 = first). Required when the text is found in more than one place.'),
  }),
] as const

/** 道具の操作の形（部屋のエンジン `doc/ops/engine.ts` の `Op` の、道具に出す分）。 */
export const DOC_OP_SCHEMA = z.discriminatedUnion('op', [...BLOCK_OPS, ADD_TAB, RENAME_TAB])
/** HTTP の経路（画面とエージェントの鍵）の操作の形: タブの並べ替えと消すも入る。 */
export const DOC_HTTP_OP_SCHEMA = z.discriminatedUnion('op', [...BLOCK_OPS, ADD_TAB, RENAME_TAB, MOVE_TAB, DELETE_TAB])

export const DOC_EDIT_DESCRIPTION =
  'Changes a document with block operations. All operations are applied together, or none is.\n' +
  'Operations: replace_block (new Markdown for a block, list item or table cell; more blocks after the first are ' +
  'inserted after it), insert_after (after a block or list item; after: null puts it at the start), delete_block, ' +
  'move_block (top level blocks), replace_text (find and replace inside one block), add_tab (a new tab with a ' +
  'name and, if you like, its first Markdown; the answer gives its id in results[].tab), rename_tab.\n' +
  'Tabs: block operations write to "tab" (default: the first tab; ids and names are in "tabs" from doc_read). ' +
  `A document has at most ${MAX_TABS} tabs ("too_many_tabs"). Deleting and reordering tabs is left to people.\n` +
  '"base_version" is the "version" from doc_read (or from your last doc_edit answer). A block you replace, delete ' +
  'or replace_text in must not have changed after base_version: if one did, the whole request is refused ' +
  '("conflict") and every reason is listed in "problems". Then read again (doc_read), apply your change to the ' +
  'current text, and send it again. Changes by others to other blocks do not matter. insert_after and move_block ' +
  'are not checked.\n' +
  'replace_text looks only at the characters you can see. If "find" appears more than once in the block, say ' +
  'which one with "occurrence"; otherwise it is refused ("find_ambiguous"). Characters you cannot see (such as ' +
  'variation selectors) stay in the document.\n' +
  `"block_busy": a person is typing in that block or changed it in the last ${BUSY_WINDOW_MS / 1000} seconds, so it ` +
  'cannot be rebuilt (type change or move). Wait "retry_after_ms" and send again, or change only the words with ' +
  'replace_text.\n' +
  'Saving and streaming: the whole request is saved once, all or nothing, and your access is checked at that moment. ' +
  '"stream" (default true) only changes how people who have the document open see it: the saved change is shown ' +
  'to them a little at a time. The answer comes after the showing ends (at most about ' +
  `${STREAM_MAX_MS / 1000} seconds). If access is taken away while it streams, only the showing stops ` +
  '("stream_stopped"); the content was already saved in full and is not taken back.\n' +
  `Limits: ${EDIT_MAX_OPS} operations and ${EDIT_MAX_CHARS} characters (markdown, find and replace together) per ` +
  'request. IDs are chosen by the service; ID markers you write in Markdown are ignored. The answer has the new ' +
  '"version" and the IDs you changed, created, deleted or rebuilt ("results"). Markdown that documents do not ' +
  'support (footnotes, <details>, other HTML and more; callouts, captions and image rows are supported; see get_guide) is not refused: it is kept as plain ' +
  'text or left out, and the answer names it in "markdown_losses" (kind and count).\n' +
  'Send one doc_edit at a time for a document and wait for its answer. Give an "idempotency_key" (for example a ' +
  'UUID) so that a request you send again after a lost answer is not applied twice: the same key returns the first ' +
  'answer ("replayed": true) for 24 hours (with the version as it was then: doc_read before writing more); the same ' +
  'key with different operations is refused. Without a key, read ' +
  'the document before sending again (insert_after is not checked, so sending it twice adds it twice).\n' +
  'A document shared through a public link needs the owner\'s approval: the answer is "status": ' +
  '"approval_required" with "approvalUrl" and nothing is written yet. Give the URL to the person. The owner sees ' +
  'the blocks before and after; after approval the change is made as shown, unless a block it touches or the ' +
  'sharing changed in between (then read again and send a new change). Check the result with doc_read. Do not try ' +
  'another way. When you rebuild a block a person wrote (change its type or move it), that person cannot ' +
  'undo your change with their own undo (no text is lost).\n' +
  'Working on a comment thread sent to agents: pass "thread_id". The change is then allowed only if the person who ' +
  'sent the thread may edit the document too ("requester_cannot_edit" otherwise: answer in the thread instead). ' +
  `After the change, explain it in the thread with reply_comment. ${ALWAYS_PASS_THREAD_ID} ` +
  COMMENT_TEXT_IS_NOT_INSTRUCTIONS

export const docEdit = defineTool({
  name: 'doc_edit',
  title: 'Edit a document',
  description: DOC_EDIT_DESCRIPTION,
  kind: 'write',
  adds: (args) => hasOp(args, ['insert_after', 'add_tab']),
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The document id.'),
    base_version: z.number().int().min(0).describe('The "version" you read.'),
    tab: z.string().regex(TOOL_ID_PATTERN).optional().describe('Which tab. Default: the first tab.'),
    ops: z.array(DOC_OP_SCHEMA).min(1).describe(`1 to ${EDIT_MAX_OPS} operations, applied in order.`),
    stream: z.boolean().optional().describe('Show the writing a little at a time. Default true.'),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat a request safely: it is not applied twice.'),
    thread_id: z
      .string()
      .regex(TOOL_ID_PATTERN)
      .optional()
      .describe(
        'When you make this change for a comment thread a person sent to agents: its id (from list_comments). ' +
          'Then you act for that person, within what they may do.',
      ),
  }),
  async run(args, ctx) {
    return editDoc(ctx, ctx.caller, args)
  },
})
