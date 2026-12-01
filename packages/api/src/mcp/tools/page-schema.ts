// ページの道具（TP-3）の入力の形。MCP の道具（page-edit.ts、page-create.ts）と HTTP の経路（routes/pages.ts）が使う。
// 部屋も、同じ決まり（page/ops/request.ts）でもう1度確かめる。

import { PAGE_FORMATS, PAGE_LIMITS } from '@app/shared'
import { z } from 'zod'

/** 1つの文字の上限（字。UTF-16 の単位）。ソースの上限（バイト）より大きくはならない。 */
const TEXT_MAX = PAGE_LIMITS.sourceBytes

export const PAGE_FORMAT_SCHEMA = z
  .enum(PAGE_FORMATS)
  .describe('html (a full HTML page), react (one file whose default export is a component), svg, or mermaid.')

export const PAGE_OP_SCHEMA = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('replace'),
    find: z
      .string()
      .min(1)
      .max(TEXT_MAX)
      .describe('Text to find in the source. It must appear exactly once (add surrounding text if needed).'),
    replace: z.string().max(TEXT_MAX).describe('The text to put in its place ("" deletes it).'),
  }),
  z.strictObject({
    op: z.literal('rewrite'),
    source: z.string().max(TEXT_MAX).describe('The whole new source.'),
  }),
  z.strictObject({ op: z.literal('set_format'), format: PAGE_FORMAT_SCHEMA }),
])
