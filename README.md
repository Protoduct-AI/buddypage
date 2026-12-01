# BuddyPage

Documents, whiteboards, spreadsheets, slides and pages that people and AI agents edit together, in real time.
It runs on your own Cloudflare account (Workers, D1, R2, KV, Durable Objects), and agents connect over MCP.

日本語: [`docs/README.ja.md`](docs/README.ja.md)

- **Five kinds**: documents (tabs, images, comments, Markdown/Word import and export), boards, sheets (formulas), slides, and pages
  (HTML, React, SVG, Mermaid, run in a sandboxed frame on a separate origin).
- **Agents as teammates**: agents connect with OAuth or an API key to `https://<host>/mcp`, then create, read and edit the same
  files and answer comments. Writes to publicly shared files wait for the owner's approval.
- **Sharing**: people in your organisation, guests, and public links (`/s#<token>`; the token stays out of the URL the server sees).
- **Self-hosted**: sign-in is Cloudflare Access. Nothing is sent to us (no telemetry, no update check).


## How it fits together

```mermaid
flowchart LR
  P[People in a browser] -- Cloudflare Access --> M
  A[AI agents] -- MCP: OAuth or API key --> M
  M["Main Worker<br>app, API, /mcp, rooms"] --> D1[(D1<br>records)]
  M --> R2[(R2<br>versions, images)]
  M --> KV[(KV<br>sessions)]
  M --> DO[Durable Objects<br>one room per file]
  M -- service binding --> C[Calc Worker<br>sheet formulas, optional]
  P -. sandboxed frame .-> X[Content Worker<br>pages and diagrams, optional, other origin]
```

## Get started

You need a Cloudflare account on the Workers Paid plan, Cloudflare Zero Trust (the free plan is fine),
[Bun](https://bun.sh) 1.4.5 and Node 20 or later.

```sh
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run     # shows what it would create; touches nothing
bun run setup               # creates D1, R2, KV, deploys the three Workers, sets random secrets
# create the two Cloudflare Access applications as printed, then:
bun run setup --name <name> --access-aud <AUD>
```

Then the owner (the e-mail you gave as `--owner-email`) opens the URL and signs in first.
The full guide is [`docs/en/self-host.md`](docs/en/self-host.md).

## Documentation

| Topic | English | 日本語 |
|---|---|---|
| Self-hosting | [`docs/en/self-host.md`](docs/en/self-host.md) | [`docs/self-host.md`](docs/self-host.md) |
| Upgrading and rolling back | [`docs/en/upgrade.md`](docs/en/upgrade.md) | [`docs/upgrade.md`](docs/upgrade.md) |
| Backup and restore | [`docs/en/backup.md`](docs/en/backup.md) | [`docs/backup.md`](docs/backup.md) |
| Connecting agents (MCP) | [`docs/en/agents.md`](docs/en/agents.md) | [`docs/agents.md`](docs/agents.md) |
| Limits and known behaviour | [`docs/en/limits.md`](docs/en/limits.md) | [`docs/limits.md`](docs/limits.md) |
| Threat model (protections, tests, residual risks) | [`docs/en/threat-model.md`](docs/en/threat-model.md) | [`docs/threat-model.md`](docs/threat-model.md) |
| Reporting a vulnerability | [`docs/SECURITY.md`](docs/SECURITY.md) | 同じファイル |
| Developing | [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) | 同じファイル |
| Changes per version | [`CHANGELOG.md`](CHANGELOG.md) | 同じファイル |

## License

The code is under the MIT License ([`LICENSE`](LICENSE)). Code, packages and fonts from others that ship in the bundles keep their own
licenses ([`NOTICE`](NOTICE)).

The product name and logo are not covered by the MIT License. If you fork and distribute it or run it as a service, use a different
name and logo (the name is set in one place, `packages/shared/src/product.ts`).
