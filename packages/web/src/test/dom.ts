// Component-test harness (carried over from Glance): registers a happy-dom browser environment as REAL globals
// (window, document, navigator, HTMLElement, Event, ...) before any test module loads, so React
// can render into it. Wired as a `bun test` preload from packages/web/bunfig.toml — preloads run
// before test files, which is the only ordering that works here: react-dom captures `document`
// and its element constructors at import time, so registering globals from inside a test file
// would come too late.
//
// packages/api must NOT get these globals: worker code must never assume a DOM. Scoping the
// preload to packages/web/bunfig.toml (rather than a root bunfig) is what keeps the two apart:
// `bun run --filter '@app/*' test` runs each package's `bun test` with that package as cwd, and bun
// reads the bunfig from cwd.
//
// No @testing-library/jest-dom: bun's `expect` is Jest-compatible so the matchers would load, but
// every assertion this harness needs is a plain DOM property read (textarea.value, disabled,
// isConnected). One less dependency to keep aligned with the runner.
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterEach } from 'bun:test'

GlobalRegistrator.register()

// happy-dom installs `localStorage`/`sessionStorage` as accessor-only properties (getter, no
// setter), so a plain `globalThis.localStorage = fake` — which is how the pre-existing pure-logic
// tests stub storage, and how they ran before any DOM existed — throws in module scope and takes
// the whole file down. Re-expose happy-dom's own Storage objects as writable data properties: the
// DOM behaviour is unchanged for tests that want the real thing, and assignment works again for
// tests that want a fake.
for (const key of ['localStorage', 'sessionStorage'] as const) {
  Object.defineProperty(globalThis, key, { value: globalThis[key], writable: true, configurable: true })
}

// A failed `expect(node).toBe(...)` / `.toBeNull()` makes bun print the node. By default bun walks every
// property, and a happy-dom node reaches the whole document through its parent and owner links: one
// failed check on the share dialog built a 1.7 GB message in 10 s, and inside `waitFor` (which retries
// until the check passes) that pushed tests past their time limit only on loaded full runs (TF-8).
// Print a node as its short HTML instead. Failures stay readable; nothing else changes.
const NODE_PREVIEW_CHARS = 300
Object.defineProperty(globalThis.Node.prototype, Bun.inspect.custom, {
  configurable: true,
  value(this: Node) {
    const html = this instanceof Element ? this.outerHTML : (this.textContent ?? '')
    const text = html.length > NODE_PREVIEW_CHARS ? `${html.slice(0, NODE_PREVIEW_CHARS)}…` : html
    return `${this.nodeName} ${text}`
  },
})

// Testing Library auto-registers this only when `afterEach` is a bare global; under bun it is an
// import from 'bun:test', so unmounting is wired explicitly. Without it, every render would leak
// its container into document.body and later queries would match stale trees.
const { cleanup } = await import('@testing-library/react')
afterEach(cleanup)

// The UI dictionaries load lazily in the app (one chunk per language, read before the first render — main.tsx).
// Component tests render without that start-up step, so Japanese and English are registered here, before any
// test module runs (SPEC_i18n_v01 8.2 rule 6). Beta languages are not preloaded: a test that needs one registers it.
const i18n = await import('../i18n')
const { ja } = await import('../i18n/locales/ja')
const { en } = await import('../i18n/locales/en')
i18n.registerMessages('ja', ja)
i18n.registerMessages('en', en)
