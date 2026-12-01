// テスト用の入口。発行・一覧・取り消しだけは、セッションの人をテストから渡す。
// /api/* は本体の app.ts がそのまま受ける。
import { Hono } from 'hono'
import { app } from '../../../src/app.ts'
import { onError, primaryDb, withDb } from '../../../src/db/client.ts'
import { seedUser } from '../../../src/db/seed.ts'
import { apiKeys } from '../../../src/routes/api-keys.ts'

const userId = 'workerd-api-key-test-user'
const fixture = new Hono()
fixture.onError(onError)
fixture.post('/fixture/setup', async (c) => {
  await seedUser(primaryDb(c.env.DB), { id: userId })
  return c.body(null, 204)
})
fixture.get('/fixture/audit', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT action FROM audit_log ORDER BY created_at, rowid').all()
  return c.json(results.map(({ action }) => action))
})
fixture.use('/fixture/*', withDb, async (c, next) => {
  c.set('person', { via: 'session', userId, loginProvider: 'access' })
  await next()
})
fixture.route('/fixture', apiKeys)

export default {
  fetch(request, env, ctx) {
    const target = new URL(request.url).pathname.startsWith('/fixture/') ? fixture : app
    return target.fetch(request, env, ctx)
  },
}
