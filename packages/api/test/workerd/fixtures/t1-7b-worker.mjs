import { Hono } from 'hono'
import { onError, withDb } from '../../../src/db/client'
import { seedCast } from '../../../src/db/seed'
import { comments } from '../../../src/routes/comments'
import { events } from '../../../src/routes/events'

const app = new Hono()
app.onError(onError)
app.get('/api/health', (c) => c.json({ ok: true }))
app.use('*', withDb)
// Only this fixture sets Person. It is served on loopback and uses throwaway D1.
app.post('/fixture/setup', async (c) => c.json(await seedCast(c.get('db'))))
app.use('/api/*', async (c, next) => {
  const userId = c.req.header('x-test-user')
  if (!userId) return c.json({ error: 'unauthorized' }, 401)
  c.set('person', { userId, via: 'session', loginProvider: 'access' })
  return next()
})
app.route('/api', comments)
app.route('/api', events)

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, { ...env, RL_WRITE: { limit: async () => ({ success: true }) } }, ctx)
  },
}
