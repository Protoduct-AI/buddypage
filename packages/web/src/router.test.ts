// 画面の差し込み口が、決めた道に付いていることを、道の解決（matchRoutes）で確かめる。
// 並びの順番ではなく「この道を開くと、どの画面になるか」を見る（Glance の router.test.ts の考え方を引き継いだ）。
import { describe, expect, test } from 'bun:test'
import { matchRoutes } from 'react-router'
import { routeConfig } from './router'

const leaf = (path: string) => matchRoutes(routeConfig, path)?.at(-1)?.route
const layout = (path: string) => matchRoutes(routeConfig, path)?.at(0)?.route.id

describe('router — every screen slot resolves', () => {
  test('list, trash and settings sit inside the app layout', () => {
    expect(leaf('/')?.index).toBe(true)
    expect(leaf('/trash')?.path).toBe('trash')
    expect(leaf('/settings')?.path).toBe('settings')
    for (const path of ['/', '/trash', '/settings']) expect(layout(path)).toBe('app')
  })

  test('documents, boards and slides sit inside the artifact layout', () => {
    expect(leaf('/d/abc')?.path).toBe('/d/:id')
    expect(leaf('/b/abc')?.path).toBe('/b/:id')
    expect(leaf('/l/abc')?.path).toBe('/l/:id')
    for (const path of ['/d/abc', '/b/abc', '/l/abc']) expect(layout(path)).toBe('artifact')
  })

  test('approval, consent and public view stand alone', () => {
    expect(leaf('/approvals/a1')?.path).toBe('/approvals/:id')
    expect(leaf('/consent')?.path).toBe('/consent')
    expect(leaf('/invite')?.path).toBe('/invite')
    expect(leaf('/oauth/authorize')?.path).toBe('/oauth/authorize')
    expect(leaf('/s/tok')?.path).toBe('/s/:token')
    expect(leaf('/s')?.path).toBe('/s') // 新しい形のリンク（/s#印。T2b-8）
    expect(leaf('/p/p1')?.path).toBe('/p/:id') // ページ（TP-4）
  })

  test('an unknown path reaches the not-found screen, not a real one', () => {
    expect(leaf('/nope')?.path).toBe('*')
    expect(leaf('/d')?.path).toBe('*')
    expect(leaf('/settings/extra')?.path).toBe('*')
  })

  test('every lazy slot loads a module that exports a Component', async () => {
    const lazies: (() => Promise<unknown>)[] = []
    const walk = (routes: typeof routeConfig) => {
      for (const route of routes) {
        if (typeof route.lazy === 'function') lazies.push(route.lazy as () => Promise<unknown>)
        if (route.children) walk(route.children)
      }
    }
    walk(routeConfig)
    expect(lazies.length).toBe(15)
    for (const load of lazies) {
      const mod = (await load()) as { Component?: unknown }
      expect(typeof mod.Component).toBe('function')
    }
  })
})
