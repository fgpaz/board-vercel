// Adapter for the existing vb-shim's environment contract. Runs in this CLI process only.
const destination = 'https://board.contedi.com'
export function accessTransport(send, env) {
  const id = env.BOARD_ACCESS_CLIENT_ID
  const secret = env.BOARD_ACCESS_CLIENT_SECRET
  if (id === undefined && secret === undefined) return send
  if (!id?.trim() || !secret?.trim() || /[\r\n]/.test(id + secret)) throw new Error('Incomplete Board Access configuration')
  return function accessFetch(input, init = {}) {
    const url = new URL(input instanceof Request ? input.url : input)
    // Let the official CLI handle unrelated services, without any Access credentials.
    if (url.origin !== destination || url.username || url.password) return send(input, init)
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    // The Board service uses Access, not login credentials from an unrelated CLI.
    if (headers.has('authorization') || headers.has('dpop')) throw new Error('Use only one identity for Board')
    headers.set('cf-access-client-id', id)
    headers.set('cf-access-client-secret', secret)
    return send(input, { ...init, headers, redirect: 'error' })
  }
}
