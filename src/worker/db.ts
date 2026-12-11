import {
  isExpired,
  type Dashboard,
  type Health,
  type Match,
  type Run,
  type Theatre,
  type Movie,
  type Tracker,
  type TrackerInput,
  type TrackerStatus,
  nextCheck,
} from "../shared/model";
import { openTopic, sealTopic } from "./crypto";
import type { Env } from "./env";

type TrackerRow = {
  id: string;
  movie: string;
  date_from: string;
  date_to: string;
  time_from: string;
  time_to: string;
  quantity: number;
  formats: string;
  preferences: string;
  topic_cipher: string;
  expires: string;
  status: TrackerStatus;
  health: Health | null;
  last_check: string | null;
  matches: string;
  revision: number;
  theatre_ids: string | null;
};
export type StoredTracker = Tracker & { revision: number; topicCipher: string };
const selection = `SELECT t.*, (SELECT group_concat(theatre_id) FROM tracker_theatres WHERE tracker_id=t.id) theatre_ids FROM trackers t`;

function fromRow(row: TrackerRow): StoredTracker {
  const tracker: StoredTracker = {
    id: row.id,
    movie: row.movie,
    dateFrom: row.date_from,
    dateTo: row.date_to,
    timeFrom: row.time_from,
    timeTo: row.time_to,
    quantity: row.quantity,
    formats: JSON.parse(row.formats),
    preferences: JSON.parse(row.preferences),
    theatreIds: row.theatre_ids?.split(",") ?? [],
    topic: "",
    topicCipher: row.topic_cipher,
    expires: row.expires,
    status: row.status,
    health: row.health,
    lastCheck: row.last_check,
    revision: row.revision,
    matches: (JSON.parse(row.matches) as Match[]).filter(
      (match) => Date.parse(match.startsAt) > Date.now(),
    ),
  };
  if (isExpired(tracker)) tracker.status = "expired";
  return tracker;
}

export async function getTracker(db: D1Database, id: string) {
  const row = await db
    .prepare(selection + " WHERE t.id=?")
    .bind(id)
    .first<TrackerRow>();
  return row ? fromRow(row) : undefined;
}

export async function getTrackers(db: D1Database, forCheck = false) {
  const sql = forCheck
    ? selection +
      " WHERE t.status IN ('active','successful') ORDER BY t.last_check ASC, t.id"
    : selection + " ORDER BY t.updated_at DESC, t.id";
  return (await db.prepare(sql).all<TrackerRow>()).results.map(fromRow);
}

export async function publicTracker(
  env: Env,
  stored: StoredTracker,
  includeTopic = false,
): Promise<Tracker> {
  const { topicCipher, revision: _, ...tracker } = stored;
  return {
    ...tracker,
    topic: includeTopic
      ? await openTopic(env.SESSION_SECRET!, topicCipher).catch(() => "")
      : "",
  };
}

export async function listTheatres(db: D1Database) {
  return (
    await db
      .prepare(
        "SELECT id,name,area,cineplex_id cineplexId,url FROM theatres ORDER BY name",
      )
      .all<Theatre>()
  ).results;
}
export async function dashboard(env: Env): Promise<Dashboard> {
  const [trackers, theatres, movies] = await Promise.all([
    getTrackers(env.DB),
    listTheatres(env.DB),
    env.DB.prepare(
      "SELECT id,name,url FROM movies ORDER BY name COLLATE NOCASE LIMIT 400",
    ).all<Movie>(),
  ]);
  return {
    trackers: await Promise.all(
      trackers.map((item) => publicTracker(env, item)),
    ),
    theatres,
    movies: movies.results,
    nextCheck: nextCheck(),
  };
}
export async function history(db: D1Database, id: string) {
  return (
    await db
      .prepare(
        "SELECT id,checked_at checkedAt,health,message FROM check_runs WHERE tracker_id=? ORDER BY checked_at DESC LIMIT 30",
      )
      .bind(id)
      .all<Run>()
  ).results;
}

export async function storeTracker(
  env: Env,
  input: TrackerInput,
  previous?: StoredTracker,
) {
  const id = previous?.id ?? crypto.randomUUID();
  const db = env.DB;
  const topic = await sealTopic(env.SESSION_SECRET!, input.topic);
  const status = previous?.status === "paused" ? "paused" : "active";
  const values = [
    input.movie,
    input.dateFrom,
    input.dateTo,
    input.timeFrom,
    input.timeTo,
    input.quantity,
    JSON.stringify(input.formats),
    JSON.stringify(input.preferences),
    topic,
    input.expires,
    status,
    Date.now(),
  ];
  const update = previous
    ? db
        .prepare(
          `UPDATE trackers SET movie=?,date_from=?,date_to=?,time_from=?,time_to=?,quantity=?,formats=?,preferences=?,topic_cipher=?,expires=?,status=?,updated_at=?,revision=revision+1,health=NULL,last_check=NULL,matches='[]' WHERE id=?`,
        )
        .bind(...values, id)
    : db
        .prepare(
          "INSERT INTO trackers (movie,date_from,date_to,time_from,time_to,quantity,formats,preferences,topic_cipher,expires,status,updated_at,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(...values, id);
  await db.batch([
    update,
    db.prepare("DELETE FROM tracker_theatres WHERE tracker_id=?").bind(id),
    ...input.theatreIds.map((theatre) =>
      db.prepare("INSERT INTO tracker_theatres VALUES (?,?)").bind(id, theatre),
    ),
    db.prepare("DELETE FROM notification_state WHERE tracker_id=?").bind(id),
  ]);
  return id;
}

export async function claim(
  db: D1Database,
  name: string,
  token: string,
  duration: number,
  now = Date.now(),
) {
  const result = await db
    .prepare(
      `INSERT INTO scheduler_lock VALUES (?,?,?)
    ON CONFLICT(name) DO UPDATE SET token=excluded.token, until_ms=excluded.until_ms WHERE until_ms<=?`,
    )
    .bind(name, token, now + duration, now)
    .run();
  return result.meta.changes > 0;
}

export async function release(db: D1Database, name: string, token: string) {
  await db
    .prepare("DELETE FROM scheduler_lock WHERE name=? AND token=?")
    .bind(name, token)
    .run();
}
