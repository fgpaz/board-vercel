# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. Do not use Dokploy's generic redeploy as the rollback: for this compose it rebuilds from the git checkout, and Dokploy has no rollback-by-image for it. The rollback target is the previous image, selected by its digest through `main`'s release manifest (below).
2. Keep the persistent `board-data` volume attached. Do not remove or reinitialize it.
3. For an identity or storage migration, **never restore only local.db**. A daily snapshot omits attachments, receipts, authority and retry journals. Keep a verified, detached copy of the whole volume before migration, plus a separate working copy. If the new process has written anything, stop cleanly, preserve that entire state separately and reconcile accepted effects and revocations before reverting. Do not roll back consent or replay uncertain sends. Without continuity evidence, keep ingress closed.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored digest/commit and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.

## Single cut: stop and prove a cold volume

Board owns the integration freeze, release manifest and decision to resume. Infra owns the named operator turn, storage and checks on Dokploy. Confirm the old and new images are retrievable by digest, verify the matched Apps return, and name a witness and a second communications path before announcing the window. Historical digests below are examples, not current targets.

1. Drain requests, claims and automation. Freeze pushes, manual deploy/redeploy, schedules and retries. Check Dokploy deployment history and queue by Compose ID under that exclusion, including delayed work. Recheck immediately before stopping; an empty queue alone is not exclusion.
2. Verify the effective image, mount, single writer, available space and permissions. Send SIGTERM to that exact instance, allow bounded drain without forced kill. Abort on restart, timeout, errors, changed writer or remaining SQLite journals. Never delete journals to force a pass. A zero exit does not prove clean closure.
3. Compare original to master, then master to working volume, without exporting data. Require the same full file tree, hashes, ownership, modes and timestamps, no links, and immutable SQLite integrity checks. Same-disk copies do not cover host loss. Use only the working volume in rehearsal.
4. Preserve the master and any later writes until Board accepts both application recovery and the consumer return. Reject mixed versions and require fresh confirmation of live authority. No Pi activation is part of this cut.

## The release manifest selects an image by digest

`compose.yaml` no longer builds: the `board` service pins its image by digest, and Dokploy's single automatic deployment for this repository (a push to `main`) composes that file, so it pulls the artifact instead of building it. `apps/babel-board/Dockerfile` stays for a staged build outside the manifest (repository root as context). Keep these things apart and record each one:

| What | Value |
|---|---|
| Build source | `fab68b4b1b8c6b0e8e2c4377e6cd6c91b2ab31e5` — Board 0.89.0, private reader and canary off by default |
| Release config | Commit de `main` que fija el digest en `compose.yaml` |
| Image (candidate) | Use `services.board.image` in `compose.yaml` only after the registry receipt matches it and it differs from the previous image. Otherwise stop. |
| Previous image | `127.0.0.1:5000/babel-board/board@sha256:b4463ac8151a70a35ceca57276ca118bb491afe18753c2122a39aa5a181f5512` (release `cbe4852f`) |

Never write a digest no read produced: it comes from the publish step (`@sha256:` printed by the push) or an immutable read of the same reference, never from a tag, a default, `latest` or a local Docker image ID. A proposal or an earlier note is not proof of the immutable digest.

## Recovering the previous image: the one confirmed lane

Both images use 0.89.0. Do not use the historical 0.57 snapshot. If the candidate has accepted writes, stop admission, preserve the complete written volume separately and reconcile accepted effects and revocations with the storage owner before restoring anything. Never discard later writes or retry an uncertain operation. Before reopening, restore only this window's verified full cold copy with the previous configuration. Then change the pinned digest in `main`'s `apps/babel-board/compose.yaml` to the previous image and let the automatic deployment run once:

```yaml
services:
  board:
    image: 127.0.0.1:5000/babel-board/board@sha256:b4463ac8151a70a35ceca57276ca118bb491afe18753c2122a39aa5a181f5512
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
