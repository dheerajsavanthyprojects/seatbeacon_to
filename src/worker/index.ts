import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { runChecks } from "./check";
import { equal, randomToken, sign } from "./crypto";
import {
  claim,
  dashboard,
  getTracker,
  history,
  listTheatres,
  publicTracker,
  release,
  storeTracker,
} from "./db";
import type { Env } from "./env";
import { publish } from "./notifications";
import { providerFor } from "./provider";
import { ProviderError } from "./provider/http";
import { record } from "./provider/page-data";
import { InputError, trackerInput, validTopic } from "./validation";

type Auth = { hash: string; csrf: string };
type SessionCookie = { name: string; secure: boolean };
const app = new Hono<{
  Bindings: Env;
  Variables: { auth: Auth; sessionCookie: SessionCookie | undefined };
}>();
const lifetime = 12 * 60 * 60;
const cookieOptions = {
  httpOnly: true,
  sameSite: "Strict",
  path: "/",
} as const;

function sessionCookie(url: string, env: Env): SessionCookie | undefined {
  const { protocol, hostname } = new URL(url);
  if (protocol === "https:") return { name: "__Host-seatbeacon", secure: true };
  if (
    env.LOCAL_HTTP_SESSION === "true" &&
    protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
  ) {
    return { name: "seatbeacon-local-session", secure: false };
  }
}

function sessionHash(env: Env, cookie: SessionCookie, token: string) {
  return sign(
    env.SESSION_SECRET!,
    cookie.secure ? "session" : "local-session",
    token,
  );
}

function sessionCsrf(env: Env, cookie: SessionCookie, token: string) {
  return sign(
    env.SESSION_SECRET!,
    cookie.secure ? "csrf" : "local-csrf",
    token,
  );
}

async function body(request: Request): Promise<unknown> {
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new InputError("Send a JSON request.");
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("Send a JSON request.");
  try {
    let size = 0;
    let text = "";
    const decode = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        throw new InputError("Request is too large.");
      }
      text += decode.decode(value, { stream: true });
    }
    return JSON.parse(text + decode.decode());
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Send valid JSON.");
  } finally {
    reader.releaseLock();
  }
}

const hasSecrets = (env: Env) =>
  !!env.ADMIN_PASSWORD &&
  env.ADMIN_PASSWORD.length >= 8 &&
  !!env.SESSION_SECRET &&
  env.SESSION_SECRET.length >= 32;

async function session(
  env: Env,
  cookie: SessionCookie,
  token?: string,
): Promise<Auth | undefined> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !hasSecrets(env)) return;
  const hash = await sessionHash(env, cookie, token);
  const active = await env.DB.prepare(
    "SELECT 1 FROM admin_sessions WHERE token_hash=? AND expires_at>?",
  )
    .bind(hash, Date.now())
    .first();
  if (active) return { hash, csrf: await sessionCsrf(env, cookie, token) };
}

async function withCheckLock<T>(env: Env, fn: () => Promise<T>) {
  const token = crypto.randomUUID();
  if (!(await claim(env.DB, "checks", token, 4 * 60000))) return;
  try {
    return await fn();
  } finally {
    await release(env.DB, "checks", token);
  }
}

app.use("/api/*", secureHeaders({ crossOriginEmbedderPolicy: false }));
app.use("/api/*", async (c, next) => {
  c.set("sessionCookie", sessionCookie(c.req.url, c.env));
  await next();
  c.header("Cache-Control", "no-store");
});

app.get("/api/health", async (c) => {
  await c.env.DB.prepare("SELECT 1 FROM admin_sessions LIMIT 1").all();
  const configured = hasSecrets(c.env);
  return c.json(
    { status: configured ? "ok" : "configuration required" },
    configured ? 200 : 503,
  );
});

app.get("/api/session", async (c) => {
  if (!hasSecrets(c.env))
    return c.json(
      { error: "Set ADMIN_PASSWORD and SESSION_SECRET before signing in." },
      503,
    );
  const cookie = c.get("sessionCookie");
  const auth =
    cookie && (await session(c.env, cookie, getCookie(c, cookie.name)));
  return c.json({ authenticated: !!auth, csrf: auth?.csrf });
});

app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("Origin");
    if (
      origin !== new URL(c.req.url).origin ||
      c.req.header("Sec-Fetch-Site") === "cross-site"
    ) {
      return c.json({ error: "Request origin is invalid." }, 403);
    }
  }
  await next();
});

app.post("/api/login", async (c) => {
  if (!hasSecrets(c.env))
    return c.json({ error: "Private login is not configured." }, 503);
  const cookie = c.get("sessionCookie");
  if (!cookie)
    return c.json(
      { error: "Sign-in requires HTTPS or the enabled local development URL." },
      403,
    );
  const data = await body(c.req.raw);
  if (
    !record(data) ||
    typeof data.password !== "string" ||
    data.password.length > 512
  )
    throw new InputError("Enter your admin password.");
  const now = Date.now();
  const client = await sign(
    c.env.SESSION_SECRET!,
    "login-client",
    c.req.header("CF-Connecting-IP") ?? "local",
  );
  const window = 15 * 60000;
  const attempt = await c.env.DB.prepare(
    `INSERT INTO login_attempts VALUES (?,?,1)
    ON CONFLICT(client) DO UPDATE SET window_start=CASE WHEN window_start<=? THEN excluded.window_start ELSE window_start END,
    attempts=CASE WHEN window_start<=? THEN 1 ELSE MIN(attempts+1,9) END RETURNING attempts`,
  )
    .bind(client, now, now - window, now - window)
    .first<{ attempts: number }>();
  if ((attempt?.attempts ?? 9) > 8) {
    c.header("Retry-After", "900");
    return c.json(
      { error: "Too many sign-in attempts. Try again in 15 minutes." },
      429,
    );
  }
  if (!(await equal(data.password, c.env.ADMIN_PASSWORD!)))
    return c.json({ error: "Incorrect password." }, 401);
  const token = randomToken();
  const hash = await sessionHash(c.env, cookie, token);
  const csrf = await sessionCsrf(c.env, cookie, token);
  const previous = await session(c.env, cookie, getCookie(c, cookie.name));
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO admin_sessions VALUES (?,?,?)").bind(
      hash,
      now,
      now + lifetime * 1000,
    ),
    c.env.DB.prepare("DELETE FROM login_attempts WHERE client=?").bind(client),
    c.env.DB.prepare(
      "DELETE FROM admin_sessions WHERE token_hash=? OR expires_at<=?",
    ).bind(previous?.hash ?? "", now),
  ]);
  setCookie(c, cookie.name, token, {
    ...cookieOptions,
    secure: cookie.secure,
    maxAge: lifetime,
  });
  return c.json({ authenticated: true, csrf });
});

app.use("/api/*", async (c, next) => {
  const cookie = c.get("sessionCookie");
  const auth =
    cookie && (await session(c.env, cookie, getCookie(c, cookie.name)));
  if (!auth) return c.json({ error: "Sign in to continue." }, 401);
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const submitted = c.req.header("X-CSRF-Token");
    if (
      !submitted ||
      submitted.length > 100 ||
      !(await equal(auth.csrf, submitted))
    )
      return c.json(
        { error: "Invalid session token. Reload and try again." },
        403,
      );
  }
  c.set("auth", auth);
  await next();
});

app.post("/api/logout", async (c) => {
  await c.env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?")
    .bind(c.get("auth").hash)
    .run();
  const cookie = c.get("sessionCookie")!;
  setCookie(c, cookie.name, "", {
    ...cookieOptions,
    secure: cookie.secure,
    maxAge: 0,
  });
  return c.json({ ok: true });
});
app.get("/api/dashboard", async (c) =>
  c.json({
    ...(await dashboard(c.env)),
    mockProvider: c.env.CINEPLEX_PROVIDER === "mock",
  }),
);

app.post("/api/catalog/refresh", async (c) => {
  const now = Date.now();
  const token = crypto.randomUUID();
  if (!(await claim(c.env.DB, "catalog", token, 180000, now)))
    return c.json(
      { error: "The catalog can be refreshed once every three minutes." },
      429,
    );
  const theatres = await listTheatres(c.env.DB);
  const provider = providerFor(
    {
      ...c.env,
      CINEPLEX_PROVIDER: c.env.CATALOG_PROVIDER ?? c.env.CINEPLEX_PROVIDER,
    },
    theatres,
  );
  const changes = await provider.discoverTheatres();
  const db = c.env.DB;
  await db.batch(
    changes.map((t) =>
      db
        .prepare("UPDATE theatres SET name=?,cineplex_id=?,url=? WHERE id=?")
        .bind(t.name, t.cineplexId ?? null, t.url ?? null, t.id),
    ),
  );
  const movies = await provider.discoverMovies();
  await db.batch(
    movies.map((m) =>
      db
        .prepare(
          `INSERT INTO movies VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,discovered_at=excluded.discovered_at`,
        )
        .bind(m.id, m.name, m.url ?? null, now),
    ),
  );
  return c.json({ theatres: changes.length, movies: movies.length });
});

app.post("/api/catalog/movies", async (c) => {
  const now = Date.now();
  const existing = await c.env.DB.prepare(
    "SELECT id,name,url FROM movies WHERE discovered_at>? AND (?=0 OR url IS NOT NULL) ORDER BY name",
  )
    .bind(
      now - 6 * 3600000,
      Number(
        (c.env.CATALOG_PROVIDER ?? c.env.CINEPLEX_PROVIDER) === "cineplex",
      ),
    )
    .all();
  if (existing.results.length) return c.json({ movies: existing.results });
  const token = crypto.randomUUID();
  if (!(await claim(c.env.DB, "movies-refresh", token, 60000)))
    return c.json(
      { error: "Movie catalog is refreshing. Try again shortly." },
      429,
    );
  const provider = providerFor(
    {
      ...c.env,
      CINEPLEX_PROVIDER: c.env.CATALOG_PROVIDER ?? c.env.CINEPLEX_PROVIDER,
    },
    await listTheatres(c.env.DB),
  );
  const movies = await provider.discoverMovies();
  await c.env.DB.batch(
    movies.map((movie) =>
      c.env.DB.prepare(
        "INSERT INTO movies VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,discovered_at=excluded.discovered_at",
      ).bind(movie.id, movie.name, movie.url ?? null, now),
    ),
  );
  return c.json({ movies });
});

app.get("/api/trackers/:id", async (c) => {
  const stored = await getTracker(c.env.DB, c.req.param("id"));
  if (!stored) return c.json({ error: "Tracker not found." }, 404);
  return c.json({
    tracker: await publicTracker(c.env, stored, true),
    history: await history(c.env.DB, stored.id),
  });
});

async function save(env: Env, data: unknown, id?: string) {
  const theatres = await listTheatres(env.DB);
  const input = trackerInput(
    data,
    theatres.map((theatre) => theatre.id),
  );
  const movie = await env.DB.prepare(
    "SELECT name FROM movies WHERE name=? COLLATE NOCASE LIMIT 1",
  )
    .bind(input.movie)
    .first<{ name: string }>();
  if (movie) input.movie = movie.name;
  const previous = id ? await getTracker(env.DB, id) : undefined;
  if (id && !previous) return null;
  return storeTracker(env, input, previous);
}

app.post("/api/trackers", async (c) => {
  const data = await body(c.req.raw);
  const id = await withCheckLock(c.env, () => save(c.env, data));
  return id
    ? c.json({ id }, 201)
    : c.json({ error: "A check is in progress. Try again shortly." }, 409);
});
app.put("/api/trackers/:id", async (c) => {
  const data = await body(c.req.raw);
  const id = await withCheckLock(c.env, () =>
    save(c.env, data, c.req.param("id")),
  );
  if (id === null) return c.json({ error: "Tracker not found." }, 404);
  return id
    ? c.json({ id })
    : c.json({ error: "A check is in progress. Try again shortly." }, 409);
});
app.delete("/api/trackers/:id", async (c) => {
  const deleted = await withCheckLock(c.env, async () => {
    const result = await c.env.DB.prepare("DELETE FROM trackers WHERE id=?")
      .bind(c.req.param("id"))
      .run();
    return result.meta.changes > 0;
  });
  if (deleted === undefined)
    return c.json({ error: "A check is in progress. Try again shortly." }, 409);
  return deleted
    ? c.json({ ok: true })
    : c.json({ error: "Tracker not found." }, 404);
});
app.post("/api/trackers/:id/:action", async (c) => {
  const id = c.req.param("id");
  const action = c.req.param("action");
  if (action === "run") {
    const tracker = await getTracker(c.env.DB, id);
    if (!tracker) return c.json({ error: "Tracker not found." }, 404);
    if (tracker.status === "expired" || tracker.status === "paused")
      return c.json(
        { error: "Resume a current tracker before checking it." },
        409,
      );
    const result = await runChecks(c.env, id);
    if (result.busy)
      return c.json(
        { error: "A check is in progress. Try again shortly." },
        409,
      );
    if (!result.checked)
      return c.json(
        { error: "This tracker was just checked. Try again in a minute." },
        429,
      );
    return c.json(result);
  }
  if (action !== "pause" && action !== "resume")
    return c.json({ error: "Unknown tracker action." }, 404);
  const result = await withCheckLock(c.env, async () => {
    const tracker = await getTracker(c.env.DB, id);
    if (!tracker) return "missing";
    if (tracker.status === "expired") return "expired";
    await c.env.DB.prepare(
      "UPDATE trackers SET status=?,updated_at=?,revision=revision+1 WHERE id=?",
    )
      .bind(action === "pause" ? "paused" : "active", Date.now(), id)
      .run();
    return "updated";
  });
  if (result === "missing") return c.json({ error: "Tracker not found." }, 404);
  if (result === "expired")
    return c.json(
      { error: "Edit the dates before resuming an expired tracker." },
      409,
    );
  return result
    ? c.json({ ok: true })
    : c.json({ error: "A check is in progress. Try again shortly." }, 409);
});

app.post("/api/notifications/test", async (c) => {
  const value = await body(c.req.raw);
  if (!record(value) || (value.topic !== "" && !validTopic(value.topic)))
    throw new InputError("Enter a valid ntfy topic.");
  const topic = value.topic || c.env.NTFY_TOPIC;
  if (!validTopic(topic))
    return c.json(
      { error: "Configure the default ntfy topic or enter a topic." },
      400,
    );
  if (c.env.CINEPLEX_PROVIDER === "mock" && c.env.NTFY_TEST_DELIVERY !== "true")
    return c.json({ sent: false, simulated: true });
  const token = crypto.randomUUID();
  if (!(await claim(c.env.DB, "test-notification", token, 60000)))
    return c.json(
      { error: "Try another test notification in one minute." },
      429,
    );
  const sent = await publish(
    {
      topic,
      title: "SeatBeacon TO test",
      message: "Your SeatBeacon TO notification channel is working.",
    },
    fetch,
    true,
  ).catch((error: unknown) => {
    throw new InputError(
      error instanceof Error && error.message.startsWith("ntfy ")
        ? error.message
        : "Could not connect to ntfy.sh. Check the Worker network connection.",
    );
  });
  return sent
    ? c.json({ sent: true })
    : c.json(
        { error: "ntfy rejected the notification or could not be reached." },
        502,
      );
});

app.notFound((c) => {
  if (c.req.path === "/api" || c.req.path.startsWith("/api/"))
    return c.json({ error: "API route not found." }, 404);
  return c.env.ASSETS
    ? c.env.ASSETS.fetch(c.req.raw)
    : c.text("Application assets unavailable.", 404);
});

app.onError((error, c) => {
  c.header("Cache-Control", "no-store");
  if (error instanceof InputError) return c.json({ error: error.message }, 400);
  if (error instanceof ProviderError) {
    console.warn(
      JSON.stringify({ event: "provider_error", health: error.state }),
    );
    return c.json({ error: error.message, state: error.state }, 502);
  }
  console.error(JSON.stringify({ event: "request_failed" }));
  return c.json(
    {
      error:
        "The application could not complete the request. Check the Worker configuration and D1 migrations.",
    },
    500,
  );
});

export default {
  fetch: app.fetch,
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      runChecks(env).catch(() => {
        console.error(JSON.stringify({ event: "scheduled_check_failed" }));
        throw new Error("Scheduled check failed.");
      }),
    );
  },
} satisfies ExportedHandler<Env>;
