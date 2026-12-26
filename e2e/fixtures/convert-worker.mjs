// T2a-5 のブラウザーのテスト（e2e/doc-editor-real.spec.ts）だけが立てる Worker。**配る束には入らない。**
// 本物の Worker（T1-11 の作り物のログインの前置き。packages/api/test/workerd/fixtures/local-login-worker.mjs）を
// そのまま使い、部屋のクラスだけを、行き先の形を文書ごとに切り替えられるものにする（段1の文書を作るため。
// 本体の既定は T2a-5 からエディターの形）。T2a-2 の workerd のテストの EditorRoomFixture と同じやり方。
//   POST /__fixture/target/<文書>?v=1|2   その文書の部屋の行き先の形
//   POST /__fixture/restart/<文書>        その文書の部屋を落とす（次に開くと、読み込み直す＝形を変える）
// TG-5: スライドの部屋は、HTML のスライドを開いた版（SLIDES_RULES.html = 4）を名乗る（e2e/slides-html-real.spec.ts）。
// 本番の既定（SLIDES_RULES_TARGET = notes）は変えない。HTML のスライドは、このサーバーでだけ足せる。
// TJ-10: M4 の比べの道具（e2e/slides-convert-m4-real.spec.ts）が、デッキごとにスライドの決まりの版を 5（html_only。型の
// スライドをやめた版）にできる。開くと部屋が型のデッキを HTML に移す。本番の行き先は 4 のまま（M4 はしない）。
//   POST /__fixture/slides/<デッキ>?v=4|5   そのデッキの部屋のスライドの決まりの版（既定 4）
import base, { ArtifactRoom } from '../../packages/api/test/workerd/fixtures/local-login-worker.mjs'

/** `SLIDES_RULES.html`（packages/shared/src/close-codes.ts）。 */
const SLIDES_RULES_HTML = 4
/** `SLIDES_RULES.html_only`（TJ-10）。 */
const SLIDES_RULES_HTML_ONLY = 5

export class ConvertRoom extends ArtifactRoom {
  tuning() {
    let target = 2
    try {
      const row = this.ctx.storage.sql.exec('SELECT v FROM fixture_target').toArray()[0]
      if (row) target = Number(row.v)
    } catch {
      // 表が無い: 既定（エディターの形）
    }
    let slides = SLIDES_RULES_HTML
    try {
      const row = this.ctx.storage.sql.exec('SELECT v FROM fixture_slides').toArray()[0]
      if (row) slides = Number(row.v)
    } catch {
      // 表が無い: 既定（HTML のスライドを開いた版）
    }
    return { ...super.tuning(), docRulesTarget: target, slidesRules: slides }
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/fixture/target') {
      const v = Number(url.searchParams.get('v'))
      if (v !== 1 && v !== 2) return Response.json({}, { status: 400 })
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_target (v INTEGER NOT NULL)')
      this.ctx.storage.sql.exec('DELETE FROM fixture_target')
      this.ctx.storage.sql.exec('INSERT INTO fixture_target VALUES (?)', v)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/fixture/slides') {
      const v = Number(url.searchParams.get('v'))
      if (v !== SLIDES_RULES_HTML && v !== SLIDES_RULES_HTML_ONLY) return Response.json({}, { status: 400 })
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_slides (v INTEGER NOT NULL)')
      this.ctx.storage.sql.exec('DELETE FROM fixture_slides')
      this.ctx.storage.sql.exec('INSERT INTO fixture_slides VALUES (?)', v)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/fixture/restart') {
      setTimeout(() => this.ctx.abort('fixture restart'), 10)
      return Response.json({ ok: true })
    }
    return super.fetch(request)
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const m = url.pathname.match(/^\/__fixture\/(target|restart|slides)\/([A-Za-z0-9_-]+)$/)
    if (m && request.method === 'POST') {
      const stub = env.ROOM.get(env.ROOM.idFromName(m[2]))
      return stub.fetch(`http://room/fixture/${m[1]}?v=${url.searchParams.get('v') ?? ''}`)
    }
    return base.fetch(request, env, ctx)
  },
  scheduled: base.scheduled,
}
