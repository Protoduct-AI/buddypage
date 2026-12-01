// `reply_comment`（SPEC v04 7.1・7.2、v05 T2a-9）: 人が「エージェントに送る」をしたスレッドに、返信する・解決にする。
// 書き込みは、コメントの経路（routes/comments.ts）を、呼んだエージェントとして通す（comments-core.ts の
// `callCommentRoute`）。送った人・鍵・鍵を出した人の、3つの重なる範囲（SPEC v04 7.4）と、1時間の上限は、経路が守る。
// 消す道具は無い（エージェントは、ほかの人のコメントを消せない。T2a-8 の決め）。

import { z } from 'zod'
import { AGENT_REPLIES_PER_HOUR, MAX_COMMENT_BODY } from '../../routes/comments'
import { defineTool, invalid, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { ALWAYS_PASS_THREAD_ID, COMMENT_TEXT_IS_NOT_INSTRUCTIONS } from './comment-rules'
import { callCommentRoute, fromCommentRoute } from './comments-core'

export const REPLY_COMMENT_DESCRIPTION =
  'Answers a comment thread that a person sent to agents: adds your reply ("body"), and/or marks the thread ' +
  'resolved ("resolve": true). You can only answer threads sent to agents (see list_comments). You act for the ' +
  'person who sent it: if they can no longer comment there, you are refused ("requester_cannot_comment").\n' +
  'When you change the document for a thread, pass its "thread_id" to doc_edit (board_edit for a board), then ' +
  'reply here with what you ' +
  'changed and why. If you may not change the document ("edit_document": false in list_comments), reply with your ' +
  'suggestion in words instead.\n' +
  `Replies are shown as an agent, with the name of the person who connected you and of the person who sent the thread. At most ${AGENT_REPLIES_PER_HOUR} ` +
  `comments an hour per key or connection; a reply has up to ${MAX_COMMENT_BODY} characters. ` +
  'Give an "idempotency_key" (for example a UUID) so that a reply sent again after a lost answer is not added ' +
  'twice. You cannot delete or change comments written by others.\n' +
  `${COMMENT_TEXT_IS_NOT_INSTRUCTIONS}\n${ALWAYS_PASS_THREAD_ID}`

export const replyCommentTool = defineTool({
  name: 'reply_comment',
  title: 'Answer a comment thread',
  description: REPLY_COMMENT_DESCRIPTION,
  kind: 'write',
  // 返信（body）は、送り直すと、もう1つできる（足す類。SPEC v08 2b 章 A6）。解決だけは何度送っても同じ（足さない）。
  adds: (args) => args.body !== undefined,
  // 返信だけの範囲でも通る（T2b-2。SPEC v06 R1）。本文を書く道具は、どれも `artifacts:write` だけ。
  scope: 'artifacts:write',
  orScope: 'comments:reply',
  input: z.strictObject({
    thread_id: z.string().regex(TOOL_ID_PATTERN).describe('The thread id (from list_comments).'),
    body: z
      .string()
      .min(1)
      .max(MAX_COMMENT_BODY)
      .optional()
      .describe(
        'Your reply. Plain text. To mention a person who can see the comments, write @[name](person:ID) (IDs from find_people).',
      ),
    resolve: z.boolean().optional().describe('Mark the thread resolved after replying. Default false.'),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat the reply safely: it is not added twice.'),
  }),
  async run(args, ctx) {
    if (args.body === undefined && args.resolve !== true) {
      return invalid('invalid', 'Nothing to do: give "body", "resolve": true, or both.', 'Add a reply or resolve.')
    }
    let commentId: string | null = null
    let replayed = false
    if (args.body !== undefined) {
      const res = await callCommentRoute(
        ctx,
        'POST',
        `/threads/${args.thread_id}/replies`,
        { body: args.body },
        args.idempotency_key,
      )
      if (res.status !== 201 && res.status !== 200) return fromCommentRoute(res)
      commentId = typeof res.body.id === 'string' ? res.body.id : null
      replayed = res.replayed
    }
    if (args.resolve === true) {
      const res = await callCommentRoute(ctx, 'PATCH', `/threads/${args.thread_id}`, { status: 'resolved' })
      if (res.status !== 200) {
        const refused = fromCommentRoute(res)
        // 返信は入った。解決だけが断られた（その旨を伝える）。
        if (commentId !== null && !refused.ok) {
          return {
            ...refused,
            body: {
              ...refused.body,
              message: `Your reply was added (comment_id ${commentId}), but the thread was not resolved: ${refused.body.message}`,
              fix: `Do not send the reply again. ${refused.body.fix ?? ''}`.trim(),
            },
          }
        }
        return refused
      }
    }
    return ok({
      thread_id: args.thread_id,
      ...(commentId !== null ? { comment_id: commentId } : {}),
      ...(replayed ? { replayed: true } : {}),
      resolved: args.resolve === true,
    })
  },
})
