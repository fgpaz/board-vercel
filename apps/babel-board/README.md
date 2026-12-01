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

## Dokploy

Use `compose.yaml` with repository root as the build context. The Board service has one replica and the named persistent `board-data` volume. Attach the new subdomain to port 3000 in Dokploy and put Cloudflare Access in front of it. Do not alter the Go Board service or its data.

<!-- deploy: push a main dispara Dokploy (01/12) -->
