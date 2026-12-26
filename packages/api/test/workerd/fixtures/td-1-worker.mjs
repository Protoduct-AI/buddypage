// TD-1 の workerd のテスト用の Worker（公開の入口からは使えない、テストの人を名乗れる口）。
// 経路は本物（routes/files.ts と routes/attachments.ts）。R2・D1・`crypto.DigestStream`・BYOB の読み手は workerd の本物。
import { and, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError, primaryDb } from '../../../src/db/client.ts'
import { attachments } from '../../../src/db/schema.ts'
import { seedArtifact, seedCast } from '../../../src/db/seed.ts'
import { contentKey } from '../../../src/lib/storage.ts'
import { securityHeaders } from '../../../src/middleware/security-headers.ts'
import { createAttachmentRoutes } from '../../../src/routes/attachments.ts'
import { createFileRoutes } from '../../../src/routes/files.ts'

const now = 1_800_000_000_000
const app = new Hono()
app.onError(onError)
app.use('*', securityHeaders)
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/health') return next()
  c.set('db', primaryDb(c.env.DB))
  c.set('person', { via: 'session', userId: c.req.header('X-Test-User'), loginProvider: 'access' })
  await next()
})
app.get('/api/health', (c) => c.json({ ok: true }))
app.route('/api', createAttachmentRoutes({ now: () => now, bucket: (env) => env.FILES }))
app.route('/api', createFileRoutes({ now: () => now, bucket: (env) => env.FILES }))

app.post('/fixtures/seed', async (c) => {
  const db = primaryDb(c.env.DB)
  const cast = await seedCast(db, { now })
  const second = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
  return c.json({ owner: cast.owner, doc: cast.doc, second })
})
// R2 の中身を、DigestStream で読み直したハッシュと大きさ（無ければ null）。
app.get('/fixtures/object/:hash', async (c) => {
  const object = await c.env.FILES.get(contentKey(c.req.param('hash')))
  if (!object) return c.json({ exists: false })
  const digest = new crypto.DigestStream('SHA-256')
  await object.body.pipeTo(digest)
  const hex = Array.from(new Uint8Array(await digest.digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return c.json({ exists: true, size: object.size, sha256: hex, contentType: object.httpMetadata?.contentType ?? null })
})
app.get('/fixtures/rows/:id', async (c) => {
  const db = primaryDb(c.env.DB)
  const rows = await db
    .select({
      contentHash: attachments.contentHash,
      mediaType: attachments.mediaType,
      sizeBytes: attachments.sizeBytes,
    })
    .from(attachments)
    .where(and(eq(attachments.artifactId, c.req.param('id')), isNull(attachments.versionNo)))
  return c.json(rows)
})
app.get('/fixtures/keys', async (c) => {
  const page = await c.env.FILES.list({ prefix: 'sha256/' })
  return c.json(page.objects.map((o) => o.key))
})

export default app
