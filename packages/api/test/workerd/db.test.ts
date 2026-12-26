import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer } from './dev-server'

// 表・ensureUser・権限の関数を、本物の workerd の D1 の上で確かめる（T1-3）。
//
// 1. 空の D1 に、本体の設定（wrangler.jsonc）のまま `wrangler d1 migrations apply DB --local` を当てる
//    （リモートには当てない。保存の場所は、使い捨てのフォルダ）。
// 2. 同じ D1 を束ねた、テスト用の小さな Worker（fixtures/t1-3-worker.mjs）を立てる。本体の入口には
//    テスト用の道を足さないので、本体のコード（src/）を読み込むだけの入口を別に置いてある。
// 3. 場面ごとに、本体の関数を D1 の上で動かし、結果を確かめる。
//
// bun の上のテスト（src/）は、D1 の代わりに手元の SQLite を使う。ここで見るのは、D1 で違いが出うる所:
// 移行の適用、外部キーが実際に効くこと、batch が1つの取引であること、batch の結果が列の名前で返ること、
// `json_each` で並びを渡せること、同時の呼び出し。

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const FIXTURE_CONFIG = 'test/workerd/fixtures/wrangler.t1-3.jsonc'

let stateDir: string
let server: DevServer
let migrationOutput = ''

function applyMigrations(config: string): { exitCode: number; output: string } {
  const proc = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', stateDir],
    {
      cwd: API_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
      // 確認で止まらないようにする。外へは何も送らない。
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  )
  return { exitCode: proc.exitCode ?? 1, output: `${proc.stdout.toString()}\n${proc.stderr.toString()}` }
}

async function run<T>(scenario: string): Promise<T> {
  const res = await fetch(`${server.base}/run/${scenario}`, { method: 'POST' })
  const body = await res.json()
  if (res.status !== 200) throw new Error(`scenario ${scenario} failed: ${JSON.stringify(body)}`)
  return body as T
}

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-db-'))
  // 本体の設定のまま当てる（wrangler.jsonc の `migrations_dir` が正しいことも、ここで確かめる）。
  const applied = applyMigrations('wrangler.jsonc')
  migrationOutput = applied.output
  if (applied.exitCode !== 0) throw new Error(`wrangler d1 migrations apply failed:\n${applied.output}`)
  server = await startDevServer({ config: FIXTURE_CONFIG, stateDir })
})

afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

describe('migrations on a real local D1', () => {
  test('`wrangler d1 migrations apply --local` applies every file to an empty database', async () => {
    expect(migrationOutput).toContain('0000_tables.sql')
    expect(migrationOutput).toContain('0001_immutable_rows.sql')
    // 0002: artifacts.purge_progress（完全に消すときの続きの位置。直し C の 58）。
    expect(migrationOutput).toContain('0002_purge_progress.sql')
    // 0003: versions.title（写したときの題。直しの一覧の 11）。
    expect(migrationOutput).toContain('0003_version_title.sql')
    // 0004: artifacts の「最後に直した人」の5列（T2a-11）。
    expect(migrationOutput).toContain('0004_last_editor.sql')
    // 0005: エージェントの質問のカード（questions。T2a-10）。
    expect(migrationOutput).toContain('0005_questions.sql')
    // 0006: アプリの中の知らせ（notifications.approval_id・question_id と索引。T2b-1）。
    expect(migrationOutput).toContain('0006_notices.sql')
    // 0007: 種類の新しい列（artifacts.kind_v2 と引き金。TC-1。前後の比べは kinds-migration.test.ts）。
    expect(migrationOutput).toContain('0007_kinds.sql')
    // 0008: 公開リンクの印を鍵で閉じたもの（shares.link_token_enc。T2b-8。列を足すだけ）。
    expect(migrationOutput).toContain('0008_link_token_enc.sql')
    // 0009: メール（mail_outbox・mail_blocks・mail_state。TM-1。表を足すだけ）。
    // 0010: コメントの時刻の索引（comments_created。TM-3 の通知メールのまとめ。索引を足すだけ）。
    expect(migrationOutput).toContain('0009_mail.sql')
    expect(migrationOutput).toContain('0010_comment_created.sql')
    // 0011: 招待（invitations。TM-2。表を足すだけ）。
    expect(migrationOutput).toContain('0011_invitations.sql')
    // 0012: 文書のページの幅（artifacts.page_width。T2b-13。列を足すだけ）。
    expect(migrationOutput).toContain('0012_page_width.sql')
    // 0013: 管理者の設定（orgs の6列。TC-3。列を足すだけ）。
    expect(migrationOutput).toContain('0013_org_settings.sql')
    // 0014: メールを最後に確かめた時刻（users.email_checked_at。TM-4。列を足すだけ）。
    expect(migrationOutput).toContain('0014_email_checked.sql')
    // 0015: チームの組織（orgs.created_by・orgs.deleted_at。TK-1a。列を足すだけ）。
    expect(migrationOutput).toContain('0015_team_orgs.sql')
    // 0016: 退会（account_deletions と users.deleted_at。TK-5。表と列を足すだけ）。
    expect(migrationOutput).toContain('0016_account_deletion.sql')
    // 0017: メールの言語（mail_outbox.locale_v2 と、前からいる人の空のメールの言語を ja に。TI-5）。
    expect(migrationOutput).toContain('0017_mail_locale.sql')
    // 0018: 一覧のカードの下見（artifact_previews。TH-2。表を足すだけ）。
    expect(migrationOutput).toContain('0018_artifact_previews.sql')
    // 0019: 招待メールの全体の数を数える索引（mail_outbox_purpose_created。TU-3。索引を足すだけ）。
    expect(migrationOutput).toContain('0019_mail_outbox_purpose.sql')
    // 0020: エージェントの上げる券（upload_tickets。TD-6。表を足すだけ）。
    expect(migrationOutput).toContain('0020_upload_tickets.sql')
    // 0021: 最後に開いた時刻（recent_opens。左のメニューの「最近使ったもの」。表を足すだけ）。
    expect(migrationOutput).toContain('0021_recent_opens.sql')
    // 0022: プロジェクト（projects・project_members・project_pins・project_invitations と folders.project_id の写し）。
    expect(migrationOutput).toContain('0022_projects.sql')
    const schema = await run<{ tables: string[]; triggers: string[]; indexes: number; applied: string[] }>('schema')
    expect(schema.applied).toEqual([
      '0000_tables.sql',
      '0001_immutable_rows.sql',
      '0002_purge_progress.sql',
      '0003_version_title.sql',
      '0004_last_editor.sql',
      '0005_questions.sql',
      '0006_notices.sql',
      '0007_kinds.sql',
      '0008_link_token_enc.sql',
      '0009_mail.sql',
      '0010_comment_created.sql',
      '0011_invitations.sql',
      '0012_page_width.sql',
      '0013_org_settings.sql',
      '0014_email_checked.sql',
      '0015_team_orgs.sql',
      '0016_account_deletion.sql',
      '0017_mail_locale.sql',
      '0018_artifact_previews.sql',
      '0019_mail_outbox_purpose.sql',
      '0020_upload_tickets.sql',
      '0021_recent_opens.sql',
      '0022_projects.sql',
    ])
    expect(schema.tables).toHaveLength(37)
    expect(schema.tables).toContain('recent_opens')
    expect(schema.tables).toContain('projects')
    expect(schema.tables).toContain('project_invitations')
    expect(schema.tables).toContain('artifact_previews')
    expect(schema.tables).toContain('upload_tickets')
    expect(schema.tables).toContain('account_deletions')
    expect(schema.tables).toContain('questions')
    expect(schema.tables).toContain('oauth_refresh_tokens')
    expect(schema.tables).toContain('audit_log')
    expect(schema.triggers).toEqual([
      'artifacts_kind_fixed',
      'artifacts_kind_from_legacy',
      'artifacts_kind_pair_insert',
      'artifacts_kind_pair_update',
      'audit_log_no_update',
      'versions_no_update',
    ])
    // 索引の数は、移行のファイルに書いてある数と同じ（1つも落ちていない）。
    const written = [
      '0000_tables.sql',
      '0005_questions.sql',
      '0006_notices.sql',
      '0009_mail.sql',
      '0010_comment_created.sql',
      '0011_invitations.sql',
      '0016_account_deletion.sql',
      '0019_mail_outbox_purpose.sql',
      '0020_upload_tickets.sql',
      '0021_recent_opens.sql',
      '0022_projects.sql',
    ]
      .map((f) => readFileSync(join(API_DIR, 'drizzle', f), 'utf8').match(/^CREATE (UNIQUE )?INDEX /gm)?.length ?? 0)
      .reduce((a, b) => a + b, 0)
    expect(schema.indexes).toBe(written)
    expect(schema.indexes).toBeGreaterThan(40)
  })

  test('applying again finds nothing to do (the same folder serves the app config and the fixture)', () => {
    const again = applyMigrations(FIXTURE_CONFIG)
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain('No migrations to apply')
  })
})

describe('constraints are enforced by D1 itself', () => {
  test('foreign keys, unique rules, CHECKs, NOT NULL and the no-update trigger all refuse', async () => {
    const result = await run<Record<string, string | number | null | unknown[]>>('constraints')
    expect(result.foreignKey).toMatch(/FOREIGN KEY constraint failed/)
    expect(result.unique).toMatch(/UNIQUE constraint failed: users\.login_provider, users\.external_id/)
    // 種類（TC-1）: 正は列 kind_v2（5つ）。古い列 kind の CHECK（doc・board・page）も残っている。
    expect(result.check).toMatch(/CHECK constraint failed: artifacts_kind_v2_chk/)
    expect(result.legacyCheck).toMatch(/CHECK constraint failed: artifacts_kind_chk/)
    // API キーの期限は必須。秘密そのものは、ハッシュの列に入らない。
    expect(result.notNull).toMatch(/NOT NULL constraint failed: api_keys\.expires_at/)
    expect(result.plainSecret).toMatch(/CHECK constraint failed: api_keys_hash_chk/)
    expect(result.immutableVersion).toMatch(/versions are immutable/)
    expect(result.versionsLeft).toBe(1)
    // 外部キーは、既定で効いている。切ろうとしても、次の問い合わせでは効いている。
    expect(result.afterPragmaOff).toMatch(/FOREIGN KEY constraint failed/)
  })

  test('a batch is one transaction: when a later statement fails, the earlier one is not kept', async () => {
    const result = await run<{ error: string | null; userLeft: number }>('batchIsAtomic')
    expect(result.error).toMatch(/FOREIGN KEY constraint failed/)
    expect(result.userLeft).toBe(0)
  })

  test('event numbers taken inside the INSERT: 20 at once give 1..20, no gap, no clash', async () => {
    const result = await run<{ errors: string[]; seqs: number[] }>('eventNumbers')
    expect(result.errors).toEqual([])
    expect(result.seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })
})

describe('ensureUser on D1', () => {
  test('ten simultaneous first sign-ins of one person: one user, one org, one membership', async () => {
    const result =
      await run<Record<string, number | string | boolean | { batches: number; loose: number }>>('ensureConcurrent')
    expect(result.allOk).toBe(true)
    expect(result.distinctUsers).toBe(1)
    expect(result.created).toBe(1)
    expect(result.userRows).toBe(1)
    expect(result.personalOrgs).toBe(1)
    expect(result.memberships).toBe(1)
    expect(result.role).toBe('owner')
    // もう居る人は、読むだけの問い合わせ1回（batch なし）。
    expect(result.secondCall).toEqual({ batches: 0, loose: 1 })
    expect(result.sessions).toBe(0)
  })

  test('self-host: the owner is the person with the configured email; without the setting nobody gets in', async () => {
    const r = await run<Record<string, unknown>>('bootstrapOwner')
    // 設定が無い・置き換え前の値・メールの形でない: 断る。行は増えない。D1 に1度も聞いていない。
    expect(r.refused).toEqual([
      { ok: false, reason: 'bootstrap_owner_not_configured', detail: 'missing' },
      { ok: false, reason: 'bootstrap_owner_not_configured', detail: 'placeholder' },
      { ok: false, reason: 'bootstrap_owner_not_configured', detail: 'not_an_email' },
    ])
    expect(r.refusedCalls).toEqual({ batches: 0, loose: 0 })
    expect(r.rowsAfterRefusal).toBe(0)
    // 先に入った別の人は member。設定したメール（大文字・小文字の違う書き方）を持つ、別の ID の4人が同時に入っても、
    // owner は1人だけ（コードレビュー2回目の指摘: 同じメールを名乗る別の ID を、2人目の owner にしない）。
    expect(r.firstRole).toBe('member')
    expect(r.candidateUsers).toBe(4)
    expect(r.candidateRoles).toEqual(['member', 'member', 'member', 'owner'])
    expect(r.becameOwner).toBe(1)
    expect(r.otherRole).toBe('member')
    // owner の本人が入り直しても、答えは変わらない。後から来た同じメールの人は member。
    expect(r.againRoles).toEqual(['owner:false:true'])
    expect(r.latecomerRole).toBe('member')
    expect(r.sameOrg).toBe(1)
    expect(r.instanceOrgs).toBe(1)
    // 前から member だった人: 設定がその人のメールになっても、owner が居る間は member のまま。
    expect(r.lateBefore).toBe('member')
    expect(r.lateWhileOwner).toEqual({ role: 'member', becameOwner: false })
    // owner が外された後に入ると、owner になる（同じ人の行のまま）。生きている owner は、いつも1人。
    expect(r.lateAfter).toEqual({ role: 'owner', becameOwner: true, sameUser: true })
    expect(r.liveOwners).toBe(1)
    expect(r.liveOwnerIsLate).toBe(true)
    expect(r.sessions).toBe(0)
  })
})

describe('the permission decision on D1', () => {
  test('roles, the admin who cannot read, the editor who cannot rename, and one batch for 125 people', async () => {
    const r = await run<Record<string, unknown>>('authz')
    expect(r.viewerReads).toBe('ok:viewer')
    expect(r.editorEdits).toBe('ok:editor')
    // 編集者は、題・フォルダ・共有を変えられない。
    expect(r.editorRenames).toBe('403:role_insufficient')
    expect(r.editorMoves).toBe('403:role_insufficient')
    expect(r.editorShares).toBe('403:role_insufficient')
    expect(r.ownerRenames).toBe('ok:owner')
    // 管理者は、共有されていない文書の中身を読めない（あることも分からない）。修復だけできる。
    expect(r.adminReads).toBe('404:no_role')
    expect(r.adminRepairs).toBe('ok:null')
    // 脱退・無効・ごみ箱の後は、何もできない。
    expect(r.removedReads).toBe('404:not_member')
    expect(r.inactiveReads).toBe('403:user_inactive')
    expect(r.trashedOwnerReads).toBe('404:trashed')
    expect(r.trashedOwnerRestores).toBe('ok:owner')
    // ゲスト: その人あての共有の役割だけ。組織には作れない。外部共有がオフの間は止まり、オンで再開する。
    expect(r.guestEdits).toBe('ok:editor')
    expect(r.guestViewerEdits).toBe('403:role_insufficient')
    expect(r.guestWithoutShare).toBe('404:no_role')
    expect(r.guestCreates).toBe('403:role_insufficient')
    expect(r.guestOff).toEqual(['404:external_sharing_off', 'ok:editor', 'ok:editor'])
    expect(r.missing).toBe('404:artifact_missing')
    // 材料集めは、1人でも125人でも、D1 への問い合わせ1回・文10（プロジェクトの3つを含む）。部屋（roomAccess）は、
    // カーソルの名前の文を1つ相乗りさせるので11（T1-9。問い合わせは1回のまま）。
    expect(r.single).toEqual({ batches: 1, loose: 0, statements: 10 })
    expect(r.many).toEqual({ batches: 1, loose: 0, statements: 11 })
    expect(r.roomSize).toBe(3 + 60)
    // T2a-13: 部屋は、同じ1回で、文書の今の meta_rev も受け取る（書く直前の照らし直しに使う）。
    expect(r.roomOwner).toEqual({
      role: 'owner',
      canEdit: true,
      canComment: true,
      expiresAt: null,
      name: null,
      metaRev: expect.any(Number),
    })
    expect(r.roomViewer).toEqual({
      role: 'viewer',
      canEdit: false,
      canComment: false,
      expiresAt: null,
      name: null,
      metaRev: expect.any(Number),
    })
    expect(r.roomHasAdmin).toBe(false)
    expect(r.roomHasRemoved).toBe(false)
    expect(r.roomCrowd).toBe(60)
    expect(r.sessions).toBe(0)
  })

  test('the list filter (SQL) and the decision agree on D1; a list is one statement', async () => {
    const r = await run<{
      people: Record<string, { listed: string[]; decided: string[]; listCalls: { batches: number; loose: number } }>
      key: Record<string, { listed: number; decided: number }>
      sessions: number
    }>('listAndLink')
    for (const [who, row] of Object.entries(r.people)) {
      expect([who, row.listed]).toEqual([who, row.decided])
      expect(row.listCalls).toEqual({ batches: 0, loose: 1 })
    }
    expect(r.people.owner.listed).toEqual(['doc:owner', 'extra:commenter'])
    expect(r.people.viewer.listed).toEqual(['doc:viewer', 'extra:commenter'])
    // 管理者は、自分のもの（extra）だけ。共有されていない doc は出ない。
    expect(r.people.admin.listed).toEqual(['extra:owner'])
    expect(r.people.member.listed).toEqual(['extra:commenter'])
    for (const who of ['removed', 'inactive', 'outsider', 'guestNoShare']) expect(r.people[who].listed).toEqual([])
    // ゲストには、その人あての共有だけが出る（組織の全員あての extra は出ない）。
    expect(r.people.guestEditor.listed).toEqual(['doc:editor'])
    // API キーからの一覧も、判定と同じ: 生きている鍵では2件。壊れた鍵（知らない言葉、文字でない要素、
    // 数でない期限）では、判定も一覧も0件。
    expect(r.key).toEqual({
      keyGood: { listed: 2, decided: 2 },
      keyUnknownWord: { listed: 0, decided: 0 },
      keyNotText: { listed: 0, decided: 0 },
      keyBadExpiry: { listed: 0, decided: 0 },
    })
    expect(r.sessions).toBe(0)
  })

  test('a public link on D1: the pinned version stays, external sharing off stops it and on resumes it', async () => {
    const r = await run<{
      versions: { a: number; b: number }
      link: Record<string, unknown>
    }>('listAndLink')
    expect(r.versions).toEqual({ a: 1, b: 2 })
    // batch の結果は、列の名前で返る。共有の ID と文書の ID を取り違えていないこと。
    expect(r.link.pinned).toEqual({ versionNo: 1, sameArtifact: true, sameShare: true })
    expect(r.link.latest).toBe(2)
    expect(r.link.off).toBe('external_sharing_off')
    expect(r.link.on).toBe('ok')
    expect(r.link.byPlainToken).toBe(false)
    expect(r.link.linkCalls).toEqual({ batches: 1, loose: 0 })
  })
})

describe('removing a person or turning them into a guest, on D1', () => {
  test('ownership moves in the same transaction; a refusal changes nothing; the last owner stays', async () => {
    const r = await run<Record<string, unknown>>('reassign')
    // 断る場面: 理由が返り、所属・持ち主・共有・監査の記録は、1行も変わっていない。
    expect(r.refused).toEqual({
      noRecipient: { ok: false, block: 'has_artifacts', owned: 2 },
      toGuest: { ok: false, block: 'recipient_not_eligible', owned: 2 },
      toSelf: { ok: false, block: 'same_person', owned: 2 },
      ownerByAdmin: { ok: false, block: 'owner_required', owned: 0 },
      lastOwner: { ok: false, block: 'last_owner', owned: 0 },
      byMember: { ok: false, block: 'not_allowed', owned: 0 },
    })
    expect(r.unchanged).toBe(true)
    expect(r.rolledBack).toBe(true)
    expect(r.concurrentSafe).toBe(true)
    // 判定: 管理者は通る。メンバーは通らない。
    expect(r.decided).toEqual({ ok: true, orgRole: 'admin' })
    expect(r.decidedForMember).toBe('access:403')
    // 書き込みは、D1 への問い合わせ1回（batch 1つ）。持ち主が2つとも移り（ごみ箱の中も）、meta_rev が1進む。
    expect(r.calls).toEqual({ batches: 1, loose: 0 })
    expect(r.moved).toEqual({
      ok: true,
      moved: 2,
      movedArtifactIds: 2,
      membership: { role: 'member', removed: true },
      // 持ち主には自分あての指名の共有が無い。キーと許可は、渡さなければ取り消さない（直しの一覧の 60）。
      sharesRevoked: 0,
      revokedShareArtifactIds: [],
      keysRevoked: 0,
      revokedGrantIds: [],
    })
    expect(r.owners).toBe(true)
    expect(r.metaRevs).toEqual([1, 1])
    expect(r.trashedStillTrashed).toBe(1)
    expect(r.ownedLeft).toBe(0)
    // 監査の記録: 文書ごとに1行と、所属の変更の1行。
    expect(r.auditActions).toEqual(['artifact.owner.transfer', 'artifact.owner.transfer', 'org.member.remove'])
    expect(r.auditDetail).toMatchObject({ moved: 2 })
    // 新しい持ち主あての古い共有は取り消す。新しい持ち主は、持ち主として使える。外された人は何もできない。
    // 移した管理者は、読めないまま。
    expect(r.revokedSharesOfRecipient).toBe(2)
    expect(r.newOwnerShares).toBe('ok:owner')
    expect(r.removedReads).toBe('404:not_member')
    expect(r.adminReads).toBe('404:no_role')
    // 持ち物の無い人は、移す先なしで、ゲストに替えられる。
    expect(r.toGuest).toEqual({
      ok: true,
      moved: 0,
      movedArtifactIds: [],
      membership: { role: 'guest', removed: false },
      // ゲストに替えるだけなら、指名の共有は残す（直しの一覧の 60）。
      sharesRevoked: 0,
      revokedShareArtifactIds: [],
      keysRevoked: 0,
      revokedGrantIds: [],
    })
    // 外部共有がオフの間は、組織の外の人を、ゲストとして足さない。オンに戻すと、足せる。
    expect(r.guestWhileOff).toEqual({ role: null, added: false, block: 'external_sharing_off' })
    expect(r.guestWhenOn).toEqual({ role: 'guest', added: true, block: null })
    expect(r.sessions).toBe(0)
  })

  test('fix 60: removing someone revokes their named shares, keys and grants in the same transaction on D1', async () => {
    const r = await run<{ revoke: Record<string, unknown> }>('reassign')
    const { revoke } = r
    expect(revoke.before).toMatchObject({ shares: 2, keys: 1, grants: 1 })
    // 断られた外しと、途中で失敗した外しでは、何も取り消さず、監査も増えない。
    expect(revoke.refused).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
    expect(revoke.afterRefused).toEqual(revoke.before)
    expect(revoke.aborted).toBe(true)
    expect(revoke.afterAborted).toEqual(revoke.before)
    expect(revoke.result).toEqual({
      ok: true,
      moved: 0,
      movedArtifactIds: [],
      membership: { role: 'member', removed: true },
      sharesRevoked: 2,
      revokedShareArtifactIds: 2,
      keysRevoked: 1,
      revokedGrantIds: 1,
    })
    // 共有2つ・キー1つ・許可1つの取り消しの監査と、所属の1行。
    const before = revoke.before as { audit: number }
    // 出来事 share.changed は、共有を取り消した文書ごとに1つ（doc と trashed）。
    const was = revoke.before as { audit: number; shareEvents: number }
    expect(revoke.after).toEqual({
      shares: 0,
      keys: 0,
      grants: 0,
      audit: before.audit + 5,
      shareEvents: was.shareEvents + 2,
    })
  })
})

describe('list card previews on D1（TH-2・TH-4）', () => {
  test('newer wins on write; 24 IDs in one read return only the readable ones; purge removes the row', async () => {
    const r = await run<{
      afterOld: { rev: number; json: string }
      afterSame: { rev: number; json: string }
      missing: string | null
      missingRows: number
      status: number
      cacheControl: string
      asked: number
      returned: string[]
      mine: string[]
      first: { rev: number; data: unknown }
      afterPurge: number
      roomReset: { rev: number; json: string }
      cronAfter: { rev: number; json: string }
      roomAhead: { rev: number; json: string }
    }>('previews')
    expect(r.afterOld.rev).toBe(5)
    expect(r.afterOld.json).toContain('rev5')
    expect(r.afterSame.json).toContain('same')
    expect(r.missing).toBeNull()
    expect(r.missingRows).toBe(0)
    expect(r.asked).toBe(24)
    expect(r.status).toBe(200)
    expect(r.cacheControl).toBe('private, no-store')
    // 組織の外の1つは答えに入らない。
    expect(r.returned).toEqual(r.mine)
    expect(r.first).toEqual({ rev: 5, data: { v: 1, kind: 'doc', blocks: [{ t: 'p', s: 'same' }] } })
    expect(r.afterPurge).toBe(0)
    // 部屋の書き込み: rev 5 の行に、数え直した部屋の rev 1 → 6。低い rev の cron は負ける。部屋の rev が上なら、そのまま。
    expect(r.roomReset.rev).toBe(6)
    expect(r.roomReset.json).toContain('room1')
    expect(r.cronAfter).toEqual(r.roomReset)
    expect(r.roomAhead.rev).toBe(30)
  })
})

describe('read replicas', () => {
  test('the client handed to the app cannot open a D1 session, though the binding has the API', async () => {
    const r = await run<{ bindingHasSessions: boolean; refused: string | null }>('primaryOnly')
    expect(r.bindingHasSessions).toBe(true)
    expect(r.refused).toMatch(/every query runs on the primary database/)
  })
})
