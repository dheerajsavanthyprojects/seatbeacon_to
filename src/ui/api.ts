import {
  defaultInput,
  localDate,
  nextCheck,
  seedTheatres,
  type Dashboard,
  type Tracker,
  type TrackerInput,
} from "../shared/model";

const mock = import.meta.env.MODE === "mock";
const movies = [
  "Dune: Part Three",
  "The Odyssey",
  "Avengers: Doomsday",
  "Interstellar",
  "Project Hail Mary",
].map((name, i) => ({ id: String(i), name }));
const sample = (): Tracker[] => {
  const date = localDate();
  const show = new Date(Date.now() + 86400000).toISOString();
  return [
    {
      ...defaultInput(),
      id: "demo-dune",
      dateFrom: localDate(new Date(show)),
      dateTo: localDate(new Date(show)),
      expires: localDate(new Date(show)),
      movie: "Dune: Part Three",
      theatreIds: [seedTheatres[0].id],
      formats: ["IMAX 70mm"],
      status: "successful",
      health: "working",
      lastCheck: new Date().toISOString(),
      matches: [
        {
          id: "demo-show",
          movie: "Dune: Part Three",
          theatreId: seedTheatres[0].id,
          theatre: seedTheatres[0].name,
          startsAt: show,
          formats: ["IMAX 70mm"],
          bookingUrl: "https://www.cineplex.com/",
          seatState: "available",
          groups: [{ row: "G", seats: ["12", "13"], score: 96 }],
        },
      ],
    },
    {
      ...defaultInput(),
      id: "demo-odyssey",
      movie: "The Odyssey",
      theatreIds: [seedTheatres[0].id, seedTheatres[1].id],
      formats: ["IMAX"],
      status: "active",
      health: "no matches",
      lastCheck: new Date().toISOString(),
      matches: [],
      dateFrom: date,
    },
    {
      ...defaultInput(),
      id: "demo-avengers",
      movie: "Avengers: Doomsday",
      theatreIds: [seedTheatres[1].id],
      formats: ["UltraAVX"],
      status: "paused",
      health: null,
      lastCheck: null,
      matches: [],
    },
  ];
};
let demoTrackers = mock ? sample() : [];
let csrf = "";
export const sessionExpired = "seatbeacon:session-expired";

async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "X-CSRF-Token": csrf }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401 && path !== "/login") {
    csrf = "";
    window.dispatchEvent(new Event(sessionExpired));
  }
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Request failed.");
  return data;
}

export const api = {
  mock,
  async session() {
    const result = mock
      ? { authenticated: true, csrf: "demo" }
      : await request<{ authenticated: boolean; csrf?: string }>("/session");
    csrf = result.csrf ?? "";
    return result;
  },
  async login(password: string) {
    if (mock) return;
    await request("/login", "POST", { password });
    const verified = await request<{ authenticated: boolean; csrf?: string }>(
      "/session",
    );
    if (!verified.authenticated || !verified.csrf) {
      throw new Error(
        "Your browser didn’t keep the login cookie. Allow cookies for this site and try again.",
      );
    }
    csrf = verified.csrf;
  },
  async logout() {
    if (!mock) await request("/logout", "POST");
    csrf = "";
  },
  async dashboard(): Promise<Dashboard> {
    return mock
      ? {
          trackers: demoTrackers,
          theatres: seedTheatres,
          movies,
          nextCheck: nextCheck(),
        }
      : request("/dashboard");
  },
  async detail(id: string) {
    if (!mock)
      return request<{
        tracker: Tracker;
        history: import("../shared/model").Run[];
      }>(`/trackers/${id}`);
    const tracker = demoTrackers.find((item) => item.id === id);
    if (!tracker) throw new Error("Tracker not found.");
    const history =
      tracker.lastCheck && tracker.health
        ? [
            {
              id: "demo-run",
              checkedAt: tracker.lastCheck,
              health: tracker.health,
              message: "Mock screening check completed.",
            },
          ]
        : [];
    return { tracker, history };
  },
  async save(input: TrackerInput, id?: string) {
    if (!mock)
      return request<{ id: string }>(
        id ? `/trackers/${id}` : "/trackers",
        id ? "PUT" : "POST",
        input,
      );
    const current = demoTrackers.find((item) => item.id === id);
    const saved = {
      ...current,
      ...input,
      id: id ?? crypto.randomUUID(),
      status: current?.status ?? "active",
      lastCheck: current?.lastCheck ?? null,
      health: current?.health ?? null,
      matches: current?.matches ?? [],
    } satisfies Tracker;
    demoTrackers = [saved, ...demoTrackers.filter((item) => item.id !== id)];
    return { id: saved.id };
  },
  async action(id: string, action: "run" | "pause" | "resume" | "delete") {
    if (!mock)
      return request(
        action === "delete" ? `/trackers/${id}` : `/trackers/${id}/${action}`,
        action === "delete" ? "DELETE" : "POST",
      );
    if (action === "delete")
      demoTrackers = demoTrackers.filter((t) => t.id !== id);
    else
      demoTrackers = demoTrackers.map((t) =>
        t.id !== id
          ? t
          : action === "run"
            ? {
                ...t,
                lastCheck: new Date().toISOString(),
                health: t.matches.length ? "working" : "no matches",
              }
            : { ...t, status: action === "pause" ? "paused" : "active" },
      );
  },
  async movies() {
    return mock
      ? { movies }
      : request<{ movies: import("../shared/model").Movie[] }>(
          "/catalog/movies",
          "POST",
        );
  },
  async refresh() {
    if (!mock) await request("/catalog/refresh", "POST");
  },
  async test(topic: string) {
    return mock
      ? { simulated: true }
      : request<{ simulated?: boolean }>("/notifications/test", "POST", {
          topic,
        });
  },
};
