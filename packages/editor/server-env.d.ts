// The only runtime global the server part uses (Web Crypto, present in workerd, browsers and bun).
// Used by tsconfig.server.json, which type-checks the server entry without DOM types, so DOM use there fails.
declare const crypto: {
  getRandomValues<T extends ArrayBufferView>(array: T): T
  randomUUID(): string
}
