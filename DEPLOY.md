# Deploy and operate

The app is packaged as a Worker with static assets. The Vite `dist/` build also works as a Pages frontend. A standalone Pages upload would still need the Worker and same-origin API routing. Cloudflare runs the cron on the Worker. [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Verify locally

```sh
npm ci
npm run format:check
npm run typecheck
npm test
npm run build
npx wrangler deploy --dry-run
```

## First deployment

Complete [Setup](SETUP.md) first and deploy only when authorized. Verify that `CINEPLEX_PROVIDER` is `"cineplex"` in `wrangler.toml` for a live deployment.

```sh
npx wrangler whoami
npx wrangler d1 migrations list DB --remote
npx wrangler d1 migrations apply DB --remote
```

Create an ignored secret file with restricted permissions:

```sh
cp .dev.vars.example .env.production-secrets
chmod 600 .env.production-secrets
```

Open the file in your local editor. Set `ADMIN_PASSWORD`, `SESSION_SECRET`, `NTFY_TOPIC`, and `BROWSERLESS_TOKEN`. Remove the `CINEPLEX_PROVIDER` and `LOCAL_HTTP_SESSION` lines and the local sign-in comment. The production provider is already set in `wrangler.toml`. Then deploy:

```sh
npm run deploy -- --secrets-file .env.production-secrets
```

Remove the local production secret file after successful deployment if you have the values in your password manager. Rotating individual secrets later uses `npx wrangler secret put SECRET_NAME`, which prompts for the value and immediately deploys a new Worker version. [Cloudflare Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

Open the HTTPS URL Wrangler prints. Check `/api/health`, sign in, open **New tracker**, and select **Refresh catalog**. Configure a tracker for a known screening. Use **Run now** from its details and confirm the showtime, seat-map state, and check history. Send a test notification from the tracker form. Verify that a subsequent scheduled check appears without pressing **Run now**.

## Updates and rollback

1. Record the currently deployed Worker version and a D1 bookmark.

   ```sh
   npx wrangler deployments list
   npx wrangler d1 time-travel info DB
   ```

2. Verify locally, apply additive migrations, then deploy. Use numbered migrations for schema changes.

   ```sh
   npm test
   npx wrangler d1 migrations apply DB --remote
   npm run deploy
   ```

3. If the current schema is compatible with the previous version, roll back the Worker with `npx wrangler rollback VERSION_ID`. D1 schema and data are independent of Worker versions.
4. If a database restore is required, pause checks first and review the bookmark carefully. The restore overwrites the database and can discard writes made since the bookmark. Run `npx wrangler d1 time-travel restore DB --bookmark=BOOKMARK` only after deciding to restore, then verify the matching Worker version. [Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) · [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## Shut down

Pause or delete trackers in the dashboard. To retain the app with scheduling disabled, set `crons = []` in `wrangler.toml` and deploy that change. To remove the app and its data entirely, optionally export D1 first, then delete the Worker before deleting its database.

```sh
npx wrangler d1 export DB --remote --output seatbeacon-backup.sql
npx wrangler delete --name seatbeacon-to
npx wrangler d1 delete seatbeacon-to
```

The export contains private tracker data. Store it securely or delete it when done. Revoke the dedicated Browserless token and unsubscribe from the ntfy topic. Remove local secrets, Wrangler state, diagnostics, and any backups you no longer want. [Wrangler D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/)
