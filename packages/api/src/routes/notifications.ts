// アプリの中の知らせ（T2b-1。SPEC v06 の T2b-1 の行と6章「知らせ」）の経路。芯は db/notifications.ts。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET  /api/notifications              自分あての知らせ（新しい順、最大100）と、読んでいない数
//   GET  /api/notifications/count        読んでいない数だけ（左のメニューの印）
//   POST /api/notifications/read-all     自分あてを全部既読にする
//   POST /api/notifications/:id/read     1つを既読にする（自分あてで、今の権限で見えるものだけ。ほかは 404）
//   GET  /api/notifications/mail         通知メールの自分の設定（TM-3。配置のメールの有無、種類ごとのオン・オフ、言葉）
//   PUT  /api/notifications/mail         通知メールの自分の設定を変える（送った項目だけ。自分の分だけ）
//
// 決まり:
// - **人だけ**（セッション）。API キー・OAuth のエージェントには、403 `people_only`（人あての知らせを、
//   エージェントが読んだり既読にしたりしない）。
// - **中身を返さない。** 返すのは、種類・時刻・既読か・済んだか・文書の ID・種類・題（今の権限がある人にだけ）・承認の ID。
// - 権限の無くなった知らせは、一覧にも数にも出ない（db/notifications.ts の visibleNotices）。開いた先でも確かめる。
// - コメントの知らせ（comment.thread・comment.reply。TM-3）は、行を持たず、読むときに作る（db/comment-notices.ts）。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { countUnread, listNotices, markAllNoticesRead, markNoticeRead } from '../db/notifications'
import { InputError, readJsonObject } from '../lib/artifact-input'
import { parseMailSettingsChange, readMailSettings, writeMailSettings } from '../mail/settings'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv } from '../types'

export const notificationRoutes = new Hono<AppEnv>()

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

const signedOut = (c: Context<AppEnv>) =>
  c.json(apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'), API_STATUS.unauthorized)

const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  await next()
})

/** 人だけ（セッション）。エージェントは断る。 */
const peopleOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('person').via !== 'session') {
    return c.json(
      apiError('people_only', 'Only people can read their notifications.', 'Open the app to see your notifications.'),
      API_STATUS.forbidden,
    )
  }
  await next()
})

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const iso = (ms: number) => new Date(ms).toISOString()

notificationRoutes.get('/notifications', noStore, peopleOnly, async (c) => {
  const { items, unread } = await listNotices(c.get('db'), c.get('person'), Date.now())
  return c.json({
    items: items.map((n) => ({
      id: n.id,
      type: n.type,
      createdAt: iso(n.createdAt),
      read: n.read,
      done: n.done,
      artifact: n.artifact,
      approvalId: n.approvalId,
      threadId: n.threadId,
    })),
    unread,
  })
})

notificationRoutes.get('/notifications/count', noStore, peopleOnly, async (c) => {
  return c.json({ unread: await countUnread(c.get('db'), c.get('person'), Date.now()) })
})

notificationRoutes.post('/notifications/read-all', noStore, peopleOnly, writeLimit, async (c) => {
  await markAllNoticesRead(c.get('db'), c.get('person').userId, Date.now())
  return c.json({ ok: true })
})

notificationRoutes.post('/notifications/:id/read', noStore, peopleOnly, writeLimit, async (c) => {
  const id = c.req.param('id')
  if (!ID_RE.test(id)) return notFound(c)
  const ok = await markNoticeRead(c.get('db'), c.get('person'), id, Date.now())
  return ok ? c.json({ ok: true }) : notFound(c)
})

notificationRoutes.get('/notifications/mail', noStore, peopleOnly, async (c) => {
  const settings = await readMailSettings(c.get('db'), c.env ?? {}, c.get('person').userId, Date.now())
  return settings ? c.json(settings) : signedOut(c)
})

notificationRoutes.put('/notifications/mail', noStore, peopleOnly, writeLimit, async (c) => {
  let body: Record<string, unknown>
  try {
    body = await readJsonObject(c)
  } catch (err) {
    if (err instanceof InputError) return c.json(err.body, err.status)
    throw err
  }
  const change = parseMailSettingsChange(body)
  if (typeof change === 'string') {
    return c.json(
      apiError(
        'invalid_setting',
        change,
        'Send { "categories": { "reply": false } }, { "all": true } or { "locale": "en" }.',
      ),
      422,
    )
  }
  const db = c.get('db')
  const userId = c.get('person').userId
  const now = Date.now()
  if (!(await writeMailSettings(db, userId, change, now))) return signedOut(c)
  const settings = await readMailSettings(db, c.env ?? {}, userId, now)
  return settings ? c.json(settings) : signedOut(c)
})
