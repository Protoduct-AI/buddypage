import { app } from './app'
import { runCron } from './cron'
import { withOAuth } from './oauth/provider'
import type { Bindings } from './types'

// Worker の入口。
// - 経路の差し込み口は app.ts。
// - 定期実行の差し込み口は cron/index.ts。
// - OAuth の層の差し込み口は oauth/provider.ts（`withOAuth`）。
// **このファイルは T1-1 だけが触る。**

// Durable Object のクラスは、wrangler.jsonc の `main` が指すモジュールから名前つきで出す
// （ROOM の束ねが `class_name: "ArtifactRoom"` で探す）。
export { ArtifactRoom } from './room/room'

export default withOAuth({
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async scheduled(controller, env, ctx) {
    await runCron(controller.cron, env, ctx)
  },
}) satisfies ExportedHandler<Bindings>
