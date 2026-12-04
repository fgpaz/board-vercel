# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. In Dokploy, redeploy the last known-good image/commit recorded for this service; do not rebuild the failing revision as the rollback target. The release manifest no longer builds, so the rollback target is the previous image by digest, selected with the overlay below.
2. Keep the persistent `board-data` volume attached. Do not remove or reinitialize it.
3. If the new process has written incompatible or corrupt SQLite state, stop the service, copy the current volume aside, restore the latest verified `board-YYYY-MM-DD.sqlite` from `/data/backups/` as `/data/local.db`, and restart the previous image. Never overwrite the only backup; retain a copy of the pre-restore volume.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored commit/image and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.

## The release manifest selects an image by digest

`compose.yaml` no longer builds: the `board` service pins its image by digest, and Dokploy's single automatic deployment for this repository (a push to `main`) composes that file, so it pulls the artifact instead of building it. `apps/babel-board/Dockerfile` stays for a staged build outside the manifest (repository root as context). Keep these three things apart and record each one:

| What | Value |
|---|---|
| Build source | `d37d2e8f8bfca7cd7877b43d5c62b20145f2ba1e` — the commit the candidate image was built from |
| Release config | The commit in `main` that writes the digest below into `compose.yaml`; record its SHA when it is integrated |
| Image (candidate) | `127.0.0.1:5000/babel-board/board@sha256:abfe3fbf261b468565623768630d1ac497e63765c5c3c82778ff532277de3e5f` |
| Previous image | `127.0.0.1:5000/babel-board/board@sha256:fc2a535f1225df119c44c80cce228d2f213bb724f0437dd76bc9b5664c1d4c39`, built from `cfa22f641618fba9ca08552158d36c6d34000ff2` |

Never write a digest no read produced: it comes from the publish step (`@sha256:` printed by the push) or an immutable read of the same reference, never from a tag, a default, `latest` or a local Docker image ID. A proposal or an earlier note is not proof of the immutable digest.

## Recovering the previous image (operator-run, `compose.digest.yaml`)

`compose.digest.yaml` replaces only `compose.yaml`'s `image` with `BOARD_IMAGE`, for selecting the previous artifact during an authorized recovery. Nothing loads it on its own. It needs Compose 2.24.4 or newer only if the base file ever gains a `build` again; today it has none.

1. Validate the reference before Compose sees it, from the repository root:

   ```sh
   export BOARD_IMAGE='127.0.0.1:5000/babel-board/board@sha256:fc2a535f1225df119c44c80cce228d2f213bb724f0437dd76bc9b5664c1d4c39'
   reference='^127\.0\.0\.1:5000/babel-board/board@sha256:[0-9a-f]{64}$'
   [[ $BOARD_IMAGE =~ $reference ]] || { echo 'BOARD_IMAGE is not a full digest reference' >&2; exit 1; }
   ```

2. Run it with the deployment's environment as it is, and leave `BOARD_CAVERNA` unset or `off`:

   ```sh
   docker compose \
     --env-file <the deployment's env file> \
     -f apps/babel-board/compose.yaml \
     -f apps/babel-board/compose.digest.yaml \
     up -d --no-build
   ```

   This is pull-and-run: no build, no tag, no parallel service. The service name `board`, the published `127.0.0.1:18164`, the environment binding references, the healthcheck, the restart policy, the replica count and the external `babel-board-node-data` volume stay the base file's.
3. Verify `/healthz` on the pinned container and the inspector/API through Cloudflare Access, and record the digest beside the previous one.

**One writer.** Do not run this while the automatic deployment of the same service is running or about to start, and do not leave both paths claiming the service. The automatic deployment follows `main`'s `compose.yaml`; switching it to another digest is a commit to that file, not this overlay. Do not disable `autoDeploy` or edit its configuration to compensate.
