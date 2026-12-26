# Security policy / 弱い所の知らせ方


## English

**Please do not open a public issue for a vulnerability.** Report it privately through GitHub's
"Report a vulnerability" button on the repository's **Security** tab (private vulnerability reporting):
<https://github.com/Protoduct-AI/buddypage/security/advisories/new>. We do not take reports by e-mail.
Please write in English or Japanese.

Please include:

- what an attacker can do, and what they need first (an account, a role, a public link, an API key…);
- the steps to reproduce it, on your own deployment;
- the version (`package.json`) and, if it matters, your Cloudflare settings (without secrets or account IDs).

We will confirm that we received it, and tell you what we will do and when. Please give us time to release a fix before you
publish details. Do not test against deployments that are not yours, and do not access other people's data.

What we protect, from whom, with which tests, and the known residual risks: [`docs/en/threat-model.md`](en/threat-model.md).
Please check it before reporting; a path to more harm than a listed risk describes is still worth reporting.

Supported versions: the latest release only. Upgrade with `bun run upgrade` ([`docs/en/upgrade.md`](en/upgrade.md)).

For operators: if you suspect a leak, revoke keys and agent grants first, then rotate secrets
([`docs/en/self-host.md`](en/self-host.md), section 6). Backups contain personal data; keep them encrypted
([`docs/en/backup.md`](en/backup.md)).

## 日本語

**弱い所は、公開の issue に書かないでください。** リポジトリの **Security** のタブの「Report a vulnerability」
（GitHub の非公開の報告）から知らせてください: <https://github.com/Protoduct-AI/buddypage/security/advisories/new>。メールでは受けていません。
英語か日本語で書いてください。

書いてほしいこと:

- 攻める人に何ができるか、そのために先に何が要るか（アカウント、役割、公開リンク、API キーなど）。
- 自分の配置での、起こし方。
- 版（`package.json`）と、関わるなら Cloudflare の設定（秘密とアカウントの ID は書かない）。

受け取ったことと、何をいつするかを返します。直した版を出すまで、詳しいことの公開は待ってください。自分のもの以外の配置で
試さないでください。ほかの人のデータに触らないでください。

何を、だれから、どのテストで守っているかと、分かっている残るリスクは [`threat-model.md`](threat-model.md) にあります。知らせる前に見てください。
書いてあるリスクでも、書いてあるより大きな害につながる道は、知らせてください。

直すのは、いちばん新しい版だけです。`bun run upgrade` で上げてください（[`upgrade.md`](upgrade.md)）。

置いている人へ: 漏れを疑ったら、先に鍵とエージェントの許可を取り消し、それから秘密を替えてください（[`self-host.md`](self-host.md) の 6）。
バックアップには人のデータが入ります。暗号をかけて置いてください（[`backup.md`](backup.md)）。
