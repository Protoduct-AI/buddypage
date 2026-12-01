// 「外」の役（TP-5。v07 4.4 の 3・4・10・11）: 届いた依頼、つながった数（TCP）、届いた UDP の包みを全部残す。
// テストの中で立てて、テストの中で止める。答えは、届いたら読めるように CORS を開けておく（届いたのに「止まった」と
// 見誤らないため）。UDP は、ループバックでない番地（LAN）でも受ける（Firefox は 127.0.0.1 の STUN に送らない。TP-0）。
import { createSocket, type Socket } from 'node:dgram'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'

export interface Hit {
  path: string
  method: string
  cookie: string | null
  origin: string | null
}

export interface Sink {
  /** http://127.0.0.1:<番号> */
  origin: string
  port: number
  udpPort: number
  hits: Hit[]
  /** つながった数（依頼の前の、名前を引いた後の接続。preconnect も数える）。 */
  connections(): number
  /** 届いた UDP の包み。 */
  udp(): { from: string; bytes: number; text: string }[]
  reset(): void
  stop(): Promise<void>
}

export async function startSink(): Promise<Sink> {
  const hits: Hit[] = []
  let connections = 0
  const packets: { from: string; bytes: number; text: string }[] = []
  const server: Server = createServer((req, res) => {
    hits.push({
      path: req.url ?? '',
      method: req.method ?? '',
      cookie: req.headers.cookie ?? null,
      origin: (req.headers.origin as string | undefined) ?? null,
    })
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    })
    res.end('sink')
  })
  server.on('connection', () => connections++)
  server.on('upgrade', (req, socket) => {
    hits.push({ path: `upgrade ${req.url}`, method: 'GET', cookie: req.headers.cookie ?? null, origin: null })
    socket.destroy()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const udp: Socket = createSocket('udp4')
  udp.on('message', (msg, rinfo) =>
    packets.push({ from: rinfo.address, bytes: msg.length, text: msg.toString('latin1') }),
  )
  await new Promise<void>((r) => udp.bind(0, '0.0.0.0', r))
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    udpPort: udp.address().port,
    hits,
    connections: () => connections,
    udp: () => packets,
    reset: () => {
      hits.length = 0
      connections = 0
      packets.length = 0
    },
    stop: async () => {
      udp.close()
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

/** ループバックでない IPv4 の番地（無ければ null。WebRTC の確かめは飛ばす）。 */
export function lanAddress(): string | null {
  const all = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address)
  // 家や会社の LAN の番地を先に（VPN の 100.64/10 などより）。
  return all.find((a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) ?? all[0] ?? null
}
