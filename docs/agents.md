# エージェントをつなぐ（MCP）

English: [`docs/en/agents.md`](en/agents.md)

AI エージェントは、MCP（Model Context Protocol）で BuddyPage につなぎます。入口は1つです:

```
https://<ホスト>/mcp
```

エージェントは、人と同じ文書・ボード・シート・スライド・ページを、作り・読み・直し、コメントに答えます。だれとして何ができるかは、
つないだ人の権限と、許した範囲で決まります（エージェントは、つないだ人より多くはできません）。

## つなぎ方は2つ

| つなぎ方 | 向いているもの | 作り方 | 止め方 |
|---|---|---|---|
| **OAuth**（勧め） | 人がつかう MCP クライアント（チャットのアプリ、エディターなど） | クライアントに `https://<ホスト>/mcp` を足す → ブラウザーで同意の画面が開く → 範囲を選んで許す | 「設定 → つないだエージェント」で取り消す |
| **API キー** | スクリプト、サーバーで動くエージェント | 「設定 → API キー」で作る（値は作った時に1度だけ出る）→ クライアントの設定で、`/mcp` への要求に `Authorization: Bearer <API キー>` を付ける | 「設定 → API キー」で取り消す |

- OAuth は、クライアントが `/.well-known/oauth-authorization-server` と `/.well-known/oauth-protected-resource` を読み、
  `/oauth/register` で自分を登録し、`/oauth/authorize`（人の同意。セルフホストでは Access のログインの後ろ）で許しを得ます。
  更新券（`offline_access`）で、つなぎっぱなしにできます。
- API キーの値は、チャット・ファイル・コマンドの履歴に残さないでください。クライアントが秘密の置き場を持つなら、そこに入れます。
- 取り消しはすぐ効きます。漏れを疑ったら、すぐ取り消してください（[`self-host.md`](self-host.md) の 6）。

### 範囲（スコープ）

| 範囲 | できること | OAuth | API キー |
|---|---|---|---|
| `artifacts:read` | 読む（一覧、本文、版の一覧、コメント） | ✓ | ✓ |
| `artifacts:write` | 作る・本文を直す・コメントする・版に戻す・画像を上げる | ✓ | ✓ |
| `comments:reply` | 送られたスレッドに答える・解決にするだけ（これだけでは読めない） | ✓ | ✓ |
| `sharing:write` | 共有を変える（広げるときは人の承認つき） | ✓ | ✓ |
| `artifacts:delete` | ごみ箱へ入れる | — | ✓ |
| `offline_access` | 更新券（つなぎっぱなし） | ✓ | — |

要る範囲だけを許してください。`artifacts:write` を許すと、エージェントがコメントの文に従って本文を変えることがあります。

## 道具

最初に `get_guide` を呼ぶと、この配置での書き方（各種類の形、上限、できないこと）が返ります。

| 種類 | 道具 |
|---|---|
| 共通 | `whoami`、`get_guide`、`list_artifacts`、`get_artifact`、`list_versions`、`restore_version`、`set_sharing`、`find_people`、`get_events`、`ask_user` |
| 文書 | `doc_create`、`doc_read`、`doc_edit`、`upload_image` |
| ボード | `board_create`、`board_read`、`board_edit` |
| シート | `sheet_create`、`sheet_read`、`sheet_edit` |
| スライド | `slides_create`、`slides_read`、`slides_edit` |
| ページ | `page_create`、`page_read`、`page_edit` |
| コメント | `list_comments`、`reply_comment` |

- 人が「エージェントに送る」としたコメントのスレッドは、`list_comments` で読み、`reply_comment` で答えます。
- `ask_user` は、文書の中に、人に答えてもらうカードを置きます。`get_events` で、変化を待って読めます。
- `whoami` は、つないだ人が入っている組織（`orgs`）と、作る先の既定（`defaultOrgId`）を返します。`list_artifacts` と `get_artifact` の答えには、組織（`org`）が付きます。セルフホストでは組織は1つなので、組織を指定する必要はありません（`orgId` は、組織が複数ある配置のための引数です）。
- エージェントの書き込みは、画面に「書いています」と出て、版の履歴に「だれ（どの鍵・どの許可）」が残ります。

## 承認が要る書き込み

**公開リンクで共有中**の文書などに、エージェントが本文を書く・版に戻すときは、持ち主の承認が要ります。エージェントには「承認待ち」が
返り、持ち主の画面に、変わる所の前と後が出ます。承認が 20 件たまった文書では、新しい頼みは断られます。
公開中のシート・ページ・スライドは、エージェントから版に戻せません。ボードは、公開中でなくても、エージェントからは版に戻せません
（どれも、人は画面から戻せます）。

## セルフホストでの注意

- `/mcp` と `/.well-known`・`/oauth/token`・`/oauth/register`・`/oauth/revoke` は、Access の「通す」アプリに入れます。
  `/oauth/authorize` と `/api` は入れません（[`self-host.md`](self-host.md) の 3）。
- エージェントの入口は MCP だけです。API キーだけを付けた HTTP の API（`/api/*`）の要求は、Access のログインへ送り返されます。
  どうしても HTTP の API が要るときは、Access のサービストークンを一緒に付けます（[`self-host.md`](self-host.md) の 3a）。
- 組織の管理者が「設定 → 組織の決まり」でエージェントを切ると、その組織の文書などに、鍵でも MCP でも届かなくなります（鍵は消えません）。
- Python の既定のクライアント名からの要求は、workers.dev の入口で断られることがあります。User-Agent を付けてください。

上限（1回に書ける量、画像の大きさなど）は [`limits.md`](limits.md) の「エージェント（MCP）」にあります。
