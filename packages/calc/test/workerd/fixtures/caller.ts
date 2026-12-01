// workerd のテスト専用の「本体の代わり」の Worker（TS-2b）。束ね CALC で計算の Worker を呼ぶ。本物の本体の呼ぶ関数
// （packages/api/src/sheet/calc.ts）をそのまま使う。Cloudflare には何も作らない。
import type { CalcService } from '@app/calc/wire'
import type { A1Book } from '@app/sheet'
import { evaluateSheet } from '../../../../api/src/sheet/calc'

interface Env {
  CALC: CalcService & { fetch(input: string, init?: RequestInit): Promise<Response> }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/health') return new Response('ok')
    if (url.pathname === '/raw/evaluate') return new Response(await env.CALC.evaluate(await request.text()))
    if (url.pathname === '/raw/check') return new Response(await env.CALC.check(await request.text()))
    if (url.pathname === '/calc-fetch') {
      const res = await env.CALC.fetch('http://calc.internal/', { method: request.method })
      return new Response(String(res.status))
    }
    if (url.pathname === '/sheet') {
      const body = (await request.json()) as {
        book: A1Book
        ranges: { sheet: number; row: number; col: number; rows: number; cols: number }[]
        nowMs: number
        marks?: [string, string][]
        /** 手元の workerd は 128 MB で止めないので、止まる式が止まるまで長い（約 20 秒）。テストだけ、待ちを延ばす。 */
        budgetMs?: number
        callTimeoutMs?: number
      }
      const r = await evaluateSheet(env, body.book, {
        ranges: body.ranges,
        nowMs: body.nowMs,
        marks: body.marks ? new Map(body.marks) : undefined,
        budgetMs: body.budgetMs,
        callTimeoutMs: body.callTimeoutMs,
      })
      return Response.json(r)
    }
    return new Response('not found', { status: 404 })
  },
}
