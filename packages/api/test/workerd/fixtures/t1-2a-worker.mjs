// This fixture is not the production Worker entry point. It supplies a local JWKS
// response and exposes the result of the actual login gate for assertions.
import { Hono } from 'hono'
import { app, requirePerson } from '../../../src/app'
import { withDb } from '../../../src/db/client'

const certsUrl = 'https://fixture.cloudflareaccess.com/cdn-cgi/access/certs'
const unavailableUrl = 'https://fixture-down.cloudflareaccess.com/cdn-cgi/access/certs'
const originalApp = app
let publicKeys
let keyFetches = 0

globalThis.fetch = async (resource) => {
  if (String(resource) === certsUrl) {
    keyFetches++
    return Response.json(publicKeys)
  }
  if (String(resource) === unavailableUrl) {
    keyFetches++
    return new Response(null, { status: 503 })
  }
  throw new Error('Unexpected outbound request in the auth fixture')
}

const probe = new Hono()
probe.use('/__t1_2a_fixture/person', withDb, requirePerson)
probe.get('/__t1_2a_fixture/person', (c) => c.json(c.get('person')))
probe.get('/__t1_2a_fixture/jwks-count', (c) => c.json(keyFetches))
probe.get('/__t1_2a_fixture/user-count', async (c) => {
  const count = await c.env.DB.prepare('SELECT count(*) as count FROM users').first('count')
  return c.json(count)
})
probe.notFound((c) => originalApp.fetch(c.req.raw, c.env, c.executionCtx))

export default {
  fetch(request, env, ctx) {
    publicKeys ??= JSON.parse(env.FIXTURE_JWKS ?? '{"keys":[]}')
    return probe.fetch(request, env, ctx)
  },
}
