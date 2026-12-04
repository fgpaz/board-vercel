# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. In Dokploy, redeploy the last known-good image/commit recorded for this service; do not rebuild the failing revision as the rollback target. For the previous Board artifact as an image, use the pinned-digest overlay below instead of a rebuild.
2. Keep the persistent `board-data` volume attached. Do not remove or reinitialize it.
3. If the new process has written incompatible or corrupt SQLite state, stop the service, copy the current volume aside, restore the latest verified `board-YYYY-MM-DD.sqlite` from `/data/backups/` as `/data/local.db`, and restart the previous image. Never overwrite the only backup; retain a copy of the pre-restore volume.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored commit/image and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.

## Pinned image by digest (operator-run, inactive)

`compose.digest.yaml` runs one Board image by its full OCI digest instead of building it. It is an overlay on `compose.yaml`, not the deployment's manifest: nothing loads it on its own, and it changes nothing about the automatic deployment. Use it for a candidate artifact or for the previous one, with the same file and another digest — never a tag, a default, `latest`, or an ID derived from a local Docker image.

1. Take the digest from the step that published the image: the `@sha256:` reference that push printed, or an immutable read of that same reference. Do not write a digest you have not read, and do not recompute one from a tag. A proposal or an earlier note is not proof of the immutable digest.
2. Validate the reference before Compose sees it. Run from the repository root, with Compose 2.24.4 or newer (older versions refuse `!reset` rather than rebuilding):

   ```sh
   export BOARD_IMAGE='127.0.0.1:5000/babel-board/board@sha256:<64 lowercase hex>'
   reference='^127\.0\.0\.1:5000/babel-board/board@sha256:[0-9a-f]{64}$'
   [[ $BOARD_IMAGE =~ $reference ]] || { echo 'BOARD_IMAGE is not a full digest reference' >&2; exit 1; }
   ```

3. Run it with the deployment's environment as it is, and leave `BOARD_CAVERNA` unset or `off`:

   ```sh
   docker compose \
     --env-file <the deployment's env file> \
     -f apps/babel-board/compose.yaml \
     -f apps/babel-board/compose.digest.yaml \
     up -d --no-build
   ```

   `--no-build` and the overlay's removed `build` both keep this pull-and-run: no build, no tag, no parallel service. The service name `board`, the published `127.0.0.1:18164`, the environment binding references, the healthcheck, the restart policy, the replica count and the external `babel-board-node-data` volume stay the base file's.
4. Verify `/healthz` on the pinned container and the inspector/API through Cloudflare Access, and record the digest beside the previous one.

**Coexistence with the automatic deployment.** One writer at a time: do not run this while an automatic build or deploy of the same service is running or about to start, and do not leave both paths claiming the service. This overlay does not change which compose manifest Dokploy's automatic deployment uses, and it does not disable `autoDeploy` or edit its configuration; Dokploy keeps building and publishing as it does today. A single pinned deployment — the automatic path selecting by digest as well — remains a cutover prerequisite that this cut does not close: it needs the deployment's own manifest to pin the image and the hand-over of build/publish ownership in one coordinated change.
