// `bun test` の前に、いつも gen/ を組み直す（古い gen/ で、上限や決まりの違う中身を確かめないように）。
import { buildCore } from './build-core'

await buildCore()
