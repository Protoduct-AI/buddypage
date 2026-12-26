// TK-5（SPEC v08 の 2a 章 X3）: ほかの人の組織に残る、退会した人のコメントは「退会した人」と出す（名前は消してある）。
import { describe, expect, test } from 'bun:test'
import { marginAuthor } from './margin'
import type { CommentItem, CommentThreadItem } from './store'
import { commentLabels } from './strings'

const japanese = commentLabels('ja')
const english = commentLabels('en')

const comment = (fields: Partial<CommentItem>): CommentItem => ({
  id: 'c1',
  authorId: 'u1',
  author: null,
  authorKind: 'person',
  body: 'hello',
  deleted: false,
  createdAt: 1,
  editedAt: null,
  ...fields,
})
const thread = (first: CommentItem) => ({ id: 't1', comments: [first] }) as unknown as CommentThreadItem

describe('退会した人のコメント（TK-5）', () => {
  test('名前の代わりに「退会した人」（英語は Deleted account）。名前の無い生きている人は今までどおり「利用者」', () => {
    expect(marginAuthor(thread(comment({ authorDeleted: true })), japanese)).toBe('退会した人')
    expect(marginAuthor(thread(comment({ authorDeleted: true })), english)).toBe('Deleted account')
    expect(marginAuthor(thread(comment({})), japanese)).toBe('利用者')
    expect(marginAuthor(thread(comment({ author: '桜井' })), japanese)).toBe('桜井')
  })
})
