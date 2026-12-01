// The only runtime globals the server part uses (Web Crypto and TextEncoder, present in workerd, browsers and bun).
// Used by tsconfig.server.json, which type-checks the server entry (and what it imports from @app/editor, @app/board
// and @app/ykv) without DOM or bun types, so DOM use there fails.
declare const crypto: {
  getRandomValues<T extends ArrayBufferView>(array: T): T
  randomUUID(): string
}
declare class TextEncoder {
  encode(input?: string): Uint8Array
}
