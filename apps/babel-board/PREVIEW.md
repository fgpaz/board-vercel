# Preview D2 entrypoint (operator contract)

`src/preview.mjs` is a separate entrypoint. `src/server.mjs` (the ordinary legacy entrypoint) neither imports it nor reads any `BOARD_PREVIEW_*` variable, so no environment variable can turn the trial lane on in a normal deployment. The preview serves only the exact `GET`/`POST` targets named in its config; it has no inspector, sync, attachment, share or health route, and it never falls back to the legacy verifier.

This is not an activation recipe. It starts a candidate on an isolated copy; acceptance is a later Tesla → Access → Board run.

## Configuration by reference

The process reads three references and one port. There are no defaults.

| Variable | Meaning |
|---|---|
| `BOARD_PREVIEW_CONFIG` | Absolute path of the operator-mounted JSON config (read-only). |
| `BOARD_PREVIEW_DATA_DIR` | Absolute path of the preview volume. Must not be `/` or the production `/data`. |
| `BOARD_PREVIEW_LEDGER_MODE` | `init` (one-time, exits) or `open` (normal boot, serves). |
| `BOARD_PREVIEW_PORT` | TCP port; required only in `open`. |

The config file is the single source for the team domain, origin, audiences, the one Tesla installation principal, the D2 registry tuple, the exact routes, the ledger identity and the paths under `BOARD_PREVIEW_DATA_DIR`. `registry.principal` must be the exact installation principal the config derives, `registry.publicKeyHex` is the new Tesla key's public half (the private half never leaves Tesla), and `routes` are the exact targets the Tesla profile sends after the origin, including the mount and the query. The proof's `aud` is `gate.audience`, its `iat` must be inside `limits.iatWindowSeconds` (plus skew), and `registry.validUntil` must still be ahead. The loader refuses: a missing fact, a duplicate route, a route URL would normalize, the bank fixture key/tenant/node/audience/clock, a `.invalid` name, an Access audience that contradicts the selected gate mode, a registry principal other than the configured installation, a stale/future validity window, or a ledger path outside the preview volume.

### Gate modes

- `separate-audience` (default choice): the trial Access application has its own AUD, different from `legacyAudience`.
- `shared-audience` (explicit): the trial app shares the origin and AUD with the preview deployment's own legacy selector, and the two subjects are separated only by the signed `common_name`. The legacy verifier rejects that `common_name` (it is not an installation), so neither branch accepts the other's subject and there is no fallback.

`legacyAudience` names this preview deployment's own legacy selector, never the production Access application's audience; do not copy a production AUD into the trial config. Both modes bind the trial `common_name` and refuse a collision with an installation. The trial person is not an administrator: the installation receives the tenant's ordinary personal grants (`bots/<tesla>/`, `config/<tesla>/`) and nothing more.

## Ledger

`init` creates the first test-volume ledger and a separate `continuityPath` record, both exclusively; it refuses existing files and exits. `open` requires that record, then reopens the ledger with `openLedger`, which never creates or repairs. Missing/foreign/incomplete ledger or continuity ⇒ the process exits non-zero and nothing listens.

Neither step claims detection of a whole-volume restore that keeps both files (no external witness) nor support for a second writer. Reconciliation after a restore is an operator step, not something this process proves.

## Shape (values are bank-shape only; replace every one)

```json
{
  "origin": "https://<preview-origin>",
  "teamDomain": "https://<team>.cloudflareaccess.com",
  "legacyAudience": "<legacy-app-aud>",
  "gate": { "mode": "separate-audience", "audience": "<trial-aud>", "commonName": "<signed-trial-common-name>" },
  "people": "<tesla>=<tesla-email>",
  "installation": "<tesla>@<new-machine>",
  "scope": "<preview-scope>",
  "routes": ["GET /<read-target>", "POST /<write-target>"],
  "limits": { "iatWindowSeconds": 300, "clockSkewSeconds": 30, "maxBodyBytes": 65536 },
  "transitHeaders": ["cf-connecting-ip", "cf-ray", "cdn-loop", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-forwarded-port", "x-real-ip", "true-client-ip"],
  "ledger": { "id": "<64 lowercase hex>", "path": "/<preview-volume>/ledger.sqlite", "continuityPath": "/<preview-volume>/continuity.json" },
  "registry": {
    "tenant": "<tenant>",
    "node": "<node>",
    "publicKeyHex": "<64 lowercase hex: the new Tesla key's public half>",
    "principal": "oidc:<team>.cloudflareaccess.com:installation:<tesla>:<new-machine>",
    "observedAt": 0,
    "validUntil": 0
  }
}
```

`transitHeaders` is the explicit list of edge transport headers the preview may drop before D2 verification. Actor and credential headers (`authorization`, `cookie`, `cf-access-jwt-assertion`, `x-board-*`, `proxy-authorization`) can never be listed, and the verified request headers (`host`, `accept`, `content-type`, `content-length`, `connection`, `accept-encoding`, `user-agent`, `x-board-node-proof`) must stay. List every header the edge actually adds; an unlisted one closes the request instead of being ignored.

## Run

```sh
# once, against the empty preview volume
BOARD_PREVIEW_CONFIG=/run/preview/config.json \
BOARD_PREVIEW_DATA_DIR=/preview-data \
BOARD_PREVIEW_LEDGER_MODE=init \
node apps/babel-board/src/preview.mjs

# service
BOARD_PREVIEW_CONFIG=/run/preview/config.json \
BOARD_PREVIEW_DATA_DIR=/preview-data \
BOARD_PREVIEW_LEDGER_MODE=open \
BOARD_PREVIEW_PORT=3000 \
node apps/babel-board/src/preview.mjs
```

The image must be built from the candidate commit and started with `node src/preview.mjs` as its command, with the config mounted read-only and only the preview volume writable. The ordinary image command (`node src/server.mjs`) remains the legacy behavior.

## Left to the operator

- A new Access application/audience (or the explicit shared-audience scenario), one new service token, and the new Tesla signing key/public half.
- The D2 registry tuple and a validity window; stale values close the preview at boot.
- The preview volume, config mount, TLS origin and the transit header list actually added by the edge.
- Tesla's signer profile and the single acceptance run, the read back by exact ID, the replay denial, and the rollback to the previous version.
- Any restore/reconciliation test with an independent witness; this cut does not provide one.
