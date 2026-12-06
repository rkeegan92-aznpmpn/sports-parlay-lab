# Install Sports Parlay Lab on Android

This Next.js app includes a web app manifest, app icon, and standalone display settings for Android home-screen installation.

## Prerequisite: persistent hosting
A forwarded-port preview depends on its host staying available. The hosted app needs a Node 22 service, a persistent volume for SQLite, and a stable HTTPS origin. Railway's Free plan includes a persistent volume and HTTPS subdomain, with a small monthly usage allowance. The service can sleep or stop when it reaches that allowance. [Railway Free plan](https://docs.railway.com/pricing/free-plan)

The Railway configuration builds with `npm ci --include=dev && npm run build` and gates the rollout on `/api/health`. It starts the app in cache-only mode with settlement-only collection and persistent storage required. Next uses the port supplied in `PORT`. Mount the volume at `/data`, set `DB_PATH=/data/parlay.db` and `REQUIRE_PERSISTENT_DB=1`, and use one replica. Restore the existing database from a consistent SQLite backup before opening the new deployment to writes. Keep the source database and its credentials in place through verification.

Set `PARLAY_CACHE_ONLY=1`, use the exact HTTPS origin for `PARLAY_PUBLIC_ORIGIN`, and store the existing administrator password and provider keys in the host's private environment. The developer tunnel's loopback rewrite settings belong to the local preview. Standard hosted HTTPS uses the configured public origin directly.

## Install
1. Open the deployed HTTPS URL in Chrome on your Samsung phone.
2. Open Chrome's menu and select **Install app** (or **Add to Home screen**, depending on Chrome's installability assessment).
3. Launch **Sports Parlay Lab** from the home screen. It opens the Sports dashboard.

## Verification
- Check that `/manifest.webmanifest` responds and the browser loads the 192px, 512px, and maskable PNG icons.
- Verify standalone launch, mobile layouts, API calls, and app refresh on Android.
- Check that app installation is offered in Chrome on the deployed HTTPS origin.
- Do not cache betting odds, API responses, or authenticated pages offline; odds and injuries require current network data.
- Do not claim the app is deployed or installable until verified on the real HTTPS deployment.
