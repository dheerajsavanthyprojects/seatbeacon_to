import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultInput, seedTheatres } from "../src/shared/model";
import worker from "../src/worker";
import { runChecks } from "../src/worker/check";
import type { Env } from "../src/worker/env";
import { CineplexProvider } from "../src/worker/provider";
import { Browserless } from "../src/worker/provider/browserless";

const origin = "https://seatbeacon.test";
const scotia = seedTheatres[0].id;
const execution = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
  props: {},
} as unknown as ExecutionContext;
let sqlite: DatabaseSync;
let env: Env;

function bindDatabase(database: DatabaseSync): D1Database {
  function prepare(query: string) {
    const statement = database.prepare(query);
    function bind(...values: SQLInputValue[]) {
      return {
        bind,
        run: () => ({
          success: true,
          meta: { changes: Number(statement.run(...values).changes) },
        }),
        first: () => statement.get(...values) ?? null,
        all: () => ({ results: statement.all(...values) }),
      };
    }
    return bind();
  }
  return {
    prepare,
    batch(statements: ReturnType<typeof prepare>[]) {
      database.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.run());
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-16T16:07:00Z"));
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    readFileSync(
      new URL("../migrations/0001_initial.sql", import.meta.url),
      "utf8",
    ),
  );
  env = {
    DB: bindDatabase(sqlite),
    ADMIN_PASSWORD: "integration-password",
    SESSION_SECRET: "synthetic-key-only-for-the-test-suite",
    NTFY_TOPIC: "test-fixture-topic",
    CINEPLEX_PROVIDER: "mock",
  };
});
afterEach(() => {
  sqlite.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function request(
  path: string,
  method = "GET",
  data?: unknown,
  headers: Record<string, string> = {},
  baseUrl = origin,
) {
  return worker.fetch(
    new Request(baseUrl + "/api" + path, {
      method,
      headers: {
        Origin: baseUrl,
        ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    }),
    env,
    execution,
  );
}
async function login() {
  const response = await request("/login", "POST", {
    password: env.ADMIN_PASSWORD,
  });
  expect(response.status).toBe(200);
  const header = response.headers.get("Set-Cookie") ?? "";
  expect(header.startsWith("__Host-seatbeacon=")).toBe(true);
  expect(
    ["Path=/", "Secure", "HttpOnly", "SameSite=Strict"].every((attribute) =>
      header.split("; ").includes(attribute),
    ),
  ).toBe(true);
  const cookie = header.split(";")[0];
  const session = (await response.json()) as { csrf: string };
  return { cookie, "X-CSRF-Token": session.csrf };
}
const input = () => ({
  ...defaultInput(),
  movie: "The Odyssey",
  theatreIds: [scotia],
  timeFrom: "18:00",
  timeTo: "21:00",
  topic: "custom-ntfy-fixture",
});

it("uses a browser-compatible session only on explicitly enabled loopback HTTP", async () => {
  const localhost = "http://localhost:8787";
  const credentials = { password: env.ADMIN_PASSWORD };
  expect(
    (await request("/login", "POST", credentials, {}, localhost)).status,
  ).toBe(403);

  env.LOCAL_HTTP_SESSION = "true";
  const signedIn = await request("/login", "POST", credentials, {}, localhost);
  expect(signedIn.status).toBe(200);
  const header = signedIn.headers.get("Set-Cookie") ?? "";
  expect(header.startsWith("seatbeacon-local-session=")).toBe(true);
  const attributes = header.split("; ").slice(1);
  expect(attributes).toEqual(
    expect.arrayContaining(["HttpOnly", "SameSite=Strict"]),
  );
  expect(attributes.includes("Secure")).toBe(false);

  const cookie = header.split(";")[0];
  const verified = await request(
    "/session",
    "GET",
    undefined,
    { cookie },
    localhost,
  );
  const session = (await verified.json()) as {
    authenticated: boolean;
    csrf: string;
  };
  expect(session.authenticated).toBe(true);
  expect(
    (await request("/dashboard", "GET", undefined, { cookie }, localhost))
      .status,
  ).toBe(200);
  expect(
    (
      await request(
        "/trackers",
        "POST",
        input(),
        { cookie, "X-CSRF-Token": session.csrf },
        localhost,
      )
    ).status,
  ).toBe(201);

  const token = cookie.slice(cookie.indexOf("=") + 1);
  expect(
    (
      await request("/dashboard", "GET", undefined, {
        cookie: `__Host-seatbeacon=${token}`,
      })
    ).status,
  ).toBe(401);
  expect(
    (await request("/login", "POST", credentials, {}, "http://seatbeacon.test"))
      .status,
  ).toBe(403);
});

it("protects reads and writes, encrypts topics, and revokes the session on logout", async () => {
  expect((await request("/health")).status).toBe(200);
  expect((await request("/dashboard")).status).toBe(401);
  const auth = await login();
  expect(
    (
      await request("/trackers", "POST", input(), {
        ...auth,
        Origin: "https://unrelated.test",
      })
    ).status,
  ).toBe(403);
  expect(
    (await request("/trackers", "POST", input(), { cookie: auth.cookie }))
      .status,
  ).toBe(403);
  const created = await request("/trackers", "POST", input(), auth);
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const row = sqlite
    .prepare("SELECT topic_cipher FROM trackers WHERE id=?")
    .get(id);
  expect(row?.topic_cipher).toBeTruthy();
  expect(row?.topic_cipher).not.toBe(input().topic);
  expect(
    await (await request("/trackers/" + id, "GET", undefined, auth)).json(),
  ).toMatchObject({ tracker: { topic: input().topic } });
  expect((await request("/logout", "POST", undefined, auth)).status).toBe(200);
  expect((await request("/dashboard", "GET", undefined, auth)).status).toBe(
    401,
  );
});

it("runs cron and manual checks, deduplicates alerts, pauses and cleans up expiry", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  const auth = await login();
  const first = await request("/trackers", "POST", input(), auth);
  const second = await request("/trackers", "POST", input(), auth);
  const { id } = (await first.json()) as { id: string };
  expect(second.status).toBe(201);
  expect(
    (await request("/catalog/refresh", "POST", undefined, auth)).status,
  ).toBe(200);
  worker.scheduled({} as ScheduledController, env, execution);
  await vi.mocked(execution.waitUntil).mock.lastCall?.[0];
  const info = await (
    await request("/trackers/" + id, "GET", undefined, auth)
  ).json();
  expect(info).toMatchObject({
    tracker: {
      status: "successful",
      health: "working",
      matches: [{ seatState: "available" }],
    },
    history: [{ health: "working" }],
  });
  expect(sqlite.prepare("SELECT COUNT(*) n FROM seat_snapshots").get()?.n).toBe(
    1,
  );
  expect(
    sqlite.prepare("SELECT COUNT(*) n FROM notification_events").get()?.n,
  ).toBe(1);
  expect(
    (await request("/trackers/" + id + "/run", "POST", undefined, auth)).status,
  ).toBe(429);
  vi.setSystemTime(new Date("2026-12-16T16:15:00Z"));
  expect(
    (await request("/trackers/" + id + "/run", "POST", undefined, auth)).status,
  ).toBe(200);
  expect(
    sqlite.prepare("SELECT COUNT(*) n FROM notification_events").get()?.n,
  ).toBe(1);
  expect(
    (await request("/notifications/test", "POST", { topic: "" }, auth)).status,
  ).toBe(200);
  expect(
    (await request("/trackers/" + id + "/pause", "POST", undefined, auth))
      .status,
  ).toBe(200);
  expect(
    (await request("/trackers/" + id + "/run", "POST", undefined, auth)).status,
  ).toBe(409);
  vi.setSystemTime(new Date("2026-12-17T05:02:00Z"));
  await runChecks(env);
  expect(
    sqlite.prepare("SELECT status FROM trackers WHERE id=?").get(id)?.status,
  ).toBe("expired");
});

it("never renders or retries a blocked Cineplex request", async () => {
  const request = vi.fn(async () => new Response("Forbidden", { status: 403 }));
  const provider = new CineplexProvider(
    { ...env, BROWSERLESS_TOKEN: "synthetic-token" },
    [seedTheatres[0]],
    request,
  );
  const result = await provider.discoverShowtimes(input());
  expect(result.issues[0]?.state).toBe("blocked");
  expect(request).toHaveBeenCalledTimes(1);
});

it("lets the full mock Worker publish an explicitly enabled test notification", async () => {
  const publisher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  const auth = await login();
  const simulated = await request(
    "/notifications/test",
    "POST",
    { topic: "" },
    auth,
  );
  expect(await simulated.json()).toMatchObject({ simulated: true });
  expect(publisher).not.toHaveBeenCalled();

  env.NTFY_TEST_DELIVERY = "true";
  const delivered = await request(
    "/notifications/test",
    "POST",
    { topic: "" },
    auth,
  );
  expect(await delivered.json()).toEqual({ sent: true });
  expect(publisher).toHaveBeenCalledExactlyOnceWith(
    "https://ntfy.sh/",
    expect.objectContaining({ method: "POST", body: expect.any(String) }),
  );
  const payload = JSON.parse(publisher.mock.calls[0][1]!.body as string);
  expect(payload.topic).toBe(env.NTFY_TOPIC);
  expect(
    (await request("/notifications/test", "POST", { topic: "" }, auth)).status,
  ).toBe(429);
});

it("applies both the screening cooldown and a global Browserless daily allowance", async () => {
  const request = vi.fn(
    async () => new Response("<title>Seat preview</title>"),
  );
  const browser = new Browserless(
    {
      ...env,
      BROWSERLESS_TOKEN: "synthetic-token",
      BROWSERLESS_DAILY_LIMIT: "2",
    },
    request,
  );
  const url =
    "https://www.cineplex.com/en-Mobile/ticketing/preview?theatreId=123&showtimeId=456";
  await browser.content(url, "123:456");
  await expect(browser.content(url, "123:456")).rejects.toMatchObject({
    state: "provider unavailable",
  });
  vi.setSystemTime(new Date("2026-12-16T16:23:00Z"));
  expect(await browser.content(url, "123:456")).toContain("Seat preview");
  await expect(browser.content(url, "123:789")).rejects.toMatchObject({
    state: "provider unavailable",
  });
  expect(request).toHaveBeenCalledTimes(2);
});

it("renders an incomplete theatre page and verifies the seat map over direct HTTP", async () => {
  const load = (name: string) =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  const raw = JSON.parse(load("vista-seats.json"));
  const endpoint = vi.fn(async (request: RequestInfo | URL) => {
    const url = new URL(String(request));
    if (url.hostname === "production-sfo.browserless.io") {
      expect(url.pathname).toBe("/function");
      return Response.json({
        state: "working",
        captures: [
          { date: "2026-12-18", payload: JSON.parse(load("showtimes.json")) },
        ],
      });
    }
    if (url.pathname.endsWith("/seat-layout")) return Response.json(raw.layout);
    if (url.pathname.endsWith("/seat-availability"))
      return Response.json(raw.availability);
    return new Response(load("theatre.html"), {
      headers: { "Content-Type": "text/html" },
    });
  });
  const provider = new CineplexProvider(
    { ...env, BROWSERLESS_TOKEN: "synthetic-token" },
    [seedTheatres[0]],
    endpoint,
  );
  const tracker = {
    ...input(),
    movie: "Example Film",
    dateFrom: "2026-12-18",
    dateTo: "2026-12-18",
    expires: "2026-12-18",
  };
  const result = await provider.discoverShowtimes(tracker);
  expect(result.issues).toEqual([]);
  expect(result.screenings).toHaveLength(1);
  const show = result.screenings[0];
  const seatMap = provider.normalizeSeatMap(await provider.fetchSeatMap(show));
  expect(seatMap.rows.map(({ label }) => label)).toContain("D");
  await provider.discoverShowtimes(tracker);
  await provider.fetchSeatMap(show);
  expect(endpoint).toHaveBeenCalledTimes(4);
});

it("reuses discovered showtimes between cron runs while fetching fresh seat availability", async () => {
  const load = (name: string) =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  const raw = JSON.parse(load("vista-seats.json"));
  const endpoint = vi.fn(async (request: RequestInfo | URL) => {
    const url = new URL(String(request));
    if (url.hostname === "production-sfo.browserless.io")
      return Response.json({
        state: "working",
        captures: [
          { date: "2026-12-18", payload: JSON.parse(load("showtimes.json")) },
        ],
      });
    if (url.pathname.endsWith("/seat-layout")) return Response.json(raw.layout);
    if (url.pathname.endsWith("/seat-availability"))
      return Response.json(raw.availability);
    return new Response(load("theatre.html"), {
      headers: { "Content-Type": "text/html" },
    });
  });
  const options = { ...env, BROWSERLESS_TOKEN: "synthetic-token" };
  const tracker = {
    ...input(),
    movie: "Example Film",
    dateFrom: "2026-12-18",
    dateTo: "2026-12-18",
    expires: "2026-12-18",
  };
  const first = new CineplexProvider(options, [seedTheatres[0]], endpoint);
  const initial = await first.discoverShowtimes(tracker);
  await first.fetchSeatMap(initial.screenings[0]);
  vi.setSystemTime(new Date("2026-12-16T17:07:00Z"));
  const next = new CineplexProvider(options, [seedTheatres[0]], endpoint);
  const repeated = await next.discoverShowtimes(tracker);
  await next.fetchSeatMap(repeated.screenings[0]);
  expect(repeated.issues).toEqual([]);
  expect(
    endpoint.mock.calls.filter(
      ([url]) =>
        new URL(String(url)).hostname === "production-sfo.browserless.io",
    ),
  ).toHaveLength(1);
  expect(
    endpoint.mock.calls.filter(([url]) =>
      String(url).endsWith("/seat-availability"),
    ),
  ).toHaveLength(2);
});
