// 上限の数字（SPEC 6.1 の「上限（案）」）。
// T1-1 は SPEC の案をそのまま置いた。T1-4c が手元の workerd で測って、文書と1通の大きさを変えた
// （根拠: 作業 T1-4c（部屋の計測と上限）の測り。本番の Cloudflare では測っていない）。

const MIB = 1024 * 1024

export const LIMITS = {
  /**
   * 文書1つの保存の合計。必ず 32 MiB より小さく。
   * T1-4c: 20 MiB → 5 MiB。細切れの文書（32人が交互に平均16文字）は、20 MiB で部屋の文書と写しだけで
   * V8 のヒープ 123 MiB（Durable Object の 128 MB を越える）。5 MiB なら 32 MiB、入れる・復元するときの山も
   * ヒープ全体で 116 MiB 以下だった。
   */
  artifactBytes: 5 * MIB,
  /** 部屋の保存の1行。T1-4c: このまま（5 MiB の読み込みで読む行は11）。 */
  roomRowBytes: 1 * MIB,
  /**
   * ふだんの更新とカーソルの1通（つなぎ直しの差分は、文書の上限まで）。
   * T1-4c: 4 MiB → 1 MiB。打った1文字の更新は数十バイト。細切れの更新は、1 MiB あたりヒープを一時に
   * 10〜41 MiB 使った。カーソルは接続ごとに部屋のメモリーに残るので、1通の上限がそのまま1人ぶんの上限になる。
   */
  messageBytes: 1 * MIB,
  /**
   * 部屋の文書の構造（Yjs の Item・GC）の数。当てた後に越える更新は、当てる前に断る（SPEC v03 6.1）。
   * 仮の値 15万: T1-4c の細切れの 5 MiB は約10万構造で収まり、1〜3文字ずつの極端な細切れはバイトの上限の内でも
   * 128 MB を越えうるため。段2a の最初に、エディター（Tiptap）の実測で見直す。
   */
  docStructs: 150_000,
  /** 1つの接続のカーソルの数。 */
  cursorsPerConnection: 3,
  /** カーソル1つ（awareness の1つの状態の JSON）の大きさ。越えたものは受け取らず配らない（仮の値。SPEC v03 6.1）。 */
  cursorStateBytes: 16 * 1024,
  /** 接続券の期限（秒）。1回きり。 */
  roomTicketTtlSeconds: 60,
  /** 権限の聞き直しの間（秒）。 */
  authzRecheckSeconds: 30,
  /** エージェントの1依頼の操作の数。 */
  agentOpsPerRequest: 200,
  /** エージェントの1依頼の文字の数。 */
  agentCharsPerRequest: 200_000,
} as const
