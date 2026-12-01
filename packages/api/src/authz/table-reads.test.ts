// TX-1b（守りの一覧 A1・N1）: 共有（`shares`）と所属（`org_members`）の表を直に読むソースのファイルを、見た上での一覧に固定する。
// 権限の判定は `authz/` の1か所。経路・道具・部屋がこの2つの表を直に読み、それで「見せてよいか」を決めると、判定を通らない
// 道ができる。ここに無いファイルが2つの表を読み始めたら落ちる（足すなら、判定を通らない読みでないことを確かめて、理由を書く）。
// 一覧の中のファイルは、判定の後の表示・数え・宛先探し・変更そのものなどで読んでいる（理由は下の表）。
// 見るのは `packages/api/src` の、テストでない `.ts`。拾う読み方: schema から `shares`・`orgMembers` を取り込む・出し直す
// （別名も、拡張子つきの道も）、schema を星で取り込んで `X.shares`・`X.orgMembers` を使う、drizzle の `db.query.shares` など、
// SQL の文字で `"shares"`・`"org_members"`（引用なしの FROM・JOIN も）を書く。
// わざと隠す形（表の名前を文字の組み立てで作る、など）は見ない（運営の見張り TK-4 と同じ線）。
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')

/** 2つの表を直に読んでよいファイル（`src/` からの道）と、その理由。 */
const REVIEWED: Record<string, string> = {
  'authz/resolve.ts': '権限の判定そのもの（事実を1回の問い合わせで読む）',
  'db/schema.ts': '表の定義',
  'db/seed.ts': 'テストの下準備',
  'db/members.ts': '人を外す・戻す・役割を変える（同じ取引で共有を取り消す）',
  'db/ensure-user.ts': 'ログインの時に所属を作る・owner を決める',
  'db/repo.ts': '本人の所属（だれか）を読む',
  'db/my-orgs.ts': '本人の組織の一覧',
  'db/comments.ts': 'コメントの知らせの宛先と表示（読む人は判定の後）',
  'db/questions.ts': '質問のカードの宛先（編集できる人）',
  'db/mentions.ts': 'メンションできる相手と知らせの宛先',
  'db/notifications.ts': '知らせの宛先（読むたびに判定する）',
  'room/repair.ts': '直しの知らせを管理者へ（宛先探し）',
  'doc/convert/report.ts': '変換の知らせを管理者へ（宛先探し）',
  'mail/deliver.ts': 'メールの宛先探しと、送る直前の見直し',
  'lib/artifact-list.ts':
    '一覧の行の印（共有の種類・フォルダを見せるか）と、自分がゲストの組織で一覧を絞る SQL。一覧に入るかは判定の SQL（重ねて狭めるだけ）',
  'lib/limits/index.ts': 'プランの上限の数え',
  'cron/link-keys-reseal.ts': '公開リンクの写しの封の掛け直し（裏の仕事）',
  'routes/shares.ts': '共有の一覧と変更（判定 share.* の後）',
  'routes/invitations.ts': '招待を作る・受ける（招いた人の権限の見直しを含む）',
  'routes/org.ts': '組織のメンバーの管理（管理者の判定の後）',
  'routes/orgs.ts': 'チームの組織を作る・抜ける',
  'routes/artifacts.ts': '持ち主を移す先の確かめ（判定の後）',
  'routes/approvals.ts': '承認の実行の時の共有の見直し',
  'routes/public.ts': '公開リンクを印のハッシュで引く（ログインの無い道）',
  'routes/versions.ts': '版の一覧の、鍵の名前をメンバーにだけ出す印',
  'routes/auth.ts': '本人の組織の情報（/api/me）と、今の組織を替えるときの「今もメンバー以上か」の条件（狭めるだけ）',
  'mcp/tools/set-sharing.ts': '共有の道具（判定 share.* の後）',
  'lib/account-deletion.ts':
    '退会（TK-5）: 自分が owner の組織の数え（本人の下見）、退会の完全削除で所属を外し・その人への指名の共有を消す（定期実行。権限を決めない）',
}

const SCHEMA_PATH = String.raw`['"](?:\.{1,2}\/)+(?:db\/)?schema(?:\.ts|\.js)?['"]`
const NAMED = new RegExp(String.raw`(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*` + SCHEMA_PATH, 'g')
const STAR = new RegExp(String.raw`import\s*\*\s*as\s+(\w+)\s+from\s*` + SCHEMA_PATH, 'g')
const QUERY = /\.query\.(?:shares|orgMembers)\b/
const RAW_SQL = /["'`](?:shares|org_members)["'`]|\b(?:FROM|JOIN)\s+(?:shares|org_members)\b/i

/** そのソースが2つの表を直に読むか（取り込み・出し直し・星の取り込み・drizzle の query・SQL の文字）。 */
function readsShareTables(text: string): boolean {
  for (const m of text.matchAll(NAMED)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
      if (name === 'shares' || name === 'orgMembers') return true
    }
  }
  for (const m of text.matchAll(STAR)) {
    if (new RegExp(String.raw`\b${m[1]}\.(?:shares|orgMembers)\b`).test(text)) return true
  }
  return QUERY.test(text) || RAW_SQL.test(text)
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path)
  }
  return out
}

describe('A1: only reviewed files read the share and membership tables directly (TX-1b N1)', () => {
  test('the files that read shares or org_members are exactly the reviewed list (a new direct read fails; a stale entry fails)', () => {
    const readers = sourceFiles(ROOT)
      .filter((path) => readsShareTables(readFileSync(path, 'utf8')))
      .map((path) =>
        path
          .slice(ROOT.length + 1)
          .split('\\')
          .join('/'),
      )
      .filter((path) => !path.startsWith('test/'))
      .sort()
    expect(readers).toEqual(Object.keys(REVIEWED).sort())
  })

  test('the watch is not idle: planted reads in each form are caught, and harmless text is not', () => {
    const planted = [
      "import { shares } from '../db/schema'",
      "import { artifacts, shares as s } from '../../db/schema'",
      "import { type OrgMember, orgMembers } from './schema'",
      'const q = sql`SELECT 1 FROM "shares" s WHERE s."artifact_id" = ?1`',
      "db.prepare('SELECT role FROM org_members WHERE user_id = ?1')",
      'const q = `select * from shares join artifacts`',
      "import * as schemaAll from '../db/schema'\nconst t = schemaAll.shares",
      "export { shares as _p5 } from '../db/schema'",
      "import { shares } from '../db/schema.ts'",
      'const rows = await db.query.shares.findMany()',
      'const m = await db.query.orgMembers.findFirst()',
    ]
    for (const text of planted) expect({ text, caught: readsShareTables(text) }).toEqual({ text, caught: true })
    const harmless = [
      "import { artifacts, versions } from '../db/schema'",
      "import { shares } from './routes/shares'",
      "import * as schemaAll from '../db/schema'\nconst t = schemaAll.artifacts",
      'const hint = \'action "list" returns the current shares\'',
    ]
    for (const text of harmless) expect({ text, caught: readsShareTables(text) }).toEqual({ text, caught: false })
  })
})
