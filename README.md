<!-- i18n:languages -->
**English** · [日本語](docs/README.ja.md)

# BuddyPage

**For anyone who has lost track of what their AI made.**<br>
**For anyone going back and forth between Claude and Codex.**

BuddyPage keeps your docs, boards, sheets, slides and pages in one place, where you or your AI can pick them up again. It runs on your own Cloudflare account.

BuddyPage is 0.x until 1.0.0, so things may still change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-en-dark.webp">
  <img alt="A BuddyPage document with headings, a comparison table and a checklist. The Comments, Editing and Share buttons are at the top." src="docs/images/hero-en-light.webp">
</picture>

## Who it is for

- **Using Claude and Codex side by side?** What one writes, the other can open and edit. Same URL, same content.
- **Using several AI platforms?** Have them all create here, and your work is in one place, organized in projects,
  shareable with people.
- **Using another tool that speaks MCP?** Once BuddyPage is deployed, add one URL and allow it in your browser. Your agents can
  create docs, boards, sheets, slides and pages.
- **Deployed so many one-off pages and decks that you lost track?** Make the next ones here: one list, with projects, sharing and
  version history, still on your own Cloudflare account. (Sites you already deployed are not imported; ask an agent to make them again here.)


## What it does

- **Five kinds of files**: documents (tabs, images, comments, Markdown and Word), whiteboards, sheets with formulas, slides, and
  pages (HTML, React, SVG, Mermaid, run in a sandboxed frame on a separate origin).
- **Agents as teammates**: agents create, read and edit the same files as people and answer comments, over MCP. You connect one by
  adding a URL and allowing it in your browser. Writes to publicly shared files wait for the owner's approval.
- **Projects**: group files, and share a whole project with the people you choose.
- **Sharing**: people in your organization, guests, and public links.
- **Version history**: what an agent wrote is marked, and you can go back.
- **Yours**: sign-in is Cloudflare Access. Nothing is sent to us (no telemetry, no update check).
- **Languages**: English and Japanese, plus eight beta languages (machine translation): Simplified and Traditional Chinese, Korean,
  Spanish, Brazilian Portuguese, French, German and Indonesian. Support, issues and discussions are in Japanese and English only.

What it cannot do yet is written down too: [`docs/en/limits.md`](docs/en/limits.md).

## Get started

You need a Cloudflare account on the Workers Paid plan, Cloudflare Zero Trust (the free plan is fine),
[Bun](https://bun.sh) 1.4.5 and Node 20 or later.

```sh
git clone https://github.com/Protoduct-AI/buddypage.git && cd buddypage
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run     # shows what it would create; touches nothing
bun run setup               # creates D1, R2, KV, deploys the three Workers, sets random secrets
# create the two Cloudflare Access applications as printed, then:
bun run setup --name <name> --access-aud <AUD>
```

Then the owner (the e-mail you gave as `--owner-email`) opens the URL and signs in first.
The shortest path, the checks and all the details are in [`docs/en/self-host.md`](docs/en/self-host.md).
Already running 1.0.0 or 1.0.1 (numbers from before 2026-12-20)? See [`docs/en/upgrade.md`](docs/en/upgrade.md) first.

There is no "Deploy to Cloudflare" button: the button deploys one Worker, and BuddyPage has three in one workspace.

## Connect an agent

The URL is `https://<host>/mcp`, with no trailing slash. For example, in Claude Code:

```sh
claude mcp add --transport http buddypage https://<host>/mcp
```

Then run `/mcp` in Claude Code, sign in and allow it in your browser, and ask: "Turn these notes into a document in BuddyPage."
Steps for other clients, and keys for scripts, are in [`docs/en/agents.md`](docs/en/agents.md).

## How it fits together

```mermaid
flowchart LR
  P[People in a browser] -- Cloudflare Access --> M
  A[AI agents] -- MCP --> M
  M["Main Worker<br>app, API, /mcp, rooms"] --> D1[(D1<br>records)]
  M --> R2[(R2<br>versions, images)]
  M --> KV[(KV<br>sessions)]
  M --> DO[Durable Objects<br>one room per file]
  M -- service binding --> C[Calc Worker<br>sheet formulas, optional]
  P -. sandboxed frame .-> X[Content Worker<br>pages and diagrams, optional, other origin]
```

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

## Cloud version

A hosted version is coming soon. News is on [Discord](https://discord.gg/asrkxXeBWb).

## License

The code is under the MIT License ([`LICENSE`](LICENSE)). Code, packages and fonts from others that ship in the bundles keep their own
licenses ([`NOTICE`](NOTICE)). BuddyPage started from a fork of Glance; what came from it and what changed is in
[`docs/FROM-UPSTREAM.md`](docs/FROM-UPSTREAM.md).

The product name and logo are not covered by the MIT License. If you fork and distribute it or run it as a service, use a different
name and logo (the name is set in one place, `packages/shared/src/product.ts`).
