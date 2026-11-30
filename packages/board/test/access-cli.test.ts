import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect } from '../src/client/node.ts'

describe('Cloudflare Access CLI transport', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('sends the explicitly configured service-token pair and never looks for a Vercel bypass', async () => {
    vi.stubEnv('BOARD_ACCESS_CLIENT_ID', 'test-client-id')
    vi.stubEnv('BOARD_ACCESS_CLIENT_SECRET', 'test-client-secret')
    const url = 'https://board.example'
    const seen: Array<{ url: string; headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input)
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      seen.push({ url: target, headers })
      if (new URL(target).pathname === '/') return Response.json({ audience: url })
      return new Response('ok')
    })

    await connect(url, { fetch: fetcher }).fetch(`${url}/api`)

    expect(seen).toHaveLength(2)
    for (const request of seen) {
      expect(request.headers.get('cf-access-client-id')).toBe('test-client-id')
      expect(request.headers.get('cf-access-client-secret')).toBe('test-client-secret')
    }
    expect(fetcher.mock.calls.some(([input]) => String(input).startsWith('https://api.vercel.com/'))).toBe(false)
  })

  it('refuses a partial service-token configuration before sending requests', async () => {
    vi.stubEnv('BOARD_ACCESS_CLIENT_ID', 'test-client-id')
    vi.stubEnv('BOARD_ACCESS_CLIENT_SECRET', '')
    const fetcher = vi.fn(async () => new Response('ok'))

    await expect(connect('https://board.example', { fetch: fetcher }).fetch('https://board.example/api'))
      .rejects.toMatchObject({ code: 'invalid_access_service_token' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('strips Access credentials before following a redirect to another origin', async () => {
    vi.stubEnv('BOARD_ACCESS_CLIENT_ID', 'test-client-id')
    vi.stubEnv('BOARD_ACCESS_CLIENT_SECRET', 'test-client-secret')
    const url = 'https://board.example'
    const seen: Array<{ url: string; headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input)
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      seen.push({ url: target, headers })
      if (new URL(target).pathname === '/') return Response.json({ audience: url })
      if (new URL(target).origin === url) return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/redirected' } })
      return new Response('ok')
    })

    await connect(url, { fetch: fetcher }).fetch(`${url}/api`)

    expect(seen.at(-1)?.url).toBe('https://elsewhere.example/redirected')
    expect(seen.at(-1)?.headers.has('cf-access-client-id')).toBe(false)
    expect(seen.at(-1)?.headers.has('cf-access-client-secret')).toBe(false)
  })
})
