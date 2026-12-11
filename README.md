# SeatBeacon TO

SeatBeacon TO is a private, single-user monitor for Toronto Cineplex showtimes and adjacent seats. It sends an ntfy phone alert when a qualifying seat group opens up or the quality score materially improves. You complete any booking yourself in Cineplex. SeatBeacon TO is an independent personal tool and is unaffiliated with Cineplex.

## Run locally

Requires Node.js 24 or newer and npm. Try the React interface with sample trackers:

```sh
npm ci
npm run dev:mock
```

Open **http://localhost:5173**. The preview resets on page reload and simulates notifications.

Run the full local Worker and D1 in mock mode:

```sh
cp .dev.vars.example .dev.vars
chmod 600 .dev.vars
npx wrangler d1 migrations apply DB --local
npm run build
npm run dev:worker
```

Set a local admin password and a random session secret in `.dev.vars` before signing in at **http://localhost:8787**. Keep `LOCAL_HTTP_SESSION=true` in `.dev.vars` for browser-compatible sign-in over loopback HTTP. The hosted app uses a Secure session cookie over HTTPS. Mock mode simulates delivery. For hot reload, keep the Worker running and start `npm run dev` in a second terminal. Use `localhost` on both ports.

```sh
npm run format:check
npm run typecheck
npm test
npm run build
```

## Architecture

- **React and Vite** provide login, a dashboard, tracker forms, and screening details.
- **Cloudflare Workers and Hono** serve the UI build and private APIs. An HttpOnly, Secure, same-site cookie identifies a revocable session. Mutations check the request origin and a session-bound CSRF token.
- **D1** stores catalog entries, trackers, screening discoveries, seat-check summaries, and notification state. The schema starts with local theatre names. Refreshing the catalog resolves Cineplex identifiers and canonical URLs from public theatre pages. Default secrets are Worker bindings. Optional tracker-specific ntfy topics are encrypted before storage.
- **The Cineplex provider** reads public resources over HTTPS. It can use Browserless to render a public showtime listing or public seat preview after a successful direct response lacks the required data. Blocked responses are reported immediately. An unverifiable seat map leaves the screening visible without seat groups or alerts.
- **The five-minute scheduler** shares upstream checks across trackers and prioritizes trackers least recently checked. It limits source dates and seat maps per run and rotates through larger windows. A manual check uses the same rules. The scheduler records health and cleans up expired trackers, sessions, stale showtimes, and old history.
- **The seat scorer** uses physical positions and row depth. Centre presets weight the preferred area. Custom zones and the front and corner exclusions act as filters. Unavailable, unknown, aisle, wheelchair, and companion positions cannot form a qualifying group. Recliners are opt-in through configuration.
- **ntfy** receives a JSON alert with Toronto showtime, seats, score, and a booking link. An initial qualifying group can trigger an alert. Further alerts require a reopening or a score improvement. A cooldown and persistent send history limit repeats.

## Diagnostic

```sh
npm run diagnose -- 'https://www.cineplex.com/theatre/scotiabank-theatre-toronto'
```

You can also supply a public movie or booking/preview link. The command writes a sanitized report to the ignored `diagnostics/` folder. It records HTTP outcome, redacted routes, and data-shape counts. Use a link without checkout, account, or authentication parameters. See [Troubleshooting](TROUBLESHOOTING.md) for the live integration status and fixture provenance.

See [Setup](SETUP.md) for configuration and [Deploy](DEPLOY.md) for Cloudflare, rollback, and shutdown.
