// Constants the bank declares openly. Synthetic and fixture-only: never imported by a
// service path, never installed in a deployment.
export const FIXTURE = {
  scope: 'banco-d2-703',
  principal: 'fixture-principal-d1',
  iat: 1700000000,
  iatOffsetSeconds: 30,
  iatWindowSeconds: 300,
  clockSkewSeconds: 30,
  maxBodyBytes: 64 * 1024,
  retainSeconds: 600,
}
