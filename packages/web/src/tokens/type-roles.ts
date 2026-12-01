// 文字の役割の名前（tokens.css の `--text-<役割>-size` と同じ並び）。
// tailwind.css が `text-<役割>` のクラスを作り、lib/utils.ts の cn() が「大きさ」として扱う。
// tokens.test.ts が、tokens.css とのずれを見張る。
export const TYPE_ROLES = ['display', 'h1', 'h2', 'h3', 'doc', 'body', 'ui', 'small', 'caption', 'mono'] as const
export type TypeRole = (typeof TYPE_ROLES)[number]
