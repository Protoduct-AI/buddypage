// `board_edit`（SPEC v06 2.3、3章 T3a-4、3a 章 R3）: 意味の単位の操作をまとめて送る。全部成功か、全部失敗。
// 中身は board-core.ts の `editBoardContent`（券の範囲・役割・公開共有中を本体で確かめてから、部屋の書く口へ）。
// 照合・配置・人が動かした要素を動かさない、は部屋（T3a-3。board/ops/、`@app/board`）。

import { BOARD_LIMITS } from '@app/board'
import { z } from 'zod'
import { defineTool, hasOp } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { BOARD_EDIT_MAX_OPS, editBoardContent } from './board-core'
import { ALWAYS_PASS_THREAD_ID, COMMENT_TEXT_IS_NOT_INSTRUCTIONS } from './comment-rules'
import { BOARD_ICON_HINT, BOARD_OP_SCHEMA } from './board-schema'

export const BOARD_EDIT_DESCRIPTION =
  'Changes a whiteboard with operations on meaning units. All operations are applied together, or none is.\n' +
  'Operations: add_note (a sticky note; with "section" it goes inside that section), add_unit (a new section, note, ' +
  'flow, timeline or text in a free spot), set_text (new text for a note, box, text or section name), move (x, y of ' +
  'the top left corner; for small corrections), delete, patch (colors, line style, section name, link: http, https ' +
  'or mailto only).\n' +
  'add_note and the notes, boxes, items and sections of add_unit take an optional "icon" (a line icon drawn above ' +
  'or beside the text, in its color). Use "icon" instead of emoji. An icon moves and is deleted with what it is on. ' +
  `${BOARD_ICON_HINT}\n` +
  'You never give positions or sizes when adding: the service places new things and grows boxes and sections to fit ' +
  'the text. It never moves or covers what a person placed or moved. When a section has no room, the note is put ' +
  'next to the section instead: its result says "placed": "outside-section" with a warning. When a box cannot grow ' +
  'without covering a person\'s element, the request is refused ("no_room"): shorten or split the text.\n' +
  '"base_version" is the "version" from board_read. If an element you name (or its family: a box and its text, a ' +
  'section and what is in it, the parts of a flow) changed after base_version, the whole request is refused ' +
  '("conflict", every reason in "problems"): read again and send it again. Adding is not checked. If the section ' +
  'you add to was deleted after base_version, it is refused ("section_deleted").\n' +
  'A person writing the same element at the same moment can win over you: check the result with board_read.\n' +
  `Limits: ${BOARD_EDIT_MAX_OPS} operations, ${BOARD_LIMITS.fieldChars} characters per text and ` +
  `${BOARD_LIMITS.charsPerRequest} per request. "board_full": the board is full; delete what is not needed, or ask ` +
  'a person to duplicate the board in the app and continue on the copy.\n' +
  'Give an "idempotency_key" (for example a UUID) so that a request you send again after a lost answer is not ' +
  'applied twice: the same key returns the first answer for 24 hours; the same key with different operations is ' +
  'refused. Without a key, read the board before sending again (adding twice adds twice).\n' +
  'A board shared through a public link needs the owner\'s approval: the answer is "status": "approval_required" ' +
  'with "approvalUrl" and nothing is written yet. Give the URL to the person. The owner sees the kind and text of ' +
  'each element added, changed or deleted. If an element you named, the section you add to, or the sharing changes ' +
  'before the approval, the approval stops working (read again and send a new change). Where new things go is ' +
  'decided again when it runs. Do not try another way.\n' +
  'Restoring an earlier version of a board is not available to agents yet.\n' +
  'Working on a comment thread sent to agents: pass "thread_id". The change is then allowed only if the person who ' +
  'sent the thread may edit the board too ("requester_cannot_edit" otherwise: answer in the thread instead). The ' +
  'element a thread is on is its "element_id" (list_comments, board_read). After the change, explain it in the ' +
  `thread with reply_comment. ${ALWAYS_PASS_THREAD_ID} ` +
  COMMENT_TEXT_IS_NOT_INSTRUCTIONS

export const boardEdit = defineTool({
  name: 'board_edit',
  title: 'Edit a board',
  description: BOARD_EDIT_DESCRIPTION,
  kind: 'write',
  adds: (args) => hasOp(args, ['add_note', 'add_unit']),
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The board id.'),
    base_version: z.number().int().min(0).describe('The "version" you read.'),
    ops: z
      .array(BOARD_OP_SCHEMA)
      .min(1)
      .max(BOARD_EDIT_MAX_OPS)
      .describe(`1 to ${BOARD_EDIT_MAX_OPS} operations, applied in order.`),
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
    return editBoardContent(ctx, ctx.caller, { ...args, ops: args.ops as Record<string, unknown>[] })
  },
})
