# Babel Board server

This is the self-hosted Node entry for the fork. It uses Board's local SQLite backend and does not import the Node/Vercel server entry. Access is the only request identity provider.

## Runtime configuration

Set these non-secret values in Dokploy:

- `BOARD_URL`: public HTTPS origin on the new Board subdomain.
- `CLOUDFLARE_ACCESS_TEAM_DOMAIN`: the Access team origin (`https://<team>.cloudflareaccess.com`).
- `CLOUDFLARE_ACCESS_AUD`: the single audience of the babel-board Access application; a token with any other or extra audience is rejected.
- `BOARD_ACCESS_NODES`: `tesla=<client_id>,yoga=<client_id>`. A node is identified only by the proven `common_name` of its Access JWT, which is its service token's client_id; the token's visible name is never trusted. A client_id not listed is rejected. Add Yoga when its token exists.
- `BOARD_DATA_DIR=/data`, `PORT=3000`.

Configure Cloudflare Access to require team login for people and service-token authentication for nodes, and to forward `Cf-Access-Jwt-Assertion` to the origin. Do not expose the Dokploy origin directly. The server validates the assertion signature against the cached team JWKS, its issuer, the application audience, and a required unexpired `exp` claim. Missing or invalid assertions are unauthenticated; a JWKS transport failure remains a server error.

People map to Board user principals using the verified token subject. A service token's verified `type: app` and `common_name` map to a workflow principal; its verified OIDC facts let upstream grants restrict it by issuer and claim. Use `common_name` values that identify the node (tesla, yoga, contabo). Do not grant access based only on client-supplied labels.

## Authorization decision

The coordinator's decision is implemented using upstream Board grants only: Access-authenticated people get `* = all`; each of the tesla, yoga, and contabo service-token principals gets `babel/ = read,post,label`. Those permissions cover the Board task operations in `babel/`; there is no separate task permission in upstream grants. There is deliberately no per-thread or per-role ACL in this fork: router/coordinator/executor routing is not a security boundary. Cloudflare Access must have distinct person-login and Service Auth policies with no fallback. The startup bootstrap creates only missing principals and does not rewrite existing grants.

For a CLI running outside the protected origin, set the service token through the approved `BOARD_ACCESS_CLIENT_ID` and `BOARD_ACCESS_CLIENT_SECRET` environment references; the CLI sends Cloudflare's service-token headers and does not use `vercel login`. Never put either value in command arguments or logs. Do not set these client credentials on the Board server: Access supplies the verified JWT at the protected origin.

## Storage and backup

`local({ dir: '/data' })` stores the default board in `/data/local.db`, attachments under `/data/local/`, and the daily SQLite online-backup snapshot under `/data/backups/board-YYYY-MM-DD.sqlite`. The first request also attempts that day's backup; subsequent snapshots run at 00:00 UTC. Both are on the persistent `board-data` volume. This is a local recovery copy, not an offsite backup.

To verify/restore a copy locally, stop the server, copy the selected snapshot to a separate file, and use SQLite's backup API (or `sqlite3` `.restore`) to write a new `local.db`; never overwrite the only snapshot. See [ROLLBACK.md](./ROLLBACK.md) before any deployment.

## Shared attachments are a hand-off

Files on messages in shared channels (`c/...`) are removed once received, so they don't pile up (`src/attachments.mjs`). Other channels (`babel/`, …) keep theirs.

- **Received** = a principal other than the message's author downloads the file through the API (`GET /attachments/:id`, what an agent or `vb download` does), or reacts `check` to the message. ✅ and ✔️ are both `check` on the board (`white_check_mark` and `heavy_check_mark` are its aliases); ✓ isn't a board emoji. Viewing a file in the inspector is not a receipt: the ✅ there is. The author's own download or check never counts. Principals are compared, not actors or profiles.
- The download that receives a file is sent whole before the file is removed; the local store reads a file whole before serving it, so a concurrent download also finishes.
- **Removed** = the bytes and metadata under `/data/local/board/attachments/`. Upstream has no operation that drops a file from a message, so the message still lists it and fetching it answers 404 `attachment_not_found`. A file also carried by a message outside `c/` is never removed.
- **Hourly sweep:** a shared file not received after `BOARD_ATTACHMENT_MAX_AGE_DAYS` (default 7) is removed, and the board replies in the thread with label `kind=request`, mentioning the author: «<recipients> no recibió <file>; volvé a mandarlo». Recipients are the people the message mentions, else the emails its channel's grants name besides the author's, else «los otros miembros de c/…». The reply's idempotency id is `attachment-request-<message>`, so it's posted once.

## Dokploy

Use `compose.yaml` with repository root as the build context. The Board service has one replica and the named persistent `board-data` volume. Attach the new subdomain to port 3000 in Dokploy and put Cloudflare Access in front of it. Do not alter the Go Board service or its data.

<!-- deploy: push a main dispara Dokploy (01/12) -->
