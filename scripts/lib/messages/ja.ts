// セットアップと更新の CLI の文（日本語）。キーと {印} は en.ts とそろえる（scripts/messages.test.ts が見る）。
// 手引きへの案内は日本語の手引き（docs/*.md）を指す。

export const ja = {
  // 共通
  'common.listSep': '、',
  'common.unknown': '不明',
  'common.none': '（無い）',
  'common.aborted': '止めた（何もしていない）。',
  'common.stopped': '止めた: {message}',
  'common.langInvalid': '--lang は ja か en',

  // setup: 入れる値
  'setup.input.name': '--name: 英小文字・数字・- の 3〜40 字（頭は英字、尻は - 以外）。Worker と置き場の名前の頭になる',
  'setup.input.nameShort': '--name: 英小文字・数字・- の 3〜40 字（頭は英字、尻は - 以外）',
  'setup.input.publicOrigin': '--public-origin: https://ホスト だけ（道・末尾の / は書かない）',
  'setup.input.publicOriginWorkersDev':
    '--public-origin: workers.dev のときは https://{worker}.<サブドメイン>.workers.dev（頭が Worker の名前）',
  'setup.input.team': '--access-team-domain: <チーム>.cloudflareaccess.com の形',
  'setup.input.email': '--owner-email: メールの形でない',
  'setup.input.aud': '--access-aud: Access のアプリの AUD（64 字の 16 進）',
  'setup.input.contentOrigin':
    '--content-origin: https://ホスト だけで、本体と違うオリジン（置かないなら --no-content）',
  'setup.input.contentOriginWorkersDev':
    '--content-origin: workers.dev のときは https://{worker}.<サブドメイン>.workers.dev（頭が Worker の名前）',
  'setup.input.ratelimit': '--ratelimit-base: 正の整数',

  // setup: 設定のファイル
  'setup.pendingId': '(作った後に入る)',
  'setup.template.d1': 'ひな形の D1 が1つでない',
  'setup.template.r2': 'ひな形の R2 が1つでない',
  'setup.template.kv': 'ひな形に知らない KV（{binding}）がある。scripts/setup.ts に足す',
  'setup.template.noContent': '中身の Worker を置かない',
  'setup.worker.api': '本体',
  'setup.worker.content': '中身',
  'setup.worker.calc': '計算',
  'setup.rendered.leftover': '{what}の設定に置き換え前の値: {path}',
  'setup.rendered.content': '中身の設定: {problem}',
  'setup.rendered.contentLogs': '中身の設定: observability と logpush は切ったまま',
  'setup.rendered.contentOrigin': '本体の CONTENT_ORIGIN と、中身の CONTENT_ORIGIN が違う',
  'setup.file.header':
    '// bun run setup が {example} から作った配置の設定。git に入れない（アカウントの置き場の ID を含む）。\n// 項目の説明はひな形と wrangler.jsonc。手で足した値・変えた値は、次の bun run setup・upgrade でも引き継ぐ\n// （名前・オリジン・置き場・頻度の制限など setup が入れる値は、入れた値で書き直す。scripts/setup.ts の MANAGED）。',
  'setup.current.jsonc': 'JSONC として読めない',
  'setup.current.notObject': '上の段がオブジェクトでない',
  'setup.current.varsNotObject': 'vars がオブジェクトでない',
  'setup.versionMismatch':
    '置いた版（{deployed}）と、このコードの版（{code}）が違う。版を替えるときは `bun run upgrade`（戻すときは `bun run upgrade --rollback`）',
  'setup.redacted': '[伏せた]',
  'setup.listUnreadable': '{what} の一覧を読めなかった',
  'setup.missingFile': '{path} が無い',

  // setup: 引き継ぎ
  'setup.carry.unreadable':
    '{file} を{problem}ので、手で足した設定を引き継げない。直すか、控えてから消して流す（消すと、手で足した設定は無くなる）',
  'setup.carry.foreign':
    '{file} は別の配置（Worker {worker}）の設定。その設定を引き継がないよう止めた。別の所へ控えてから消して流す',
  'setup.carry.conflict':
    '{file} の {paths} は、手で変えた値と、ひな形の値の{why}ので、引き継げない。ひな形（wrangler.example.jsonc）の値にそろえて流し、その後にもう一度手で変えて流す（次からは引き継ぐ）',
  'setup.carry.whyBoth': '両方が変わっている',
  'setup.carry.whyUnknown': 'どちらか見分けられない（前に作った控えが無い）',
  'setup.carry.carried': '引き継ぐ（手で足した・変えた）: {file} の {paths}',
  'setup.carry.unsure':
    '前に作った控えが無く、ひな形の変更か手の変更か見分けられないので、今のファイルの値を残す（新しい版の値にするなら手で直す）: {file} の {paths}',
  'setup.carry.overwritten': '入れた値で書き直す（setup が決める所。変えるときは setup の引数で）: {file} の {paths}',
  'setup.carry.limit':
    '{file} の {key} は文字か 0 以上の整数でない。そのまま置くが、本体は読めない値として閉じる側（0・不可）に倒す（設定を直す）',
  'setup.carry.freeze': '書き込み止め（WRITE_FREEZE）は入ったまま置く。外すときは、設定ファイルで "0" にして流す',
  'setup.carry.projectsKeptOff':
    '前の版で置いた配置なので、{file} にプロジェクトの切り替え（PROJECTS_MODE）を足さない（off のまま）。使うときは vars に "PROJECTS_MODE": "on" を足して流す（docs/upgrade.md の「プロジェクトの切り替え」）',
  'setup.carry.projectsReusedD1':
    'D1 は前からあるのに、前に作った控え（.setup/）も {file} も無い（.setup/ を失くしたか、別の機械で流している）。動いている配置を黙って変えないよう、プロジェクトの切り替え（PROJECTS_MODE）を足さない（off のまま）。使うときは vars に "PROJECTS_MODE": "on" を足して流す（docs/upgrade.md の「プロジェクトの切り替え」）',

  // setup: 計画
  'setup.warn.sameSiteWorkersDev':
    '中身の Worker と本体が、同じ {site} の下（同じ登録ドメイン）。別にするには、本体を自分のドメインに置くか、中身を別のアカウントの workers.dev に置く（packages/content/README.md）',
  'setup.warn.sameSite':
    '中身の Worker が、本体と同じ登録ドメインらしい。別の登録ドメインに置く（本体が自分のドメインなら、中身は workers.dev のホスト名でよい。packages/content/README.md）',
  'setup.warn.noAud':
    'ACCESS_AUD がまだ無い。置いた後、Access のアプリを作り、--access-aud を付けてもう一度流す（それまでログインは 503）',
  'setup.warn.customDomain': '{host} は独自のドメイン。そのゾーンが同じアカウントに要る（置くときに DNS の行ができる）',
  'setup.res.d1Note': '移行 packages/api/drizzle を流す',
  'setup.res.doNote': 'SQLite つき。本体を置くときに Cloudflare が作る',
  'setup.res.cron': '定期実行',
  'setup.res.cfCreates': '本体を置くときに Cloudflare が作る',
  'setup.res.ratelimit': '頻度の制限',
  'setup.res.ratelimitNote': 'namespace_id。本体を置くときに Cloudflare が作る',
  'setup.res.range': '{from}〜{to}',
  'setup.workers.noUrl': '(外からの道なし)',
  'setup.workers.calcNote': '計算。本体の束ね CALC だけが呼ぶ',
  'setup.workers.contentNote': '中身（ページの枠）。Access の後ろに置かない',
  'setup.workers.apiNote': '本体（画面・API・MCP・部屋）。Access で守る',
  'setup.plan.name': '配置の名前: {name}',
  'setup.plan.resources': '作る置き場（同じ名前があれば、それを使う）:',
  'setup.plan.binding': '（束ね {binding}）',
  'setup.plan.workers': '置く Worker（この順）:',
  'setup.plan.workerConfig': '（設定 {config}）',
  'setup.plan.secrets': '入れる秘密（値は 32 バイトの乱数。画面・ログ・ファイルに出さない。今ある名前は作り直さない）:',
  'setup.plan.files': '書くファイル（git に入れない）:',
  'setup.plan.carry': '今の設定ファイルから（値は出さない）:',
  'setup.plan.projects': 'プロジェクト（PROJECTS_MODE）: {mode}',
  'setup.plan.projectsOn': 'on（新しく置く配置の既定。止めるときは docs/self-host.md の 7e）',
  'setup.plan.projectsOff':
    'off（使うときは、設定ファイルの vars に "PROJECTS_MODE": "on" を足して流す。docs/self-host.md の 7e）',
  'setup.plan.warnings': '気をつけること:',
  'setup.plan.problems': '直すこと（このままでは置けない）:',

  // setup: Access の手順
  'setup.access.title': 'Cloudflare Access の設定（手で。Zero Trust → Access → Applications。docs/self-host.md の 3）:',
  'setup.access.protect':
    '1. 「守る」アプリ（Self-hosted）: 宛先 {host}（道なし＝全体）。ポリシーは入れてよい人のメールだけ（{email} を含める）。',
  'setup.access.protectCookie': 'Cookie の設定で HTTP Only をオン。メールを確かめない IdP を付けない。',
  'setup.access.bypass': '2. 「通す」アプリ（Bypass・Everyone）: 宛先 {host} の次の道だけ:',
  'setup.access.bypassNot': '/oauth/authorize と /api は入れない。',
  'setup.access.content': '3. 中身の Worker（{host}）は、Access の後ろに置かない。',
  'setup.access.audThen': 'そのあと、1 のアプリの AUD（Application Audience (AUD) Tag）を入れて、もう一度流す:',
  'setup.access.check': '確かめ（ログインなしで）:',
  'setup.access.toAccess': '302（Access へ）',
  'setup.access.firstOwner': '最初に {email} の人が {origin} を開いて入る（その人が owner になる）。',

  // setup: 本当に置く
  'setup.failed': '{what} に失敗した（wrangler {cmd}）',
  'setup.what.d1List': 'D1 の一覧',
  'setup.what.d1Create': 'D1 {name} を作る',
  'setup.what.kvList': 'KV の一覧',
  'setup.what.kvCreate': 'KV {name} を作る',
  'setup.what.r2List': 'R2 の一覧',
  'setup.what.r2Create': 'R2 {name} を作る',
  'setup.what.migrations': 'D1 の移行',
  'setup.what.deployContent': '中身の Worker（{name}）を置く',
  'setup.what.deployApi': '本体（{name}）を置く',
  'setup.what.secretList': '秘密の一覧',
  'setup.what.secrets': '秘密',
  'setup.log.create': '作る: {what}',
  'setup.log.exists': 'ある: {what}',
  'setup.idUnreadable': '{what} の ID を読めなかった',
  'setup.fixInputs': '入れた値を直す:',
  'setup.fixRendered': '作った設定を直す:',
  'setup.step.login': '1. ログインを確かめる',
  'setup.notLoggedIn': 'wrangler にログインしていない。`bunx wrangler login` の後に、もう一度流す',
  'setup.step.resources': '2. 置き場',
  'setup.step.config': '3. 設定のファイル',
  'setup.log.wrote': '書いた: {file}',
  'setup.log.same': '同じ: {file}',
  'setup.step.migrationsSkip': '4. D1 の移行（流さない。コードだけを前の版に戻す）',
  'setup.step.migrations': '4. D1 の移行',
  'setup.step.deploy': '5. 置く',
  'setup.log.done': '済み: {name}',
  'setup.calcFailed': '計算の Worker（{name}）を置けなかった',
  'setup.contentBuildFailed': '中身の Worker の束を作れなかった',
  'setup.webBuildFailed': '画面を組めなかった',
  'setup.step.secrets': '6. 秘密',
  'setup.log.secretExists': 'ある（作り直さない）: {name}',
  'setup.secretShape': '作った秘密の形が違う',
  'setup.secretFailed': '秘密 {name} を入れられなかった',
  'setup.log.secretPut': '入れた: {name}',
  'setup.step.next': '7. 次に手ですること',

  // setup: 命令の口
  'setup.ask.name': '配置の名前（英小文字・数字・-。例 pages）',
  'setup.ask.publicOrigin': '本体の URL（例 https://pages.example.com）',
  'setup.ask.team': 'Access のチームのドメイン（<チーム>.cloudflareaccess.com）',
  'setup.ask.owner': '最初の owner のメール',
  'setup.ask.content': '中身の Worker の URL（例 https://<名前>-content.<サブドメイン>.workers.dev。置かないなら空）',
  'setup.missing.content': '--content-origin か --no-content',
  'setup.missing': '足りない値: {list}',
  'setup.nameMismatch': '状態のファイルと名前が違う',
  'setup.dryRunDone': '--dry-run: Cloudflare には何も作っていない。ファイルも書いていない。',
  'setup.confirm': 'この形で置く？ (yes/no)',
  'setup.retry': '直してから、もう一度 `bun run setup` を流す（済んだ所は飛ばす）。',

  // upgrade: 計画
  'upgrade.codeVersionUnreadable': 'このコードの版（package.json の version）を読めない',
  'upgrade.noVersion': '置いた版が状態のファイルに無い（TO-5 より前の setup）。間の版の記録は、全部を出す',
  'upgrade.older':
    'このコード（{to}）は、置いた版（{from}）より古い。戻すときは --rollback を付ける（移行は流さない。docs/self-host.md の 2b）',
  'upgrade.olderLegacy':
    '置いた版 {from} は、2026-12-20 より前の番号（旧番号）かもしれない。旧 1.0.0〜3.0.0 は 0.1.0〜0.3.0 に付け直した（docs/upgrade.md の「番号の付け直し」）',
  'upgrade.legacyVersion': '{legacy}（旧番号。新番号の {version}）',
  'upgrade.rollbackNotOlder': '--rollback は、置いた版（{from}）より古いコードでだけ使う（このコードは {to}）',
  'upgrade.noChangelog': 'CHANGELOG.md が無い',
  'upgrade.breaking':
    '壊す変更がある（{what}）。CHANGELOG.md の「### {heading}」を読み、手ですることを済ませてから --allow-major を付ける',
  'upgrade.breakingChangelog': '版の記録',
  'upgrade.rollbackBreaking':
    '戻す間に壊す変更がある（{versions}）。前の版のコードで動かない恐れ。D1 ごと戻すなら、控えた印で time-travel restore',
  'upgrade.migrationRule': '移行の決まり: {problem}',
  'upgrade.noMigrations':
    '当てた移行が状態のファイルに無い。当てる移行は、本当の回で D1 に聞く（当たった分は wrangler が飛ばす）',
  'upgrade.kind.same': '同じ版。流し直す',
  'upgrade.kind.older': '古い版へ戻す（コードだけ）',
  'upgrade.kind.major': 'major（壊す変更）',
  'upgrade.kind.minor': 'minor（足し）',
  'upgrade.kind.minorBreaking': 'minor（0.x の壊す変更あり）',
  'upgrade.kind.patch': 'patch（直し）',
  'upgrade.kind.unknown': '置いた版が分からない',
  'upgrade.plan.versions': '置いた版: {from} → このコードの版: {to}（{kind}）',
  'upgrade.plan.breaking': '{heading}（先に読む）:',
  'upgrade.plan.lost': '戻すと無くなる版（CHANGELOG.md）:',
  'upgrade.plan.between': '間の版（CHANGELOG.md）:',
  'upgrade.plan.change': '{version}（{date}）',
  'upgrade.plan.unreleased': '未公開',
  'upgrade.plan.pendingRollback': '当てる移行: 無い（戻すときは流さない。D1 はそのまま）',
  'upgrade.plan.pending': '当てる移行（状態のファイルの記録との差）:',
  'upgrade.plan.order': 'する順:',
  'upgrade.plan.step1':
    '1. ログインを確かめる → 置き場（新しい版で足したものだけ作る）→ 設定のファイルを作り直す（手で足した・変えた値は引き継ぐ）',
  'upgrade.plan.step2': '2. D1 {d1} の今の時点の印（Time Travel）を取って、{file} に控える',
  'upgrade.plan.step3Rollback': '3. 移行は流さない',
  'upgrade.plan.step3': '3. 当たっていない移行を流す（前へだけ）',
  'upgrade.plan.step4': '4. 置く: {order}',
  'upgrade.plan.step5': '5. 新しい版で足した秘密だけ入れる（今ある秘密は作り直さない）',
  'upgrade.plan.problems': '直すこと（このままでは上げない）:',

  // upgrade: 本当の回
  'upgrade.refuse': '上げない:',
  'upgrade.log.timeTravel': 'D1 の戻せる時点（Time Travel）: {d1}',
  'upgrade.bookmarkFailed': 'D1 {d1} の今の時点の印を取れなかった（戻せる時点を控えずに移行は流さない）',
  'upgrade.log.bookmark': '印: {bookmark}（{at}）',
  'upgrade.log.savedAt': '控えた所: {file} の upgrades',
  'upgrade.log.restore': 'D1 ごと戻すとき: {cmd}',
  'upgrade.log.restoreNote': '（その後の書き込みは全部消える。Workers Paid で 30 日、無料で 7 日まで）',
  'upgrade.ask.bookmark': 'この印を控えた？ (yes/no)',
  'upgrade.abortedBeforeMigrations': '止めた（移行の前。置いたものは前のまま）',
  'upgrade.appliedUnreadable': 'D1 に当たった移行を読めなかった',
  'upgrade.ahead': 'D1 に、このコードに無い移行が当たっている: {list}（D1 のほうが新しい。戻すときは --rollback）',
  'upgrade.log.ahead': 'D1 にあって、このコードに無い移行（戻す間もそのまま）: {list}',
  'upgrade.unappliedUnreadable': '当たっていない移行を読めなかった',
  'upgrade.log.pending': '当てる移行: {list}',
  'upgrade.none': '無い',
  'upgrade.log.finished': '上げた: {from} → {to}',
  'upgrade.log.finishedRollback': '戻した: {from} → {to}',

  // upgrade: 命令の口
  'upgrade.needName': '--name が要る（.setup/ に状態のファイルが1つだけなら、省ける）',
  'upgrade.noState': '{file} が無い。最初は `bun run setup`',
  'upgrade.caution': '移行の要確認（断らない）: {caution}',
  'upgrade.fixConfig': '設定を直す（このままでは置けない）:',
  'upgrade.dryRunDone': '--dry-run: Cloudflare には何も作っていない・変えていない。ファイルも書いていない。',
  'upgrade.confirm': '上げる？ (yes/no)',
  'upgrade.confirmRollback': '戻す？ (yes/no)',
  'upgrade.retry': '直してから、もう一度 `bun run upgrade` を流す（済んだ所は飛ばす）。',

  // 移行の要確認（scripts/lib/release.ts の cautionStatements）
  'release.caution.uniqueIndex': '前からある表 {table} に一意の索引（前の版のコードの INSERT・UPDATE が断られうる）',
  'release.caution.trigger': '前からある表 {table} に断る引き金（前の版のコードの書き込みが断られうる）',
  'release.caution.updateWithoutWhere': 'WHERE の無い UPDATE（全部の行の値を変える）',

  // 版と移行の決まり（scripts/lib/release.ts）と check-release
  'release.changelog.heading': '見出しの形が違う: "{line}"（"## 1.2.3 — 2026-12-01" か "## 1.2.3 — {unreleased}"）',
  'release.changelog.packageVersion': 'package.json の version が版の形でない: "{version}"',
  'release.changelog.noEntries': '版の節が1つも無い',
  'release.changelog.topMismatch': 'いちばん上の節（{top}）が package.json の version（{version}）と違う',
  'release.changelog.badVersion': '{version}: 版の形でない',
  'release.changelog.duplicate': '{version}: 節が2つある',
  'release.changelog.unreleasedNotTop': '{version}: {unreleased}は、いちばん上の節だけ',
  'release.changelog.breakingNotFirst': '{version}: 「### {heading}」は節の頭に書く',
  'release.changelog.breakingEmpty': '{version}: 「### {heading}」に項目が無い',
  'release.changelog.notNewer': '{version}: 下の節（{older}）より新しくない',
  'release.changelog.majorWithoutBreaking': '{version}: major を上げたのに「### {heading}」が無い',
  'release.changelog.breakingWithoutMajor': '{version}: 壊す変更があるのに major を上げていない（{older} から）',
  'release.changelog.breakingWithoutMinor':
    '{version}: 壊す変更があるのに、0.x の minor を上げていない（{older} から。1.0.0 までは、壊す変更は 0.■.0）',
  'release.unsafe.dropTable': 'DROP TABLE（表を消す・作り直す）',
  'release.unsafe.rename': 'RENAME（表・列の名前を変える。作り直しの印）',
  'release.unsafe.alterDrop': 'ALTER TABLE … DROP（前の版のコードが読む列を消す）',
  'release.unsafe.dropIndex': 'DROP INDEX・TRIGGER・VIEW（前の版が頼る一意・守りを消す）',
  'release.unsafe.pragma': 'PRAGMA（外部キー・表の形を切る）',
  'release.unsafe.deleteFrom': 'DELETE FROM（行を消す）',
  'release.unsafe.replace': 'REPLACE（行を消して入れ直す。CASCADE が走る）',
  'release.unsafe.notNullWithoutDefault':
    '既定（DEFAULT）の無い NOT NULL の列を足す（前の版のコードの INSERT が断られる）',
  'release.unsafe.newTable': '__new_ の表（drizzle-kit の作り直しの形）',
  'release.migration.badName': '{name}: 名前の形が違う（NNNN_英小文字.sql）',
  'release.migration.badNumber':
    '{name}: 番号が {number} でない（抜けか重なり。並んだ作業と番号がぶつかったら、後から入れる方が付け直す）',
  'release.migration.journalUnreadable': 'meta/_journal.json を読めない',
  'release.migration.journalMismatch':
    'meta/_journal.json の一覧がファイルと合わない（記録 {journal}、ファイル {files}）',
  'release.migration.journalIdx': 'meta/_journal.json: {tag} の idx が {idx} でない',
  'release.migration.unsafe': '{name}: {rule}。packages/api/drizzle/README.md の決まり',
  'release.migration.releasedUnreadable': 'released.json を読めない',
  'release.migration.releasedMissing': '{name}: 基準の版に入っている移行が無い（消してはいけない）',
  'release.migration.releasedChanged':
    '{name}: 基準の版に入っている移行を変えた（もう当てた所では流れない。新しい番号で足す）',
  'release.migration.releasedOrder': 'released.json の移行が、ファイルの頭からの並びでない',
  'release.migration.releasedLast': 'released.json: lastMigration（{last}）が、一覧の最後と違う',
  'release.migration.releasedCommit': 'released.json: commit が 40 字の16進でない',
  'release.migration.releasedVersion': 'released.json: version が版の形でない',
  'release.migration.caution': '{name}: {caution}',
  'checkRelease.recordUsage': '--record には --commit <40字の16進> と、出した版なら --version <x.y.z> が要る',
  'checkRelease.recorded': 'released.json を書いた（移行 {count}、基準 {commit}）',
  'checkRelease.failed': '版と移行の決まりに外れている（packages/api/drizzle/README.md、scripts/lib/release.ts）:',
  'checkRelease.caution':
    'check-release: 要確認（断らない。bun run check:upgrade で前の版のテストを回して確かめる）: {caution}',
  'checkRelease.ok': 'check-release: 移行 {count}・版 {version}、決まりどおり',

  // 計算の Worker を出す（packages/calc/scripts/deploy.ts）
  'calc.unknownKey': '計算の Worker の設定に「{key}」がある（束ね・保存場所・vars・経路は持たせない）',
  'calc.workersDev': '"workers_dev": false が無い（workers.dev の道ができる）',
  'calc.previewUrls': '"preview_urls": false が無い（版ごとの道ができる）',
  'calc.noName': '"name" が無い',
  'calc.cpu': '"limits.cpu_ms" が無いか、{max} を越える',
  'calc.noBinding':
    '本体の設定に束ね CALC が無い（シートの計算の結果を返さない形になる。置かないなら、この配置は要らない）',
  'calc.twoBindings': '本体の設定に束ね CALC が2つある',
  'calc.bindingMismatch': '本体の束ね CALC の先（{service}）が、計算の Worker の名前（{name}）と違う',
  'calc.usage':
    '使い方: bun packages/calc/scripts/deploy.ts --config <計算の Worker の設定> --main-config <本体の設定> [--dry-run] [--lang=ja|en]',
  'calc.refused': '出さずに止めた:',
  'calc.dryRunDone': '束ねて確かめた（出していない）。',
  'calc.deployed':
    '出した: {name}。次に本体を出す（docs/self-host.md の 2）。外からの道が無いことは、Cloudflare の画面の「Domains & Routes」が空であることで確かめる。',
} as const
