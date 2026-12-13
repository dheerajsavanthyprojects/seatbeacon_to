# Troubleshooting

| State                    | What to check                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **No matches**           | Check the movie title, theatre, Toronto date and time window, format filters, and expiry. A screening can match your showtime filters while having no qualifying seats.              |
| **Blocked**              | Cineplex returned a block, rate limit, challenge, or sign-in redirect. The check stops requesting that flow. Pause the tracker or wait and retry later.                              |
| **Parsing failure**      | Cineplex sent a page whose showtime data could not be read. Confirm the Browserless token and allowance. If the public UI changed, update the parser against a sanitized diagnostic. |
| **Seat map unavailable** | The showtime is known, but the exact physical layout, availability, or ticket category could not be verified. Use the Cineplex link to check manually.                               |
| **Provider unavailable** | Cineplex or Browserless timed out, the rendering allowance was reached, or the call budget was exhausted. Recent verified showtimes can still be used for direct seat queries.       |
| **Notification failure** | Confirm the default or tracker-specific topic, phone subscription, and ntfy service status. Use **Send test notification** in live mode.                                             |

## Cineplex diagnostics

```sh
npm run diagnose -- 'https://www.cineplex.com/theatre/scotiabank-theatre-toronto'
npm run diagnose -- 'https://www.cineplex.com/ticketing/seats?dbox=False'
```

The direct theatre page and the generic seat page both returned HTTP 200 during development. The theatre page exposed catalog data. The generic seat page had no public screening identifier or seat availability. The Yonge-Dundas showtime-panel URL also returned a shell without structured showtimes over direct HTTP. After configuring Browserless, a live check on December 11, 2026 verified four December 14 showtimes for Violent Night 2 at Scotiabank Theatre Toronto, direct seat availability, adjacent seat groups, and accepted ntfy alerts. Phone receipt is confirmed by checking the subscribed device.

For further seat diagnostics, use a public preview URL for a specific upcoming screening. A screening-specific preview link includes theatre and showtime identifiers. Avoid sharing URLs with session, checkout, or account data. Diagnostics retain only sanitized shapes and counts. See [fixture provenance](tests/fixtures/README.md).

When adapting to changes, inspect one public response, add or update a fixture with fabricated IDs and minimal relevant fields, then run `npm test`. Keep unknown seat types and states ineligible until their meaning is verified. D-BOX category availability is reported as unverified when the public map only confirms ordinary seats.

## Browserless limits

Confirm the REST token is present, inspect account usage, and check the app's `BROWSERLESS_DAILY_LIMIT` setting. The allowance resets at UTC midnight. A target may be attempted at most once per 15 minutes. The app tries direct HTTP each check. Rendered showtime discovery is cached for up to 24 hours, while seat availability is fetched directly on each scheduled check. A narrower date window and fewer theatres make each fallback attempt more useful. [Browserless request configuration](https://docs.browserless.io/rest-apis/request-configuration)

## Missed cron runs

Check that the deployed Worker lists `*/5 * * * *` in **Settings → Trigger Events**. Cloudflare schedules in UTC and cron changes can take time to propagate. The UI converts displayed times to Toronto. Use `npx wrangler tail` and check for `tracker_checked` or `scheduled_check_failed`. The schedule shown on the dashboard is the next cron boundary. Larger watch sets rotate through configured request and concurrency limits.

For a local scheduled-event test, build the app, apply local migrations, and start `npm run dev:worker -- --test-scheduled`. Then use:

```sh
curl 'http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+*'
```

Select **Run now** for the same check logic from an authenticated browser. A running check holds a short D1 lease so scheduled and manual checks do not overlap. See [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

## ntfy delivery

The Worker sends one request per eligible notification. A test notification confirms the publisher, and checking the phone confirms the subscription. An HTTP timeout may happen after delivery, so the app waits out the cooldown before retrying. The mock Worker simulates tracker alerts. Its test button publishes a real alert when `NTFY_TEST_DELIVERY=true` is set in `.dev.vars`. Recent check history shows notification failure separately from seat availability. [ntfy troubleshooting and subscriptions](https://docs.ntfy.sh/subscribe/phone/)
