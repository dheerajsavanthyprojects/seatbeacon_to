# Setup

## Cloudflare and D1

1. Install Node.js 24 or newer. From this directory, run `npm ci`.
2. Sign in to Cloudflare from your terminal. Complete the browser sign-in yourself.

   ```sh
   npx wrangler login
   npx wrangler whoami
   ```

3. Create the database when you are ready to provision Cloudflare resources.

   ```sh
   npx wrangler d1 create seatbeacon-to
   ```

4. Copy the returned `database_id` into the `[[d1_databases]]` block of `wrangler.toml`, replacing the existing database UUID. Keep the binding name `DB`.
5. Follow [Deploy](DEPLOY.md) when ready to migrate and deploy. Local testing uses the repository's placeholder DB ID and does not require Cloudflare sign-in. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## Browserless

1. Sign in to the [Browserless dashboard](https://dashboard.browserless.io/) and get an API token. Keep the token in your password manager or Cloudflare secret storage.
2. Set `BROWSERLESS_TOKEN` for live mode. For a local live check, change `CINEPLEX_PROVIDER` to `cineplex` in `.dev.vars`, add the token, and restart the Worker. Mock screenings use synthetic data.
3. The Worker uses the hosted US West endpoint and caps fallback attempts at eight per UTC day by default. Each resource has a separate 15-minute minimum interval. Check the Browserless account's usage and plan limits before increasing the cap. Set `BROWSERLESS_DAILY_LIMIT = "0"` to disable fallback. [Browserless REST endpoints](https://docs.browserless.io/rest-apis/intro)

Cineplex's public theatre catalog can load over direct HTTP even when its showtime panel requires JavaScript. Browserless opens the public panel and, when necessary, chooses the day. It observes showtime data requested by the page and uses a rendered public seat preview only when the direct seat data is insufficient.

## ntfy on your phone

1. Install the [ntfy app](https://ntfy.sh/).
2. Generate a long, random topic name using letters, digits, hyphens, or underscores. Public ntfy.sh topics can be read by anyone who knows their name. Keep the topic private.
3. Use **Subscribe to topic** in the phone app and enter the same topic for the default `https://ntfy.sh` server. Permit phone notifications.
4. Set the topic as the Worker secret `NTFY_TOPIC`. A tracker can override the default in its form.
5. Use **Send test notification** from the tracker form and check your phone. With the mock Worker, set `NTFY_TOPIC` and `NTFY_TEST_DELIVERY=true` in `.dev.vars`, then restart Wrangler to enable real delivery from that button. Mock tracker checks still simulate alerts. [ntfy JSON publishing and click actions](https://docs.ntfy.sh/publish/)

## Secrets

Enter values locally or in Cloudflare's secret storage. Keep them out of source control and chat.

| Name                | Value                                                                              |
| ------------------- | ---------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD`    | A strong, unique password for the single account                                   |
| `SESSION_SECRET`    | At least 32 random characters, generated independently of the password             |
| `NTFY_TOPIC`        | The private random topic your phone subscribes to                                  |
| `BROWSERLESS_TOKEN` | The Browserless account's REST token. Leave it empty to disable rendered fallback. |

Keep `SESSION_SECRET` somewhere recoverable. Rotating it signs out existing sessions and makes previously saved custom topic values unreadable. Open each affected tracker and re-enter its override after rotating.

## Check and scoring settings

The plain Worker variables in `wrangler.toml` control the Browserless daily limit, notification cooldown, and minimum score improvement. The defaults are 8 fallback attempts per UTC day, 30 minutes between alerts for the same screening and topic, and a 12-point improvement.

Set the optional Worker variable `SEAT_THRESHOLDS` to a JSON string to override any scoring defaults:

```json
{
  "centre": [0.3, 0.7],
  "middle": [0.4, 0.7],
  "back": [0.6, 0.9],
  "frontEnd": 0.3,
  "outer": 0.15,
  "rowZones": [0.3333, 0.6667],
  "allowRecliners": false
}
```

Distances are normalized from 0 to 1. Tracker date ranges can span up to 31 days. Automatic expiry takes effect after the selected Toronto calendar day or the end of the watch window, whichever comes first. Screenings stop being checked at their scheduled start time.
