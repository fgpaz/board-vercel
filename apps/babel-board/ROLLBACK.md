# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. Do not use Dokploy's generic redeploy as the rollback: for this compose it rebuilds from the git checkout, and Dokploy has no rollback-by-image for it. The rollback target is the previous image, selected by its digest through `main`'s release manifest (below).
2. Keep the persistent `board-data` volume attached. Do not remove or reinitialize it.
3. If the new process has written incompatible or corrupt SQLite state, stop the service, copy the current volume aside, restore the latest verified `board-YYYY-MM-DD.sqlite` from `/data/backups/` as `/data/local.db`, and start the previous image. Never overwrite the only backup; retain a copy of the pre-restore volume.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored digest/commit and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.

## The release manifest selects an image by digest

`compose.yaml` no longer builds: the `board` service pins its image by digest, and Dokploy's single automatic deployment for this repository (a push to `main`) composes that file, so it pulls the artifact instead of building it. `apps/babel-board/Dockerfile` stays for a staged build outside the manifest (repository root as context). Keep these things apart and record each one:

| What | Value |
|---|---|
| Build source | `d37d2e8f8bfca7cd7877b43d5c62b20145f2ba1e` — the commit the candidate image was built from |
| Release config | The commit in `main` that writes the digest below into `compose.yaml`; record its SHA when it is integrated |
| Image (candidate) | `127.0.0.1:5000/babel-board/board@sha256:abfe3fbf261b468565623768630d1ac497e63765c5c3c82778ff532277de3e5f` |
| Previous image | `127.0.0.1:5000/babel-board/board@sha256:fc2a535f1225df119c44c80cce228d2f213bb724f0437dd76bc9b5664c1d4c39`, built from `cfa22f641618fba9ca08552158d36c6d34000ff2` |

Never write a digest no read produced: it comes from the publish step (`@sha256:` printed by the push) or an immutable read of the same reference, never from a tag, a default, `latest` or a local Docker image ID. A proposal or an earlier note is not proof of the immutable digest.

## Recovering the previous image: the one confirmed lane

Change the pinned digest in `main`'s `apps/babel-board/compose.yaml` to the previous image and let the automatic deployment run once:

```yaml
services:
  board:
    image: 127.0.0.1:5000/babel-board/board@sha256:fc2a535f1225df119c44c80cce228d2f213bb724f0437dd76bc9b5664c1d4c39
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
