import {
  localDate,
  screeningExpired,
  type Group,
  type Health,
  type Match,
  type Screening,
} from "../shared/model";
import {
  scoreSeats,
  thresholds,
  type SeatMap,
  type SeatThresholds,
} from "../shared/seats";
import {
  claim,
  getTracker,
  getTrackers,
  listTheatres,
  release,
  type StoredTracker,
} from "./db";
import { openTopic, sign } from "./crypto";
import { integerSetting, type Env } from "./env";
import {
  alertPayload,
  decideNotification,
  initialNotification,
  publish,
  type NotificationState,
} from "./notifications";
import {
  asProviderError,
  parallel,
  physicalId,
  providerFor,
  type Provider,
} from "./provider";
import type { ProviderError } from "./provider/http";
import { validTopic } from "./validation";

type SeatResult = { map: SeatMap } | { problem: ProviderError };
type StateRow = {
  screening_key: string;
  available: number;
  sent_score: number | null;
  pending: number;
  last_attempt: number | null;
};
const known = (match: Match) =>
  match.seatState === "available" || match.seatState === "no qualifying seats";

function settings(value: string | undefined): SeatThresholds {
  if (!value) return thresholds;
  try {
    const input = JSON.parse(value) as Partial<SeatThresholds>;
    const result = { ...thresholds };
    for (const key of ["centre", "middle", "back", "rowZones"] as const) {
      const range = input[key];
      if (
        Array.isArray(range) &&
        range.length === 2 &&
        range.every((v) => typeof v === "number" && v >= 0 && v <= 1) &&
        range[0] < range[1]
      )
        result[key] = range;
    }
    if (
      typeof input.frontEnd === "number" &&
      input.frontEnd >= 0 &&
      input.frontEnd <= 1
    )
      result.frontEnd = input.frontEnd;
    if (
      typeof input.outer === "number" &&
      input.outer >= 0 &&
      input.outer < 0.5
    )
      result.outer = input.outer;
    if (typeof input.allowRecliners === "boolean")
      result.allowRecliners = input.allowRecliners;
    return result;
  } catch {
    return thresholds;
  }
}

function setState(
  db: D1Database,
  tracker: string,
  screening: Screening,
  state: NotificationState,
) {
  return db
    .prepare(
      `INSERT INTO notification_state VALUES (?,?,?,?,?,?,?) ON CONFLICT(tracker_id,screening_key) DO UPDATE SET
    screening_id=excluded.screening_id,available=excluded.available,sent_score=excluded.sent_score,pending=excluded.pending,last_attempt=excluded.last_attempt`,
    )
    .bind(
      tracker,
      screening.id,
      physicalId(screening),
      Number(state.available),
      state.sentScore,
      Number(state.pending),
      state.lastAttempt,
    );
}

async function notify(
  env: Env,
  tracker: StoredTracker,
  matches: Match[],
  now: number,
  budget: { remaining: number },
) {
  const db = env.DB;
  const applicable = matches.filter(known);
  if (!applicable.length) return false;
  const rows = await db
    .prepare("SELECT * FROM notification_state WHERE tracker_id=?")
    .bind(tracker.id)
    .all<StateRow>();
  const previous = new Map(
    rows.results.map((row) => [
      row.screening_key,
      {
        available: !!row.available,
        sentScore: row.sent_score,
        pending: !!row.pending,
        lastAttempt: row.last_attempt,
      },
    ]),
  );
  const cooldown =
    integerSetting(env.NOTIFICATION_COOLDOWN_MINUTES, 30, 5, 1440) * 60000;
  const improvement = integerSetting(
    env.NOTIFICATION_SCORE_IMPROVEMENT,
    12,
    1,
    100,
  );
  const topic = await openTopic(env.SESSION_SECRET!, tracker.topicCipher).catch(
    () => undefined,
  );
  const channel = topic === "" ? env.NTFY_TOPIC : topic;
  let failed = false;
  const candidates: { match: Match; group: Group; state: NotificationState }[] =
    [];
  const updates: D1PreparedStatement[] = [];
  for (const match of applicable) {
    // Watch a physical auditorium once per tracker, even if multiple ticket
    // categories share the same performance.
    if (
      applicable.some(
        (other) =>
          other !== match &&
          physicalId(other) === physicalId(match) &&
          ((other.groups[0]?.score ?? -1) > (match.groups[0]?.score ?? -1) ||
            ((other.groups[0]?.score ?? -1) ===
              (match.groups[0]?.score ?? -1) &&
              other.id < match.id)),
      )
    )
      continue;
    const before = previous.get(physicalId(match)) ?? initialNotification;
    const group = match.groups[0];
    const decision = decideNotification(
      before,
      group?.score ?? null,
      now,
      cooldown,
      improvement,
    );
    if (decision.send && group)
      candidates.push({ match, group, state: decision.state });
    if (JSON.stringify(before) !== JSON.stringify(decision.state))
      updates.push(setState(db, tracker.id, match, decision.state));
  }
  if (updates.length) await db.batch(updates);
  for (const { match, group, state } of candidates.sort(
    (a, b) => b.group.score - a.group.score,
  )) {
    if (budget.remaining <= 0 || screeningExpired(match)) continue;
    if (!validTopic(channel)) {
      failed = true;
      continue;
    }
    const topicKey = await sign(
      env.SESSION_SECRET!,
      "ntfy-topic-dedup",
      channel,
    );
    const event = await db
      .prepare(
        `SELECT outcome,score FROM notification_events WHERE
      screening_key=? AND topic_key=? AND created_at>?
      ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(physicalId(match), topicKey, now - cooldown)
      .first<{ outcome: string; score: number }>();
    if (event) {
      if (event.outcome === "sent" && event.score >= group.score) {
        await setState(db, tracker.id, match, {
          ...state,
          pending: false,
          sentScore: group.score,
          lastAttempt: now,
        }).run();
      } else if (event.outcome === "failed") failed = true;
      continue;
    }
    budget.remaining--;
    const eventId = crypto.randomUUID();
    // Reserve before sending. A termination after delivery still leaves a
    // cooldown record. Ambiguous deliveries are never retried immediately.
    await db.batch([
      setState(db, tracker.id, match, { ...state, lastAttempt: now }),
      db
        .prepare("INSERT INTO notification_events VALUES (?,?,?,?,?,?,?,?)")
        .bind(
          eventId,
          tracker.id,
          match.id,
          physicalId(match),
          now,
          topicKey,
          group.score,
          "attempting",
        ),
    ]);
    const delivered =
      env.CINEPLEX_PROVIDER === "mock" ||
      (await publish(alertPayload(channel, match, group)));
    failed ||= !delivered;
    await db.batch([
      db
        .prepare("UPDATE notification_events SET outcome=? WHERE id=?")
        .bind(delivered ? "sent" : "failed", eventId),
      setState(db, tracker.id, match, {
        ...state,
        lastAttempt: now,
        pending: !delivered,
        sentScore: delivered ? group.score : state.sentScore,
      }),
    ]);
  }
  if (
    applicable.some((match) => {
      const before = previous.get(physicalId(match));
      return (
        before?.pending && before.lastAttempt !== null && !!match.groups.length
      );
    }) &&
    tracker.health === "notification failure" &&
    !candidates.length
  )
    failed = true;
  if (applicable.some((match) => match.groups.length) && !validTopic(channel))
    failed = true;
  return failed;
}

async function cleanup(db: D1Database, now: number) {
  const day = localDate(new Date(now));
  const iso = (days: number) => new Date(now - days * 86400000).toISOString();
  await db.batch([
    db
      .prepare(
        "UPDATE trackers SET status='expired',matches='[]' WHERE status<>'expired' AND (expires<? OR date_to<?)",
      )
      .bind(day, day),
    db.prepare("DELETE FROM admin_sessions WHERE expires_at<=?").bind(now),
    db
      .prepare("DELETE FROM login_attempts WHERE window_start<?")
      .bind(now - 86400000),
    db.prepare("DELETE FROM screenings WHERE starts_at<?").bind(iso(7)),
    db
      .prepare("DELETE FROM seat_snapshots WHERE checked_at<?")
      .bind(now - 86400000),
    db.prepare("DELETE FROM check_runs WHERE checked_at<?").bind(iso(14)),
    db
      .prepare("DELETE FROM notification_events WHERE created_at<?")
      .bind(now - 7 * 86400000),
    db
      .prepare("DELETE FROM browserless_limits WHERE attempted_at<?")
      .bind(now - 86400000),
    db
      .prepare("DELETE FROM showtime_cache WHERE discovered_at<?")
      .bind(now - 86400000),
    db
      .prepare("DELETE FROM movies WHERE discovered_at<?")
      .bind(now - 30 * 86400000),
  ]);
}

const issueOrder: Health[] = [
  "blocked",
  "notification failure",
  "parsing failure",
  "provider unavailable",
  "seat map unavailable",
];
function resultHealth(
  issues: ProviderError[],
  matches: Match[],
  notificationFailed: boolean,
): Health {
  const states = new Set<Health>(issues.map((issue) => issue.state));
  if (notificationFailed) states.add("notification failure");
  for (const match of matches)
    if (!known(match)) states.add(match.seatState as Health);
  return (
    issueOrder.find((state) => states.has(state)) ??
    (matches.some((match) => match.groups.length) ? "working" : "no matches")
  );
}

export async function runChecks(
  env: Env,
  id?: string,
  providerOverride?: Provider,
) {
  const now = Date.now();
  const token = crypto.randomUUID();
  if (!(await claim(env.DB, "checks", token, 4 * 60000, now)))
    return { busy: true, checked: 0 };
  try {
    await cleanup(env.DB, now);
    const requested = id ? await getTracker(env.DB, id) : undefined;
    const trackers = (
      id ? (requested ? [requested] : []) : await getTrackers(env.DB, true)
    )
      .filter(
        (tracker) =>
          ["active", "successful"].includes(tracker.status) &&
          (!tracker.lastCheck || now - Date.parse(tracker.lastCheck) >= 60000),
      )
      .slice(0, 5);
    if (!trackers.length) return { busy: false, checked: 0 };
    const db = env.DB;
    const provider =
      providerOverride ?? providerFor(env, await listTheatres(db));
    const found = [];
    for (const tracker of trackers) {
      const result = await provider
        .discoverShowtimes(tracker)
        .catch((error) => ({
          screenings: [],
          issues: [asProviderError(error)],
        }));
      found.push({ tracker, ...result });
    }
    const allShows = [
      ...new Map(
        found.flatMap((item) => item.screenings).map((item) => [item.id, item]),
      ).values(),
    ]
      .filter((show) => !screeningExpired(show))
      .sort(
        (a, b) =>
          a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
      );
    const physicalShows = [
      ...new Map(
        allShows
          .filter((show) => !show.formats.includes("D-BOX"))
          .map((show) => [physicalId(show), show]),
      ).values(),
    ];
    const seatLimit = 7;
    const offset =
      physicalShows.length > seatLimit
        ? (Math.floor(now / 300000) * seatLimit) % physicalShows.length
        : 0;
    const work = [
      ...physicalShows.slice(offset),
      ...physicalShows.slice(0, offset),
    ].slice(0, seatLimit);
    const seats = new Map<string, SeatResult>();
    await parallel(work, 2, async (show) => {
      try {
        seats.set(physicalId(show), {
          map: provider.normalizeSeatMap(await provider.fetchSeatMap(show)),
        });
      } catch (error) {
        seats.set(physicalId(show), { problem: asProviderError(error) });
      }
    });
    const showUpsert =
      db.prepare(`INSERT INTO screenings VALUES (?,?,?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET movie=excluded.movie,starts_at=excluded.starts_at,formats=excluded.formats,booking_url=excluded.booking_url
      WHERE starts_at<>excluded.starts_at OR formats<>excluded.formats OR booking_url<>excluded.booking_url OR movie<>excluded.movie`);
    const snapshot = db.prepare("INSERT INTO seat_snapshots VALUES (?,?,?,?)");
    const limit = allShows.slice(0, 80);
    for (let start = 0; start < limit.length; start += 20) {
      await db.batch(
        limit.slice(start, start + 20).flatMap((show) => {
          const result = seats.get(physicalId(show));
          const statements = [
            showUpsert.bind(
              show.id,
              show.movie,
              show.theatreId,
              show.startsAt,
              JSON.stringify(show.formats),
              provider.createBookingUrl(show),
            ),
          ];
          if (result && !show.formats.includes("D-BOX")) {
            const state = "map" in result ? "verified" : result.problem.state;
            const counts =
              "map" in result
                ? result.map.rows.reduce(
                    (sum, row) =>
                      sum +
                      row.seats.filter(
                        (seat) =>
                          seat.state === "available" &&
                          seat.kind === "standard",
                      ).length,
                    0,
                  )
                : null;
            statements.push(snapshot.bind(show.id, now, state, counts));
          }
          return statements;
        }),
      );
    }
    const persisted = new Set(limit.map(({ id }) => id));
    const budget = { remaining: 4 };
    const scoring = settings(env.SEAT_THRESHOLDS);
    const checkedAt = new Date(now).toISOString();
    for (const { tracker, screenings, issues } of found) {
      const matches: Match[] = screenings
        .filter((show) => persisted.has(show.id) && !screeningExpired(show))
        .map((show) => {
          const result = seats.get(physicalId(show));
          const base = { ...show, bookingUrl: provider.createBookingUrl(show) };
          if (!result || show.formats.includes("D-BOX"))
            return { ...base, groups: [], seatState: "seat map unavailable" };
          if ("problem" in result)
            return { ...base, groups: [], seatState: result.problem.state };
          const groups = scoreSeats(
            result.map,
            tracker.quantity,
            tracker.preferences,
            scoring,
          ).slice(0, 3);
          return {
            ...base,
            groups,
            seatState: groups.length ? "available" : "no qualifying seats",
          };
        });
      matches.sort(
        (a, b) =>
          Number(b.groups.length > 0) - Number(a.groups.length > 0) ||
          a.startsAt.localeCompare(b.startsAt),
      );
      const notificationFailed = await notify(
        env,
        tracker,
        matches,
        now,
        budget,
      );
      const health = resultHealth(issues, matches, notificationFailed);
      const unavailable = matches.filter((match) => !known(match)).length;
      const count = matches.length;
      const availability = count
        ? `${count} matching showtime${count === 1 ? "" : "s"}. ${matches.filter((match) => match.groups.length).length} with qualifying seats.`
        : issues.length
          ? "Some showtime sources could not be verified."
          : "No matching showtimes in the checked sources.";
      const providerMessage = issues.find(
        (issue) => issue.state === health,
      )?.message;
      const message = [
        providerMessage,
        availability,
        unavailable
          ? `Seat maps could not be verified for ${unavailable} showtime${unavailable === 1 ? "" : "s"}.`
          : "",
        notificationFailed ? "Check the ntfy topic and delivery settings." : "",
      ]
        .filter(Boolean)
        .join(" ");
      const status = matches.some((match) => match.groups.length)
        ? "successful"
        : "active";
      await db.batch([
        db
          .prepare(
            "UPDATE trackers SET status=?,health=?,last_check=?,matches=? WHERE id=? AND revision=?",
          )
          .bind(
            status,
            health,
            checkedAt,
            JSON.stringify(matches.slice(0, 24)),
            tracker.id,
            tracker.revision,
          ),
        db
          .prepare("INSERT INTO check_runs VALUES (?,?,?,?,?)")
          .bind(crypto.randomUUID(), tracker.id, checkedAt, health, message),
      ]);
      console.info(
        JSON.stringify({ event: "tracker_checked", health, screenings: count }),
      );
    }
    return { busy: false, checked: found.length };
  } finally {
    await release(env.DB, "checks", token);
  }
}
