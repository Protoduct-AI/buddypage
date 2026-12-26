import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer, waitFor } from './dev-server'

// TM-1: 本物の workerd（`wrangler dev --local`）の、メールの束ねの「送るまね」に、当方の送る処理を通す。
// まねは送らずに、本文を `.wrangler/tmp/email/` の下に置く（出典: https://developers.cloudflare.com/email-service/observability/local-development/sending/ ）。
// ここで確かめるのは、束ねの形（`send({ to, from, subject, text, html, headers })` と `messageId`）が、手元の
// workerd で通ること、定期実行から送れること、止めるリンクが本物の入口で効くこと。断りの種類は、まねが返さないので
// src/mail/mail.test.ts が偽の束ねで確かめる。

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.tm-1.jsonc'
const NOW = Date.now()

let server: DevServer
let stateDir: string

const d1 = (command: string) => {
  const run = Bun.spawnSync(
    [
      WRANGLER,
      'd1',
      'execute',
      'DB',
      '--local',
      '--config',
      CONFIG,
      '--persist-to',
      stateDir,
      '--json',
      '--command',
      command,
    ],
    {
      cwd: API_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  )
  if (run.exitCode !== 0) throw new Error(`d1 execute failed:\n${run.stdout}\n${run.stderr}`)
  return JSON.parse(String(run.stdout)) as { results: Record<string, unknown>[] }[]
}

/** まねが端末に出した、本文のファイルの道（`Text: …`、`HTML: …`）。置き場所は wrangler が決める（止めると消える）。 */
const simulated = () =>
  [...server.logs().matchAll(/^(Text|HTML): (\S+)$/gm)].map((m) => ({ kind: m[1] as string, path: m[2] as string }))

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-mail-'))
  const applied = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    {
      cwd: API_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  )
  if (applied.exitCode !== 0) throw new Error(`migrations failed:\n${applied.stdout}\n${applied.stderr}`)
  // 組織・2人・文書・共有・送る前のメール1通（見られる人あての通知）と、見られない人あての1通。
  d1(`
    INSERT INTO orgs (id, kind, name, created_at, updated_at) VALUES ('org1', 'team', 'Team', ${NOW}, ${NOW});
    INSERT INTO users (id, login_provider, external_id, email, name, is_active, created_at, updated_at) VALUES
      ('u-owner', 'access', 'ext-owner', 'owner@example.com', 'Owner', 1, ${NOW}, ${NOW}),
      ('u-reader', 'access', 'ext-reader', 'reader@example.com', 'Reader', 1, ${NOW}, ${NOW}),
      ('u-out', 'access', 'ext-out', 'out@example.com', 'Out', 1, ${NOW}, ${NOW});
    INSERT INTO org_members (org_id, user_id, role, created_at) VALUES
      ('org1', 'u-owner', 'owner', ${NOW}), ('org1', 'u-reader', 'member', ${NOW}), ('org1', 'u-out', 'member', ${NOW});
    INSERT INTO artifacts (id, org_id, owner_id, kind, kind_v2, title, created_at, updated_at)
      VALUES ('a1', 'org1', 'u-owner', 'doc', 'doc', 'Plan', ${NOW}, ${NOW});
    INSERT INTO shares (id, artifact_id, subject_type, subject_id, role, created_by, created_at, updated_at)
      VALUES ('s1', 'a1', 'user', 'u-reader', 'viewer', 'u-owner', ${NOW}, ${NOW});
    INSERT INTO mail_outbox (id, org_id, purpose, template, category, locale, recipient_user_id, recipient_email_hash,
      actor_user_id, artifact_id, check_user_id, check_action, link_path, dedupe_key, priority, status, attempts,
      next_attempt_at, created_at) VALUES
      ('00000000-0000-4000-8000-000000000001', 'org1', 'notify', 'notify.mention', 'mention', 'ja', 'u-reader',
        '${'0'.repeat(64)}', 'u-owner', 'a1', 'u-reader', 'artifact.read', '/d/a1', 'k1', 1, 'pending', 0, ${NOW - 1000}, ${NOW}),
      ('00000000-0000-4000-8000-000000000002', 'org1', 'notify', 'notify.mention', 'mention', 'ja', 'u-out',
        '${'1'.repeat(64)}', 'u-owner', 'a1', 'u-out', 'artifact.read', '/d/a1', 'k2', 1, 'pending', 0, ${NOW - 1000}, ${NOW});
  `)
  // 送るまねの行（`send_email binding called …`）は info なので、記録の段を上げる。
  server = await startDevServer({ config: CONFIG, stateDir, args: ['--test-scheduled'], logLevel: 'info' })
}, 120_000)

afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
  // まねが置いた本文のファイルが残っていれば消す（テストの値だけだが、残さない）。
  for (const file of simulated()) rmSync(file.path, { force: true })
})

describe('mail on workerd with the local send_email simulation', () => {
  test('health is ok with the binding and a sender', async () => {
    expect((await fetch(`${server.base}/api/health`)).status).toBe(200)
  })

  test('the minute job sends the permitted notice through the binding, and skips the other', async () => {
    const fired = await fetch(`${server.base}/__scheduled?cron=${encodeURIComponent('* * * * *')}`)
    expect(fired.status).toBe(200)
    await waitFor(
      () => {
        const [r] = d1(`SELECT status FROM mail_outbox WHERE id = '00000000-0000-4000-8000-000000000001'`)
        return r?.results[0]?.status === 'sent'
      },
      'the notice to be sent',
      30_000,
    )
    const rows = d1('SELECT id, status, last_error, message_id FROM mail_outbox ORDER BY id')[0]?.results ?? []
    expect(rows[0]).toMatchObject({ status: 'sent' })
    expect(String(rows[0]?.message_id)).toMatch(/^<.+@example\.com>$/)
    expect(rows[1]).toMatchObject({ status: 'skipped', last_error: 'denied' })

    // まねの本文: 文字だけと HTML の2つ。題・本文の中身の決まり。
    await waitFor(() => simulated().length >= 2, 'the simulated email files in the log', 10_000)
    const files = simulated()
    expect(server.logs()).toContain('send_email binding called with MessageBuilder')
    expect(server.logs()).toContain('To: reader@example.com')
    expect(server.logs()).not.toContain('To: out@example.com')
    const text = readFileSync(files.find((f) => f.kind === 'Text')?.path as string, 'utf8')
    const html = readFileSync(files.find((f) => f.kind === 'HTML')?.path as string, 'utf8')
    expect(text).toContain('Owner さんが「Plan」であなたをメンションしました。')
    expect(text).toContain(`${server.base}/d/a1`)
    expect(html).toContain('<html lang="ja">')
    expect(files.length).toBe(2)

    // 止めるリンク（本物の入口。ログインなし）。ワンクリックで止まり、行が覚える。
    const link = text.match(/http:\/\/127\.0\.0\.1:\d+(\/mail\/unsubscribe\?m=\S+)/)?.[1] as string
    expect(link).toBeTruthy()
    const page = await fetch(`${server.base}${link}`)
    expect(page.status).toBe(200)
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
    // 止めるページは、メールの言語だけで出す（SPEC_i18n_v01 4.5 M5。リンクの印 `l`）。
    expect(link).toContain('&l=ja')
    const pageHtml = await page.text()
    expect(pageHtml).toContain('<html lang="ja">')
    expect(pageHtml).not.toContain('Stop this kind of notification')
    const res = await fetch(`${server.base}${link}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    })
    expect(res.status).toBe(200)
    const blocks = d1('SELECT recipient_key, scope, reason FROM mail_blocks')[0]?.results ?? []
    expect(blocks).toEqual([{ recipient_key: 'u:u-reader', scope: 'category:mention', reason: 'unsubscribed' }])
  }, 60_000)
})
