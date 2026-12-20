# Babel Board

`GET /messages?channel=...&to=...` y `GET /tasks?to=...` filtran por igualdad exacta de la etiqueta `to`, sin resolver identidades ni ampliar permisos. En tareas con `state=all`, las abiertas preceden a las cerradas; el cursor opaco conserva la fase y debe continuarse con los mismos filtros. Un cursor decimal anterior inicia la fase de abiertas desde esa posición. Como en los demás listados, los cambios de estado durante la paginación no forman una instantánea. Con `latest`, se seleccionan primero las abiertas más recientes y después las cerradas más recientes. server

This is the self-hosted Node entry for the fork. It uses Board's local SQLite backend and does not import the Node/Vercel server entry. Access is the only request identity provider.

Clients reach it at `${BOARD_URL}/api/board`, upstream Board's own mount, and the fork's routes answer under that mount as well as at the origin: `GET /api/board/openapi.json`, `POST /api/board/babel/share` and `GET /api/board/babel/delivery/<message id>`. Only that one mount is honored, and the published paths stay relative to it, so discovery is the same document at either address. `src/server.mjs` (`MOUNT`, `mountRelative`) owns this; `/healthz`, `/people`, `/access-check` and `/inspect` stay at the origin. The notices v1 canary adds exactly two literal POSTs (`/api/board/notices/v1/pull` and `/api/board/notices/v1/confirm`) only when it is on (see below).

## Runtime configuration

Set these non-secret values in Dokploy:

- `BOARD_URL`: public HTTPS origin on the new Board subdomain.
- `CLOUDFLARE_ACCESS_TEAM_DOMAIN`: the Access team origin (`https://<team>.cloudflareaccess.com`).
- `CLOUDFLARE_ACCESS_AUD`: the single audience of the babel-board Access application; a token with any other or extra audience is rejected.
- `BOARD_PEOPLE`: comma-separated `name=email[=admin]`, for example `gabriel=paz@example.com=admin,jaz=jaz@example.com`. Names are lowercase short identifiers; emails must be unique. Configured people receive stable Board user IDs equal to `name`. An unconfigured but valid OIDC email is normalized to a user ID by replacing characters outside `[A-Za-z0-9._-]` with `_`.
- `BOARD_INSTALLATIONS`: comma-separated `person@machine=<client_id>`, for example `gabriel@tesla=abc123.access`. The person must exist in `BOARD_PEOPLE`. An installation is identified only by its verified Access JWT `common_name` (the service token's client_id); its visible token name is never trusted. Unknown client IDs are rejected. Only configure installations with an existing token.
- A Google login is `kind: person`, principal `oidc:<team-host>:<name>` (user ID `name`), handle the configured short name (or email for an unconfigured user). Only a person's login is `kind: person`.
- An installation is `kind: workflow`, principal `oidc:<team-host>:installation:<person>:<machine>`, handle `person@machine`, facts `{issuer: 'oidc', iss, claims: {sub: 'installation:<person>:<machine>', email: <person's email>, person: <name>}}`. Its sessions post as profiles, shown `<session> via person@machine`. It is its own principal, not the person's: sharing the person's ID made Board's actor for that ID flip kind and handle with whoever was seen last, so a person's own messages read as the installation's and the other way round. Messages an installation posted before this change stay under the person's ID.
- On startup the server reconciles the tenant's seeded grants (channel design v3, Board #4225), one grant per principal, each naming its principal alone; a repeated one is revoked and legacy service-token grants are removed. `config` holds the tenant's settings (Babel docs `config.md`): everyone reads, only administrators write. Admin status here is configuration for Board bootstrap; Caverna is the source for tenant roles and permissions, not the current source of these environment variables or a claim that project membership is already provisioned.
- `BOARD_DATA_DIR=/data`, `PORT=3000`.

Configure Cloudflare Access to require team login for people and service-token authentication for nodes, and to forward `Cf-Access-Jwt-Assertion` to the origin. Do not expose the Dokploy origin directly. The server validates the assertion signature against the cached team JWKS, its issuer, the application audience, and a required unexpired `exp` claim. Missing or invalid assertions are unauthenticated; a JWKS transport failure remains a server error.

### Caverna API personal (opt-in)

`BOARD_CAVERNA_API=on` enables the personal Caverna lane for the mounted API and `/babel/share`/delivery routes: `BOARD_CAVERNA_API_ISSUER`, `_JWKS_URI`, `_AUDIENCE` (exact `https://board.contedi.com/api/board` in compose), `_TENANT`, `_CLIENT_ID` (`caverna-executor` by default) and `BOARD_CAVERNA_PERSON_BINDINGS` configure it; the membership photo must also be on. A token must match that exact client, `scope: user`, audience, issuer, tenant, `typ: at+jwt` and `exp - iat <= 299 s`. Tokens carrying `cnf.jkt` require `Authorization: DPoP` plus a fresh `DPoP` proof bound to `htm`, `htu`, `iat`, `jti` and `ath` with replay rejection; unbound Bearer tokens remain accepted as a transition. The match resolves a configured person through the current photo; grants still decide access. `mi-mcp-dispositivo` is a separate device/client identity, is not admitted by this person lane, and is not enabled in compose; configuring it as `BOARD_CAVERNA_API_CLIENT_ID` refuses startup. The separate opt-in `BOARD_CAVERNA_DEVICE_BINDINGS` array pins each subject, device and key to an existing installation. It cannot grant permissions (see [the compatibility matrix](../../.docs/wiki/07_technical/TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md#compatibilidad-de-clientes-caverna-executor-y-mi-mcp-dispositivo)).

On the Access lane, the verified Access JWT is the sole identity source. A person identity is keyed by its configured name (or normalized email) rather than the changing Access subject. A service token maps to its configured installation and owning person; it is a workflow, never a person. No access decision trusts client-supplied labels.

**Pending:** an authorized, private source for the people and installation bindings has not been established. Until it is, the environment above remains the current bootstrap; do not publish an email registry or installation bindings in the tenant `config` channel. Its seeded grants make that channel readable by all people and installations; the `sensitive` label alerts administrators but does not restrict readership. This does not prescribe a migration or move existing identities.

## Authorization decision

Upstream Board grants remain the authorization engine. Every authenticated person belongs to `all-users` and every installation to the `installation:*` grant; administrators configured with `=admin`, and their installations, receive the wider seeded grant. A shared channel `c/<a>-<b>/` is granted to both people and their installations (`installation:<a>:*`, `installation:<b>:*`) by mi-mcp's `board_share`; a people-set is granted by `POST /babel/share` (below) under `shared/v2/<id>`. The bootstrap reconciles these seeded grants on startup and removes grants seeded for the former per-node OIDC identities. There is deliberately no per-thread ACL in this fork. Cloudflare Access must have distinct person-login and Service Auth policies with no fallback.

### Seeded channels (design v3)

Each channel family has one audience rule and one use. Nothing is `* = all` any more: `bots/`, `shared/`, `project/` and `config/<person>/` are closed to everyone by default, and a grant that names them explicitly beats the `*` a wider grant gives. Across grants the most specific pattern wins (an exact channel, then the longest subtree, then `*`), so every family a seed gives away is also declared closed where the seed must not give it.

| Seed (principal) | `can` |
|---|---|
| `all-users`, oidc `installation:*` | `* = none`, `babel/ = all`, `c/ = none`, `config = read`, `config/ = none`, `bots/ = none`, `shared/ = none`, `project/ = none` |
| upstream `all-projects` / `all-apps` | their starting permissions on `*`, `babel/` and `c/`; the v3 families `none`; `config = read` |
| each person who is not an administrator: `{kind: 'user', userId}` and oidc `installation:<person>:*` | `bots/<person>/ = all`, `config/<person>/ = all` |
| each administrator: `{kind: 'user', userId}` and oidc `installation:<admin>:*` | `* = all`, `babel/ = all`, `c/ = all`, `config = all`, `config/ = none`, `bots/ = none` but `bots/<admin>/ = all`, `shared/ = none`, `project/ = none`, `config/<admin>/ = all` |

- `bots/<person>/`: that person and their installations; nobody else.
- `config` is one thread per tenant key (exact channel): everyone reads, administrators write. `config/<person>/` is that person's alone, so the `config/` subtree stays closed to everyone but its owner.
- `shared/v2/<id>` is granted per people-set by `POST /babel/share`; the seeds give it nothing, and never touch those grants (a seed names one principal, a share names at least two). The v1 shape `shared/<names joined by ->/` is no longer produced: `-` is legal in a name, so that shape could not tell `ana-maria-jaz` from `ana` + `maria` + `jaz`.
- `project/<slug>/`: closed until Caverna supplies project memberships.
- `babel/` is the history: everyone keeps the access it already had, so open fronts can finish there. Channels in use today are `babel`, `babel/prueba`, `c/ensayo-tantalo-20261202`, `c/gabriel-jaz`, `c/prueba-p7` and `config`.
- The reconciler also owns upstream's starting grants: `all-users` with `* = all`, and `all-projects`/`all-apps` with their starting `*` lists, are updated in place to the seeds above (so `shared/` closes on a fresh board too) instead of being duplicated next to them.
- Changing a seed's patterns later means appending its current shape to `LEGACY` in `src/grants.mjs`, so the reconciler updates that grant in place instead of leaving a duplicate.

### Sharing with people: `POST /babel/share`

Any configured person, or one of their installations, shares a channel with a set of people without being an administrator. The body names them: `{"people": ["jaz", "ana"]}`. The caller's own person always joins the set, each name must exist in `BOARD_PEOPLE`, and the set is sorted.

The route is published in `/openapi.json` (the server adds it to upstream's document), so a client that admits only published routes reaches it. The server answers `{"channel":"shared/v2/<id>","grant":"<id>","created":true|false}` and writes the one grant itself, with its own authority (the same in-process path the seed reconciler uses), because the design closes `shared/` even to administrators.

**Channel contract (v2).**

- The channel is `shared/v2/<id>`, where `<id>` is the first 32 hex characters of SHA-256 over the canonical people-set: a JSON array of the names, sorted and deduplicated. Repetition, order and repeats of a set are the same channel; two different sets are different channels.
- v1 produced `shared/<names joined by ->/`, always one path segment under `shared/`. v2 always adds a second one, so no v1 name can ever equal a v2 channel whatever the people are called (`-` and `_` are legal in a name; `/` is not). Existing v1 `shared/` channels and `c/` channels keep their grants, their history, and the shape they were created with: this route neither reuses them nor adds a grant over them.
- The digest only names the channel. The exact principals of the grant decide: a call answers an existing grant only when its principals are exactly `{kind:'user', userId}` and oidc `{issuer, claims:{sub:'installation:<person>:*'}}` for each person of the set, and its `can` is exactly `{'shared/v2/<id>/': ['read', 'post', 'react', 'label']}`.
- **Exclusivity is enforced at Board's grant frontier, not on this route.** The deployment passes `shareGrantPolicy({ issuer })` to `board({ grantPolicy })`. It runs inside `createTrust`'s conditional append (`packages/board/src/server/trust.ts`, `append.ifLastIndex`) on the grants each write would leave, before it commits. A `shared/v2/` grant is accepted only when it is exactly one share: its principals are the canonical people-set whose digest names the channel, and its `can` is only `{'shared/v2/<id>/': ['read', 'post', 'react', 'label']}`. Any other grant that gives access there — another people-set, a wider `can`, a `shared/` or `*` rule opened without the seed's `shared/ = none`, or a rule aimed at one of its subchannels — refuses with `409` (`channel_not_exclusive`) and lands nothing, however it was attempted, and a concurrent write makes the frontier look again. Board's own `compileAccess` and `narrow` evaluate the entire reserved subtree and every more-specific rule, preserving rule precedence; there is no second ACL engine. Reusing an existing share also checks the current grants for access anywhere in its subtree and refuses conservatively if exclusivity cannot be established.
- **Who it covers.** Every ordinary grant write appends at that frontier: `POST /babel/share` (which carries the board's own authority), the startup seed reconciler, and any API caller that may change grants. Seeds that deny the subspace (`shared/ = none`) and revocations leave no grant giving access there, so they pass. v1 `shared/<people>/` and `c/` channels are outside the subspace and unchanged. Direct access to the store, or a change to `createTrust` itself, is outside the policy as it is outside every grant rule. A legacy grant that still reaches the channel (an old administrator shape) makes a new share of that channel refuse until it is revoked; the startup reconciler closes upstream's starting grants, so a fresh board starts compliant. The refusal is generic: it never names another grant, person or channel.
- **Scope.** This cut changes only the channel `POST /babel/share` chooses. It does not migrate any consumer: callers receive the channel in the response and must use it as the contract. `shared/` still classifies as a `shared` channel for the inbox digest. The attachments hand-off applies to `c/` only, so files in `shared/v2/` keep the default retention.

`401` is unauthenticated, `403` (`no_person`) is a caller that is no configured person, `400` (`unknown_person`) names the first person `BOARD_PEOPLE` doesn't have, `400` (`invalid_people`) is a set of one, and `409` (`channel_not_exclusive`) is the exclusivity refusal above.

### The project copy (`src/project-projection.mjs`)

Caverna is the authority on projects and their members. Board keeps its own copy of that directory and applies it at the one boundary every operation already uses: the `Access` a request resolves, in `createAuthority` (`packages/board/src/server/auth.ts`). It is one union per request on top of the grants, restricted to `project/<slug>/` patterns; `explain` answers from the same access, so explaining and deciding never disagree. Grants stay the authorization engine everywhere else, and an administrator's `*` still loses to the closed `project/` family.

**It is off by default and applies nothing by itself.** No HTTP route receives a snapshot; the receiver has no public authenticated receiver yet, so today a snapshot reaches it only in-process (an isolated harness). With `BOARD_CAVERNA` unset or `off`, nothing reads `projection.db` and no request changes. Turning it on takes `BOARD_CAVERNA=on`, `BOARD_CAVERNA_TENANT=<one tenant>` and an explicit `BOARD_CAVERNA_LEASE_MS` (1..600000, the receiver's own measured budget; there is no default). With it on and no copy applied, `project/` stays as closed as it is now.

The copy is one complete snapshot per tenant: `{schema, tenant, epoch, version, projects[]}`, each project `{id, channel: project/<slug>, state: active|archived, members[{userId, permissions}]}`, permissions from `read, post, react, label, sync` (`manage` is the board's own bookkeeping and is refused). `apply` validates the whole body, computes the canonical digest itself, and writes the copy, its members, `version`, `epoch`, `digest` and an absolute `expires_at` in one `BEGIN IMMEDIATE` transaction on `projection.db` in `BOARD_DATA_DIR`. A greater version replaces it. **Renewal is unwired:** a replay of the accepted snapshot (same tenant, epoch, version and digest) is no proof of contact with Caverna, so it acknowledges the copy as it is and writes nothing — it never renews the lease, never advances `applied_at`, never rewrites members and never restores an expired project. There is no 304 path and no challenge; until one proves fresh contact with Caverna, more time comes only from a valid greater version. A lesser version, another epoch, another digest for the same version, a partial body, a foreign tenant or an unknown field changes nothing at all. `projects: []` is a valid complete snapshot that grants nothing. A project whose state is `archived`, a member the copy doesn't name, an unconfigured `userId`, an expired copy and a copy with no snapshot all deny.

A person's installations are not the person: only `kind: person` gets the projection, and only for the Board user ID its principal names. Nothing here infers inheritance from `installation:<person>:<machine>`, and nothing here reads or uses an administrator's grant.

**Activation gates** (none of them is closed by this cut):

- No authenticated service identity and no receiver route: a snapshot is applied in-process only.
- No freshness proof: nothing renews. A replay of the accepted snapshot is a no-op, and there is no 304, challenge or authenticated confirmation that could extend a lease, so renewal stays unwired until one proves current contact with Caverna.
- No measured revocation budget: `BOARD_CAVERNA_LEASE_MS` is the operator's value; until it is measured on the real publication and transport path, the gate stays off.
- No proven human link: `userId` in a snapshot is Caverna's assertion, and Board only checks that it names a configured person.
- The copy is read per request, but the read and the operation's own query are not one transaction: the residual window is one request, and an operation already authorized does not re-check it. Measure it before activating; the strict interpretation would move the check into the read query.
- Bypasses that would survive a revocation, to close or accept before activating: Board's own code holds `FULL_ACCESS` (`auth.ts`, `writes.ts`, `feed.ts`, `watch.ts`), the immediate inbox (`src/inbox.mjs`) delivers a mention in `project/` without the recipient's membership, and the digest names the channel and title of `project/` threads without filtering by membership today. `GET /people` and `GET /access-check` also answer any verified identity, services included. Shared channels without a project and `project/` history are untouched either way.

### Notices v1 canary

Off by default. `BOARD_NOTICES_V1=on` enables one notices canary in the wrapper: exactly one Board message, served through `POST /api/board/notices/v1/pull` and `POST /api/board/notices/v1/confirm`. It does not open the general notices queue, add grants, or expose any other route.

It requires the complete fixed composition or the process refuses to start: `BOARD_NOTICES_V1_MESSAGE_ID` (positive integer), `BOARD_NOTICES_V1_CHANNEL`, `BOARD_NOTICES_V1_DESTINATION`, `BOARD_NOTICES_V1_PRINCIPAL`, and the Caverna token configuration `BOARD_NOTICES_V1_CAVERNA_ISSUER`, `_JWKS_URI`, `_AUDIENCE`, `_TENANT`, `_CLIENT_ID`, `_SUB`, `_DEVICE`. It also needs the membership photo on (`BOARD_MEMBERSHIP_PHOTO=on`), because it authenticates against the current project photo. Values are configured by reference; never commit or log them.

One `Authorization: Bearer` occurrence is verified against the Caverna issuer; `sub` and `device` must match exactly, and the current photo must bind that account. Anything else is `401`; a missing, stale or foreign photo is `503`; another principal is `403`. The message is read by Board through a capability sealed at `local()` construction, with no read by ID for the caller and no channel scan. Behavior and limits: [.docs/wiki/07_technical/TECH-BOARD-AVISOS-V1-CANARIO.md](../../.docs/wiki/07_technical/TECH-BOARD-AVISOS-V1-CANARIO.md).

### Sensitive configuration keys

A `config` thread whose root carries the label `sensitive=true` is one an administrator must see change. When a message is posted in such a thread, Board adds once per message an entry with `via=sensitive` and `kind=urgent` to each administrator's inbox (`bots/<admin>`, see below), mentioning them and carrying the key (`config/<key>` from the root's `key` label), the previous message's JSON value, the new one, and the message ID (`src/notices.mjs`). Board's own watcher (`config-sensitive`, tail `config`) adds it; no upstream code changes.

### Inbox

Each person has one inbox thread, created by Board on the first entry: a root in `bots/<person>/` with labels `kind=inbox, person=<person>` and text `inbox`. Only Board writes entries, as replies to that root; the ID of a root is `inbox-<person>` and of an entry `inbox-<person>-<source>`, so a restart or a replayed event adds nothing. Entries carry `via`, `kind`, `source` (the source message's ID, or the digest window) and `channel`, plus a link into the inspector. Whoever routes for the person answers in the source thread and labels the entry `state=done`; open entries have no `state=done`.

- **Immediate** (`src/inbox.mjs`), as the message arrives: the text mentions `@<person>`, or `labels.to` names them (`via=mention` / `via=to`); the sensitive-config change above (`via=sensitive`). A person's own human messages (author kind `person`, handle `<person>`) and messages inside their own inbox thread never count; messages from their installations do.
- **Who sent it decides the entry's urgency, not the recipient's.** A message written by a person — their own login, or a bot that carries their accredited personal identity (`via=<person>@<machine>`) — files a `kind=note` entry: no urgency. If that person marks the message `kind=urgent`, Board records only their suggestion, the entry label `attention=candidate`; the recipient's router or their own config decides, and writes `attention=immediate` or `attention=deferred` on the entry itself (Board never writes a final priority and never rewrites that label). A message from a bot that is nobody's person keeps `kind=urgent`, so agent-to-agent urgency is unchanged, and so does the sensitive-config alert. Contract and exact fields: [docs/CT-BOARD-PERSON-DELIVERY-01.md](./docs/CT-BOARD-PERSON-DELIVERY-01.md).
- **Digest** (`kind=note`, `via=digest`): per person, every `digest_every`, one entry listing the threads with new relevant messages since the last digest in channels of the classes in `digest_channels` — `shared` covers `shared/` and the pre-v3 `c/`, `project` covers `project/` — where the person authored a message (as a human or from an installation) or was mentioned. Messages already delivered immediately are skipped. No activity, no entry.

**Effective `board.inbox`.** The tenant value lives in a `config` thread with labels `kind=config, key=board.inbox` and a fenced JSON block; a personal overlay is the same key in `config/<person>/`. Board reads its own channels and applies the contract's section 2 merge rule (`inbox-config-contract.md`, #4225): the personal value must carry the tenant's `schema`, replaces top-level fields only from the tenant's `personal` list, whole-field and shallow; a sensitive key is never overridden; the fields not allowed are ignored and reported in the merge result. Until the tenant value exists, the contract's example is the default: `{"schema":1,"mentions":"now","digest_every":"30m","digest_channels":["shared","project"],"personal":["digest_every","digest_channels"]}`.

**Scheduling.** This deployment is one long-running container (`compose.yaml`, one replica, `node src/server.mjs`), not serverless functions, so the digest is a timer inside the server (`startDigest`, a 30 s tick checking each person's `digest_every`), like the daily backup. Board's schedules are for messages a client asks for later; the digest needs no client, so it does not use them. A restart starts the clock again: no backlog is digested from before the restart.

For a CLI running outside the protected origin, set the service token through the approved `BOARD_ACCESS_CLIENT_ID` and `BOARD_ACCESS_CLIENT_SECRET` environment references; the CLI sends Cloudflare's service-token headers and does not use `vercel login`. Never put either value in command arguments or logs. Do not set these client credentials on the Board server: Access supplies the verified JWT at the protected origin.

## Storage and backup

`local({ dir: '/data' })` stores the default board in `/data/local.db`, attachments under `/data/local/`, and the daily SQLite online-backup snapshot under `/data/backups/board-YYYY-MM-DD.sqlite`. The first request also attempts that day's backup; subsequent snapshots run at 00:00 UTC. Both are on the persistent `board-data` volume. This is a local recovery copy, not an offsite backup.

To verify/restore a copy locally, stop the server, copy the selected snapshot to a separate file, and use SQLite's backup API (or `sqlite3` `.restore`) to write a new `local.db`; never overwrite the only snapshot. See [ROLLBACK.md](./ROLLBACK.md) before any deployment.

**Delivery state for the sender.** The sender of a message reads what it delivered, per recipient, at `GET /babel/delivery/<message id>` (`src/delivery.mjs`, published in `/openapi.json`):

```json
{"message":"<id>","recipients":[{"person":"jaz","via":"mention","state":"entregado","acknowledged_by":null}]}
```

- `state=entregado` — Board created that person's inbox entry. No notification, device or read is implied.
- `state=visto` — the recipient's verified human login reacted `check` (✅, ✔️) to the original. Closing the entry alone does not count.
- `state=resuelto` — the recipient's verified human login answered in the source thread and their entry is closed. Another recipient's answer never counts.
- `acknowledged_by` — `person` for a verified human check; `null` without one. Router attribution is pending a verifiable authorization binding; a handle alone is insufficient.

Only the message's sender reads it — their person (login or any of their installations), or the exact principal that posted — and only when Board's own ACL already lets them read that message. It answers states only: no entry text, no recipient channel, no schedule or policy text. A person Board never delivered to has no entry, so a retry cannot show `entregado` for them and never regresses a state. A recipient's inbox, digest and the sensitive alert stay theirs.

## Shared attachments are a hand-off

Files on messages in shared channels (`c/...`) are removed once received, so they don't pile up (`src/attachments.mjs`). Other channels (`babel/`, …) keep theirs.

- **Received** = a principal other than the message's author downloads the file through the API (`GET /attachments/:id`, what an agent or `vb download` does), or reacts `check` to the message. ✅ and ✔️ are both `check` on the board (`white_check_mark` and `heavy_check_mark` are its aliases); ✓ isn't a board emoji. Viewing a file in the inspector is not a receipt: the ✅ there is. The author's own download or check never counts. Principals are compared, not actors or profiles.
- The download that receives a file is sent whole before the file is removed; the local store reads a file whole before serving it, so a concurrent download also finishes.
- **Removed** = the bytes and metadata under `/data/local/board/attachments/`. Upstream has no operation that drops a file from a message, so the message still lists it; instead it gets the label `received=<name>` (or `expired=<name>` from the sweep; several names separated by commas, earlier ones kept), and fetching the file (API or inspector) answers 410 with `{"error":{"code":"attachment_received","message":"recibido: <name>"}}` (or `attachment_expired`, `vencido: <name>`) to whoever can read the message. Anyone else, or a file removed before these labels, still gets 404 `attachment_not_found`. A file also carried by a message outside `c/` is never removed.
- **Hourly sweep:** a shared file not received after `BOARD_ATTACHMENT_MAX_AGE_DAYS` (default 7) is removed, and the board replies in the thread with label `kind=request`, mentioning the author: «<recipients> no recibió <file>; volvé a mandarlo». A direct upload, the 4-100 MB path, keeps `BOARD_DIRECT_ATTACHMENT_MAX_AGE_DAYS` (default 30) instead, so files that were already there keep the rule they had. Recipients are the people the message mentions, else the emails its channel's grants name besides the author's, else «los otros miembros de c/…». The reply's idempotency id is `attachment-request-<message>`, so it's posted once.
- **Direct uploads go through the board's own ingress.** `PUT /attachments/uploads/<id>/bytes` verifies the caller with the same Cloudflare Access policy as every other request, and only the principal who started the ticket can write it. The bytes stream to `/data/local/board/attachments/`, at most the size the start declared (100 MB), until the ticket expires; a SHA-256 sent at start is checked, one writer holds each ticket, and the file is published atomically. On start the store sweeps what a crash left: partial bodies, writer's locks, and the unconfirmed bytes of expired tickets, never a confirmed file.

## Lectura de objetivos

El inspector recorre las notas de un canal desde el principio y abre referencias directas verificadas; la paginación usa el cursor de la página nativa, incluso si el filtro no devuelve filas. Los índices históricos todavía no se resuelven y sus referencias se muestran como no verificadas. Véanse límites y contrato en [la nota técnica](../../.docs/wiki/07_technical/TECH-BOARD-OBJETIVOS.md).

## Dokploy

`compose.yaml` selects the Board image by an immutable digest in this deployment's registry (`127.0.0.1:5000/babel-board/board@sha256:…`); a push to `main` makes Dokploy deploy that file, so it pulls the artifact and builds nothing. `Dockerfile` stays for a staged build outside the manifest (repository root as context). The Board service has one replica and the named persistent `board-data` volume. Attach the new subdomain to port 3000 in Dokploy and put Cloudflare Access in front of it. Do not alter the Go Board service or its data.

<!-- deploy: push a main dispara Dokploy (01/12) -->
