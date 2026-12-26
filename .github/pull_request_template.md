## What and why

<!-- What this changes, and why. Link the issue if there is one. You can write in English or Japanese. -->

## Checks

- [ ] `bun run typecheck && bun run lint && bun run lint:tokens && bun run test` pass
- [ ] If you added UI text, add it in both Japanese and English
- [ ] If you changed docs, update both Japanese and English
- [ ] If you changed a translation, it follows "Translations" in `docs/CONTRIBUTING.md` (and `bun run i18n:status --strict` passes)
- [ ] New dependencies: name, version and license are written below, and `bun run licenses` passes
- [ ] Database changes: a new migration that only adds, and an entry in `CHANGELOG.md`
