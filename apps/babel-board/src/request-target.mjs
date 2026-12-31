// Native CallerRequest has headers but not the method or URL needed for DPoP.
// The exact Headers object links the public verification callbacks to their
// input; no caller-supplied header can select the request being verified.
export function requestTargets() {
  const targets = new WeakMap()
  return {
    fetch(app, request) {
      targets.set(request.headers, {method:request.method, url:request.url})
      return app.fetch(request)
    },
    wrap(authenticate) {
      return request => {
        const target = targets.get(request.headers)
        if (!target && request.headers.has('authorization')) return null
        return authenticate(target ? {...request,...target} : request)
      }
    },
  }
}
