# Rollback: Babel Board on Dokploy

This procedure applies only to the new Node Board service. Do not stop or modify the Go Board, its data, or its SSH tunnel.

1. In Dokploy, redeploy the last known-good image/commit recorded for this service; do not rebuild the failing revision as the rollback target.
2. Keep the persistent `board-data` volume attached. Do not remove or reinitialize it.
3. If the new process has written incompatible or corrupt SQLite state, stop the service, copy the current volume aside, restore the latest verified `board-YYYY-MM-DD.sqlite` from `/data/backups/` as `/data/local.db`, and restart the previous image. Never overwrite the only backup; retain a copy of the pre-restore volume.
4. Verify the previous revision's `/healthz` returns 200 and check the inspector/API through Cloudflare Access. Record the restored commit/image and backup filename before attempting another rollout.

Before deployment, capture the current Dokploy revision and confirm the scheduled backup file is present and readable. Deployment remains blocked until the Access application, public URL, and credentials have been configured by reference.
