# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. Do not use Dokploy's generic redeploy as the rollback: it does not select the previous immutable image. The rollback target is the previous image, selected by its digest through `main`'s release manifest (below).
2. Keep the persistent `babel-board-node-data` volume attached. Do not remove or reinitialize it.
3. For an identity or storage migration, **never restore only local.db**. A daily snapshot omits attachments, receipts, authority and retry journals. Keep a verified, detached copy of the whole volume before migration, plus a separate working copy. If the new process has written anything, stop cleanly, preserve that entire state separately and reconcile accepted effects and revocations before reverting. Do not roll back consent or replay uncertain sends. Without continuity evidence, keep ingress closed.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored digest/commit and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.

## Single cut: stop and prove a cold volume

Board owns the integration freeze, release manifest and decision to resume. Infra owns the named operator turn, storage and checks on Dokploy. Confirm the old and new images are retrievable by digest, verify the matched Apps return, and name a witness and a second communications path before announcing the window. Use the previous digest recorded below.

1. Drain requests, claims and automation. Freeze pushes, manual deploy/redeploy, schedules and retries. Check Dokploy deployment history and queue by Compose ID under that exclusion, including delayed work. Recheck immediately before stopping; an empty queue alone is not exclusion.
For the #71976/79214 release there is no schema change: no new copy and no forced stop are authorized or needed; announce, wait for Infra's start, and return by image to the previous digest on the existing volume. Steps 2 to 4 below are the record of the PR76 cut.
2. For PR76 only (#71935/78641, #78677), wait for Infra's start and T3 acknowledgements of the write freeze. Verify the effective image, mount, single writer, available space and permissions. Infra's independent local unit stops only the outgoing b4463ac8 instance with a 120 s deadline. Forced stop after that deadline is authorized only for this exit. Require stopped state, no OOM, no restart or other writer; exit 137 is acceptable only in that case. Do not require all proxy connections to disappear.
3. Make one cold copy of the complete volume on the host, including SQLite journals and WAL. Never remove journals. Verify the file manifest, hashes and read-only integrity checks for both databases on the copy. Same-disk copies do not cover host loss. Do not merge until Infra confirms success over T3.
4. If verification fails, do not merge or repeat the copy. Infra resumes the previous container on the existing volume after confirming no other writer. Preserve all accepted writes. Neither Pi nor the C5 reader is activated by this release.

## The release manifest selects an image by digest

`compose.yaml` no longer builds: the `board` service pins its image by digest, and Dokploy's single automatic deployment for this repository (a push to `main`) composes that file, so it pulls the artifact instead of building it. `apps/babel-board/Dockerfile` stays for a staged build outside the manifest (repository root as context). Keep these things apart and record each one:

| What | Value |
|---|---|
| Build source | `b0497d1e387128c99dde94a1b2e54c94ea3f6c32` — Board 0.89.0, HTTP `idempotencyKey` honoured |
| Release config | Commit de `main` que fija el digest en `compose.yaml` |
| Image (candidate) | Use `services.board.image` in `compose.yaml` only after the registry receipt matches it and it differs from the previous image. Otherwise stop. |
| Previous image | `127.0.0.1:5000/babel-board/board@sha256:d0bb7391d7326f380edf7bf22a5cdf49ff7dd29023a0d70b6a7a82cfb4a9d4ad` (release `5b15b7f2`) |

Never write a digest no read produced: it comes from the publish step (`@sha256:` printed by the push) or an immutable read of the same reference, never from a tag, a default, `latest` or a local Docker image ID. A proposal or an earlier note is not proof of the immutable digest.

## Recovering the previous image: the one confirmed lane

Both images use 0.89.0 with the same storage format. If rollback is needed after promotion, freeze writes, stop only the candidate and preserve the current compatible volume. Reuse it with the previous configuration. Do not restore over later writes or use the historical 0.57 snapshot. If recovery from backup is needed, keep admission closed pending reconciliation of accepted effects and revocations with the storage owner. Never retry an uncertain operation. To return to the previous image, change the pinned digest in `main`'s `apps/babel-board/compose.yaml` to the previous image and let the automatic deployment run once:

```yaml
services:
  board:
    image: 127.0.0.1:5000/babel-board/board@sha256:d0bb7391d7326f380edf7bf22a5cdf49ff7dd29023a0d70b6a7a82cfb4a9d4ad
```

This is the only lane confirmed for this deployment. A push to `main` composes this exact file, so the same Compose project, its `dokploy.*` deployment labels, the checkpoint Dokploy keeps and the external `babel-board-node-data` volume all stay as they are; nothing builds, no tag is involved and no parallel service appears. One writer: no other push, manual deploy or container change while it runs. Record the previous digest before the change and the new one after it; both stay in the registry by digest.

A new digest for the previous code needs its own publish and its own read before it is written here: this rollback selects an artifact that already exists, it does not rebuild one.

## `compose.digest.yaml`: diagnosis, not the recovery lane

`compose.digest.yaml` replaces only `compose.yaml`'s `image` with `BOARD_IMAGE`. It is **not** the operational recovery path for this deployment: a manual `docker compose` run — even with the right project name, both files and `-p` — puts the container under a Compose invocation that is not Dokploy's, and it does not carry the `dokploy.*` labels Dokploy wrote into its own checkout manifest, so Dokploy would no longer track or own what runs. Do not use it against the live service.

If it is used at all, it is on an isolated host for diagnosis, and it requires all of the following; anything less is refused:

1. The Compose project name is the one Dokploy already uses — `compose-parse-optical-microchip-aep3co` — passed explicitly with `-p`. It is never left to the default (`babel-board`, from the directory) and never run with the overlay alone: both files are always given.
2. That name is checked against the running service, read-only, before Compose is invoked:

   ```sh
   compose_project='compose-parse-optical-microchip-aep3co'
   running_project=$(docker inspect \
     --format '{{index .Config.Labels "com.docker.compose.project"}}' \
     compose-parse-optical-microchip-aep3co-board-1)
   [ "$running_project" = "$compose_project" ] || {
     echo "the running Compose project is '$running_project', not '$compose_project'" >&2; exit 1; }
   ```

3. The digest reference is validated first, in POSIX `sh`:

   ```sh
   BOARD_IMAGE='127.0.0.1:5000/babel-board/board@sha256:<64 lowercase hex>'
   printf '%s\n' "$BOARD_IMAGE" \
     | grep -Eq '^127\.0\.0\.1:5000/babel-board/board@sha256:[0-9a-f]{64}$' \
     || { echo 'BOARD_IMAGE is not a full digest reference' >&2; exit 1; }
   export BOARD_IMAGE
   ```

4. Then, with the deployment's environment as it is and `BOARD_CAVERNA` unset or `off`:

   ```sh
   docker compose -p "$compose_project" \
     --env-file <the deployment's env file> \
     -f apps/babel-board/compose.yaml \
     -f apps/babel-board/compose.digest.yaml \
     up -d --no-build
   ```

   Pull-and-run: no build, no tag, no parallel service. The service name `board`, the published `127.0.0.1:18164`, the environment binding references, the healthcheck, the restart policy, the replica count and the external `babel-board-node-data` volume stay the base file's.

5. `/healthz` on the pinned container and the inspector/API through Cloudflare Access are checked, and the digest is recorded beside the previous one.

Do not disable `autoDeploy` or edit its configuration to compensate for a manual run.
