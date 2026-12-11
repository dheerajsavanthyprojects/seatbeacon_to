import {
  Activity,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  CircleDot,
  Clock3,
  Film,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  MapPin,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Sofa,
  Ticket,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  defaultInput,
  formatToronto,
  formats,
  horizontalZones,
  presets,
  rowZones,
  type Dashboard,
  type Health,
  type Match,
  type Preferences,
  type Run,
  type Tracker,
  type TrackerInput,
} from "../shared/model";
import { fuzzyRank, parseQuickFill } from "../shared/matching";
import { api, sessionExpired } from "./api";

const healthLabel: Record<Health, string> = {
  working: "Working",
  "no matches": "No matches",
  blocked: "Blocked",
  "parsing failure": "Parsing failure",
  "notification failure": "Notification failure",
  "seat map unavailable": "Seat map unavailable",
  "provider unavailable": "Provider unavailable",
};
const readable = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";
const clock = (value: string) => formatToronto(value, { timeStyle: "short" });
const formatDate = (date: string) =>
  formatToronto(date + "T17:00:00Z", { month: "short", day: "numeric" });
const dateRange = (a: string, b: string) =>
  a === b ? formatDate(a) : `${formatDate(a)} – ${formatDate(b)}`;
const titleCase = (value: string) => value[0].toUpperCase() + value.slice(1);
const route = () => window.location.hash.slice(1) || "/";
const go = (path: string) => {
  window.location.hash = path;
};
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

function Brand() {
  return (
    <a className="brand" href="#/" aria-label="SeatBeacon TO dashboard">
      <span className="brand-icon">
        <Radio size={22} />
      </span>
      <span>
        SeatBeacon <b>TO</b>
        <small>TORONTO</small>
      </span>
    </a>
  );
}

function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={`notice ${error ? "notice-error" : ""}`}
      role={error ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={19} /> Loading SeatBeacon…
    </div>
  );
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(password);
      onLogin();
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <div className="login-panel">
        <Brand />
        <div className="login-mark">
          <Radio size={52} />
        </div>
        <h1>Welcome back.</h1>
        <p>Sign in to manage your movie-seat trackers.</p>
        <form onSubmit={submit}>
          <label>
            Admin password
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              autoComplete="current-password"
            />
          </label>
          {error && <Notice error>{error}</Notice>}
          <button className="primary" disabled={busy} type="submit">
            {busy ? "Signing in…" : "Sign in"} <ArrowRight size={17} />
          </button>
        </form>
        <p className="disclaimer">
          Independent personal tool. Unaffiliated with Cineplex.
        </p>
      </div>
    </main>
  );
}

export function App() {
  const [authenticated, setAuthenticated] = useState<boolean>();
  const [path, setPath] = useState(route);
  const [data, setData] = useState<Dashboard>();
  const [detail, setDetail] = useState<{ tracker: Tracker; history: Run[] }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState<Tracker>();
  const trackerId = path.match(/^\/trackers\/([^/]+)(?:\/edit)?$/)?.[1];
  const edit = path.endsWith("/edit");
  const form = path === "/new" || edit;

  useEffect(() => {
    const update = () => {
      setPath(route());
      setError("");
      setNotice("");
      window.scrollTo(0, 0);
    };
    const expire = () => {
      setAuthenticated(false);
      setData(undefined);
      setDetail(undefined);
      setConfirm(undefined);
    };
    window.addEventListener("hashchange", update);
    window.addEventListener(sessionExpired, expire);
    api
      .session()
      .then(({ authenticated }) => setAuthenticated(authenticated))
      .catch((e) => setError(readable(e)));
    return () => {
      window.removeEventListener("hashchange", update);
      window.removeEventListener(sessionExpired, expire);
    };
  }, []);

  const reload = useCallback(async () => {
    const [dashboard, trackerDetail] = await Promise.all([
      api.dashboard(),
      trackerId ? api.detail(trackerId) : undefined,
    ]);
    setData(dashboard);
    setDetail(trackerDetail);
  }, [trackerId]);

  useEffect(() => {
    if (!authenticated) return;
    let current = true;
    const load = async () => {
      try {
        const [dashboard, result] = await Promise.all([
          api.dashboard(),
          trackerId ? api.detail(trackerId) : undefined,
        ]);
        if (current) {
          setData(dashboard);
          setDetail(result);
        }
      } catch (e) {
        if (current) setError(readable(e));
      }
    };
    void load();
    const poll = window.setInterval(load, 60000);
    return () => {
      current = false;
      window.clearInterval(poll);
    };
  }, [authenticated, trackerId]);

  async function act(
    tracker: Tracker,
    action: "run" | "pause" | "resume" | "delete",
  ) {
    if (action === "delete" && confirm?.id !== tracker.id) {
      setConfirm(tracker);
      return;
    }
    setBusy(tracker.id);
    setError("");
    setNotice("");
    try {
      await api.action(tracker.id, action);
      if (action === "delete") {
        setConfirm(undefined);
        setData(await api.dashboard());
        go("/");
      } else {
        await reload();
        setNotice(
          {
            run: "Check finished.",
            pause: "Tracker paused.",
            resume: "Tracker resumed.",
          }[action],
        );
      }
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy("");
    }
  }

  async function refresh() {
    setBusy("catalog");
    setError("");
    setNotice("");
    try {
      await api.refresh();
      await reload();
      setNotice("Cineplex catalog refreshed.");
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy("");
    }
  }
  async function signOut() {
    try {
      await api.logout();
      setData(undefined);
      setAuthenticated(false);
      go("/");
    } catch (e) {
      setError(readable(e));
    }
  }

  if (authenticated === undefined)
    return (
      <main className="login">
        {error ? (
          <Notice error>
            {error} <button onClick={() => location.reload()}>Retry</button>
          </Notice>
        ) : (
          <Loading />
        )}
      </main>
    );
  if (!authenticated) return <Login onLogin={() => setAuthenticated(true)} />;
  const selected = detail?.tracker.id === trackerId ? detail : undefined;

  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        <nav aria-label="Main navigation">
          <span className="nav-label">WORKSPACE</span>
          <a
            href="#/"
            className={!form ? "selected" : ""}
            aria-current={path === "/" ? "page" : undefined}
          >
            <LayoutDashboard size={18} /> <span>Dashboard</span>
          </a>
          <a
            href="#/new"
            className={form ? "selected" : ""}
            aria-current={path === "/new" ? "page" : undefined}
          >
            <Plus size={19} /> <span>New tracker</span>
          </a>
        </nav>
        <div className="sidebar-bottom">
          <div className="location">
            <MapPin size={17} />
            <div>
              Toronto, ON<small>Eastern time</small>
            </div>
          </div>
          {!api.mock && (
            <button className="sign-out" onClick={signOut}>
              <LogOut size={17} /> <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>
      <main className="workspace">
        <div className="topbar">
          <span>
            Workspace <ChevronRight size={14} />{" "}
            <strong>
              {form
                ? edit
                  ? "Edit tracker"
                  : "New tracker"
                : trackerId
                  ? "Tracker details"
                  : "Dashboard"}
            </strong>
          </span>
          <span className="private">
            <span />{" "}
            {api.mock || data?.mockProvider
              ? "Mock preview"
              : "Private workspace"}
          </span>
        </div>
        <div className="content">
          {error && <Notice error>{error}</Notice>}
          {notice && <Notice>{notice}</Notice>}
          {!data || (trackerId && !selected) ? (
            !error && <Loading />
          ) : form ? (
            <TrackerForm
              key={trackerId ?? "new"}
              data={data}
              tracker={selected?.tracker}
              onRefresh={refresh}
              refreshing={busy === "catalog"}
              onSave={async (input) => {
                const saved = await api.save(input, trackerId);
                setData(await api.dashboard());
                go(`/trackers/${saved.id}`);
              }}
            />
          ) : selected ? (
            <Details
              tracker={selected.tracker}
              history={selected.history}
              onAct={act}
              busy={busy === selected.tracker.id}
            />
          ) : path === "/" ? (
            <DashboardPage data={data} onAct={act} busy={busy} />
          ) : (
            <Notice error>
              Page unavailable. <a href="#/">Return to dashboard</a>
            </Notice>
          )}
          <footer>
            <span>SeatBeacon TO</span>{" "}
            <span>Independent personal tool. Unaffiliated with Cineplex.</span>
          </footer>
        </div>
      </main>
      {confirm && (
        <dialog open className="dialog" aria-labelledby="confirm-title">
          <h2 id="confirm-title">Delete this tracker?</h2>
          <p>{confirm.movie} and its check history will be removed.</p>
          <div className="actions">
            <button
              autoFocus
              onClick={() => setConfirm(undefined)}
              disabled={!!busy}
            >
              Cancel
            </button>
            <button
              className="danger"
              onClick={() => act(confirm, "delete")}
              disabled={!!busy}
            >
              Delete tracker
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}

type Act = (
  tracker: Tracker,
  action: "run" | "pause" | "resume" | "delete",
) => void;

function DashboardPage({
  data,
  onAct,
  busy,
}: {
  data: Dashboard;
  onAct: Act;
  busy: string;
}) {
  const [filter, setFilter] = useState("all");
  const counts = { active: 0, successful: 0, paused: 0, expired: 0 };
  for (const tracker of data.trackers) counts[tracker.status]++;
  const active = counts.active + counts.successful;
  const last = data.trackers
    .flatMap((t) => (t.lastCheck ? [t.lastCheck] : []))
    .sort()
    .at(-1);
  const list = data.trackers.filter(
    (t) => filter === "all" || t.status === filter,
  );
  const stats = [
    {
      icon: Activity,
      label: "Watching",
      value: active,
      detail: plural(counts.active, "active tracker") + " awaiting seats",
      color: "violet",
    },
    {
      icon: Ticket,
      label: "Seats found",
      value: counts.successful,
      detail: plural(counts.successful, "successful tracker"),
      color: "mint",
    },
    {
      icon: Clock3,
      label: "Next check",
      value: active ? clock(data.nextCheck) : "—",
      detail: last
        ? `Last checked ${formatToronto(last)}`
        : "Every 5 minutes when active",
      color: "gold",
    },
  ];
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow">
            <Radio size={15} /> TORONTO SEAT MONITOR
          </div>
          <h1>
            Tracker dashboard<span>.</span>
          </h1>
          <p>
            Watch Cineplex showtimes for seats together and get a phone alert
            when they open up.
          </p>
          <a className="primary" href="#/new">
            <Plus size={19} /> New tracker
          </a>
        </div>
        <div className="seat-art" aria-hidden="true">
          <span className="art-orbit orbit-one" />
          <span className="art-orbit orbit-two" />
          <span className="art-orbit orbit-three" />
          <span className="art-axis" />
          <span className="art-dot" />
          <div className="art-screen" />
          <div className="art-seats">
            {Array.from({ length: 32 }, (_, i) => (
              <span key={i} className={i === 19 || i === 20 ? "lit" : ""} />
            ))}
          </div>
        </div>
      </section>
      <section className="stats" aria-label="Monitoring summary">
        {stats.map(({ icon: Icon, label, value, detail, color }) => (
          <div className="stat" key={label}>
            <span className={`stat-icon ${color}`}>
              <Icon size={19} />
            </span>
            <div>
              <p>{label}</p>
              <strong>{value}</strong>
              <small>{detail}</small>
            </div>
          </div>
        ))}
      </section>
      <section className="trackers">
        <div className="section-title">
          <div>
            <h2>Your trackers</h2>
            <p>{plural(data.trackers.length, "tracker")} in your workspace</p>
          </div>
        </div>
        <div className="filters" aria-label="Filter trackers">
          {["all", "active", "successful", "paused", "expired"].map((item) => (
            <button
              className={filter === item ? "on" : ""}
              aria-pressed={filter === item}
              onClick={() => setFilter(item)}
              key={item}
            >
              {item === "all" ? "All trackers" : titleCase(item)}{" "}
              <span>
                {item === "all"
                  ? data.trackers.length
                  : counts[item as keyof typeof counts]}
              </span>
            </button>
          ))}
        </div>
        {list.length === 0 ? (
          <div className="empty">
            <span>
              <Ticket size={28} />
            </span>
            <h3>
              {data.trackers.length
                ? "No trackers in this view"
                : "No trackers yet"}
            </h3>
            <p>
              {data.trackers.length
                ? "Choose another status to see your trackers."
                : "Pick a movie, Toronto theatres and the seats you want."}
            </p>
            {!data.trackers.length && (
              <a href="#/new" className="secondary">
                <Plus size={17} /> Create a tracker
              </a>
            )}
          </div>
        ) : (
          <div className="tracker-list">
            {list.map((tracker) => (
              <article className="tracker-card" key={tracker.id}>
                <a className="tracker-main" href={`#/trackers/${tracker.id}`}>
                  <div className="film-icon">
                    <Film size={23} />
                  </div>
                  <div>
                    <div className="tracker-title">
                      <h3>{tracker.movie}</h3>
                      <Status tracker={tracker} />
                    </div>
                    <div className="metadata">
                      <span>
                        <MapPin size={14} />
                        {tracker.theatreIds.length === 1
                          ? (data.theatres.find(
                              (t) => t.id === tracker.theatreIds[0],
                            )?.name ?? "1 theatre")
                          : plural(tracker.theatreIds.length, "theatre")}
                      </span>
                      <span>
                        <CalendarDays size={14} />
                        {dateRange(tracker.dateFrom, tracker.dateTo)}
                      </span>
                      <span>
                        <Sofa size={15} />
                        {plural(tracker.quantity, "seat")}
                      </span>
                    </div>
                    <div className="card-summary">
                      <span>
                        {tracker.health
                          ? healthLabel[tracker.health]
                          : "Awaiting first check"}
                      </span>
                      {tracker.lastCheck && (
                        <span>Checked {formatToronto(tracker.lastCheck)}</span>
                      )}
                      {tracker.matches.length > 0 && (
                        <span>
                          {plural(tracker.matches.length, "matching showtime")}
                        </span>
                      )}
                    </div>
                    {tracker.matches[0] && (
                      <div className="card-summary">
                        <span>
                          {formatToronto(tracker.matches[0].startsAt)} ·{" "}
                          {tracker.matches[0].formats.join(", ")}
                        </span>
                        {tracker.matches[0].groups[0] && (
                          <span>
                            Row {tracker.matches[0].groups[0].row} · Seats{" "}
                            {tracker.matches[0].groups[0].seats.join(", ")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <ArrowUpRight className="tracker-link" size={19} />
                </a>
                <TrackerActions
                  tracker={tracker}
                  busy={busy === tracker.id}
                  onAct={onAct}
                />
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function Status({ tracker }: { tracker: Tracker }) {
  return (
    <span className={`status ${tracker.status}`}>
      <span />
      {titleCase(tracker.status)}
    </span>
  );
}
function TrackerActions({
  tracker,
  onAct,
  busy,
}: {
  tracker: Tracker;
  onAct: Act;
  busy: boolean;
}) {
  const enabled =
    tracker.status === "active" || tracker.status === "successful";
  return (
    <div className="actions" aria-label="Tracker actions">
      <button disabled={!enabled || busy} onClick={() => onAct(tracker, "run")}>
        <Play size={14} /> {busy ? "Working…" : "Run now"}
      </button>
      <a className="secondary" href={`#/trackers/${tracker.id}/edit`}>
        <Pencil size={14} /> Edit
      </a>
      <button
        disabled={tracker.status === "expired" || busy}
        onClick={() => onAct(tracker, enabled ? "pause" : "resume")}
      >
        {enabled ? <Pause size={14} /> : <Play size={14} />}{" "}
        {enabled ? "Pause" : "Resume"}
      </button>
      <button
        disabled={busy}
        className="icon-button"
        title="Delete tracker"
        aria-label="Delete tracker"
        onClick={() => onAct(tracker, "delete")}
      >
        <Trash2 size={16} />
      </button>
    </div>
  );
}

function Details({
  tracker,
  history,
  onAct,
  busy,
}: {
  tracker: Tracker;
  history: Run[];
  onAct: Act;
  busy: boolean;
}) {
  return (
    <>
      <a className="back" href="#/">
        <ArrowLeft size={16} /> Dashboard
      </a>
      <section className="page-heading">
        <div>
          <div className="eyebrow">
            <Ticket size={16} /> TRACKER DETAILS
          </div>
          <h1>{tracker.movie}</h1>
          <p>
            {dateRange(tracker.dateFrom, tracker.dateTo)} ·{" "}
            {plural(tracker.quantity, "adjacent seat")} ·{" "}
            {tracker.preferences.preset}
          </p>
        </div>
        <Status tracker={tracker} />
      </section>
      <div className="details-bar">
        <div>
          <Activity size={17} />{" "}
          {tracker.health
            ? healthLabel[tracker.health]
            : "Waiting for first check"}
        </div>
        <TrackerActions tracker={tracker} onAct={onAct} busy={busy} />
      </div>
      <section className="details-section">
        <h2>Matching screenings</h2>
        {tracker.matches.length ? (
          <div className="tracker-list">
            {tracker.matches.map((match) => (
              <ScreeningCard key={match.id} match={match} />
            ))}
          </div>
        ) : (
          <div className="empty small">
            <Film size={21} />
            <p>Matching showtimes will appear here after a check.</p>
          </div>
        )}
      </section>
      <section className="details-section">
        <h2>Recent checks</h2>
        {history.length ? (
          <div className="history">
            {history.map((run) => (
              <div key={run.id}>
                <div>
                  <CircleDot size={15} />
                  <strong>{healthLabel[run.health]}</strong>
                  <time dateTime={run.checkedAt}>
                    {formatToronto(run.checkedAt)}
                  </time>
                </div>
                <p>{run.message}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty small">
            <Clock3 size={21} />
            <p>No checks recorded yet.</p>
          </div>
        )}
      </section>
    </>
  );
}
function ScreeningCard({ match }: { match: Match }) {
  return (
    <article className="screening">
      <div className="section-title">
        <div>
          <h3>{match.theatre}</h3>
          <p>
            {formatToronto(match.startsAt)} ·{" "}
            {match.formats.join(", ") || "Format unavailable"}
          </p>
        </div>
        <a
          className="secondary"
          href={match.bookingUrl}
          target="_blank"
          rel="noreferrer"
        >
          View on Cineplex <ArrowUpRight size={16} />
        </a>
      </div>
      {match.groups.length ? (
        <ul className="seat-groups">
          {match.groups.map((group) => (
            <li key={JSON.stringify([group.row, group.seats])}>
              <Sofa size={17} /> Row {group.row}, seats {group.seats.join(", ")}{" "}
              <strong>{group.score}/100</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="match-state">{titleCase(match.seatState)}</p>
      )}
    </article>
  );
}

function Options<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly T[];
  value: T[];
  onChange: (values: T[]) => void;
  label: string;
}) {
  return (
    <div className="options" role="group" aria-label={label}>
      {items.map((item) => (
        <button
          type="button"
          key={item}
          aria-pressed={value.includes(item)}
          className={value.includes(item) ? "chosen" : ""}
          onClick={() =>
            onChange(
              value.includes(item)
                ? value.filter((v) => v !== item)
                : [...value, item],
            )
          }
        >
          {value.includes(item) && <Check size={14} />}
          {item}
        </button>
      ))}
    </div>
  );
}

function TrackerForm({
  data,
  tracker,
  onSave,
  onRefresh,
  refreshing,
}: {
  data: Dashboard;
  tracker?: Tracker;
  onSave: (input: TrackerInput) => Promise<void>;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}) {
  const [input, setInput] = useState<TrackerInput>(
    tracker
      ? {
          movie: tracker.movie,
          theatreIds: tracker.theatreIds,
          dateFrom: tracker.dateFrom,
          dateTo: tracker.dateTo,
          timeFrom: tracker.timeFrom,
          timeTo: tracker.timeTo,
          quantity: tracker.quantity,
          formats: tracker.formats,
          preferences: tracker.preferences,
          topic: tracker.topic,
          expires: tracker.expires,
        }
      : defaultInput(),
  );
  const [theatreSearch, setTheatreSearch] = useState("");
  const [showMovies, setShowMovies] = useState(false);
  const [activeMovie, setActiveMovie] = useState(-1);
  const [quick, setQuick] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState("");
  const set = <K extends keyof TrackerInput>(key: K, value: TrackerInput[K]) =>
    setInput((old) => ({ ...old, [key]: value }));
  const preference = <K extends keyof Preferences>(
    key: K,
    value: Preferences[K],
  ) =>
    setInput((old) => ({
      ...old,
      preferences: { ...old.preferences, [key]: value },
    }));
  const [catalogMovies, setCatalogMovies] = useState(data.movies);
  const [catalogError, setCatalogError] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(true);
  useEffect(() => {
    let current = true;
    api
      .movies()
      .then((result) => {
        if (current) setCatalogMovies(result.movies);
      })
      .catch((error) => {
        if (current) setCatalogError(readable(error));
      })
      .finally(() => {
        if (current) setCatalogLoading(false);
      });
    return () => {
      current = false;
    };
  }, []);
  const suggestions = fuzzyRank(
    catalogMovies,
    input.movie,
    (m) => m.name,
  ).slice(0, 6);
  const theatreOptions = fuzzyRank(
    data.theatres,
    theatreSearch,
    (t) => t.name + " " + t.area,
  );
  const picked = data.theatres
    .filter((t) => input.theatreIds.includes(t.id))
    .map((t) => t.name);

  async function save(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage(undefined);
    if (!input.theatreIds.length) {
      setError("Select at least one theatre.");
      return;
    }
    setBusy("save");
    try {
      await onSave(input);
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy("");
    }
  }
  async function test() {
    setError("");
    setMessage(undefined);
    setBusy("test");
    try {
      const result = await api.test(input.topic);
      setMessage({
        text: result.simulated
          ? "Test notification simulated."
          : "Test notification sent.",
      });
    } catch (e) {
      setMessage({ text: readable(e), error: true });
    } finally {
      setBusy("");
    }
  }
  return (
    <>
      <a className="back" href={tracker ? `#/trackers/${tracker.id}` : "#/"}>
        <ArrowLeft size={16} /> {tracker ? "Tracker details" : "Dashboard"}
      </a>
      <section className="page-heading">
        <div>
          <div className="eyebrow">
            <Ticket size={16} /> SEAT TRACKING
          </div>
          <h1>{tracker ? "Edit tracker" : "New tracker"}</h1>
          <p>Choose which showtimes and seats to watch.</p>
        </div>
      </section>
      <form className="tracker-form" onSubmit={save}>
        <div className="form-sections">
          <section className="form-card">
            <h2>
              <Film size={20} /> Movie &amp; theatres
            </h2>
            <div
              className="movie-field"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  setShowMovies(false);
                  setActiveMovie(-1);
                }
              }}
            >
              <label htmlFor="movie-name">Movie name</label>
              <input
                id="movie-name"
                required
                maxLength={160}
                value={input.movie}
                placeholder="Search for a movie"
                autoComplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={showMovies && suggestions.length > 0}
                aria-controls="movie-suggestions"
                aria-activedescendant={
                  showMovies && suggestions[activeMovie]
                    ? `movie-option-${activeMovie}`
                    : undefined
                }
                onFocus={() => {
                  setShowMovies(true);
                  setActiveMovie(-1);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setShowMovies(false);
                    setActiveMovie(-1);
                  }
                  if (
                    (e.key === "ArrowDown" || e.key === "ArrowUp") &&
                    suggestions.length
                  ) {
                    e.preventDefault();
                    setShowMovies(true);
                    setActiveMovie((previous) =>
                      e.key === "ArrowDown"
                        ? (previous + 1) % suggestions.length
                        : previous <= 0
                          ? suggestions.length - 1
                          : previous - 1,
                    );
                  }
                  if (e.key === "Enter" && showMovies && suggestions.length) {
                    e.preventDefault();
                    set(
                      "movie",
                      suggestions[activeMovie >= 0 ? activeMovie : 0].name,
                    );
                    setShowMovies(false);
                    setActiveMovie(-1);
                  }
                }}
                onChange={(e) => {
                  set("movie", e.target.value);
                  setShowMovies(true);
                  setActiveMovie(-1);
                }}
              />
              {showMovies && suggestions.length > 0 && (
                <div
                  id="movie-suggestions"
                  className="suggestions"
                  role="listbox"
                  aria-label="Suggested movies"
                >
                  {suggestions.map((movie, index) => (
                    <button
                      id={`movie-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={activeMovie === index}
                      tabIndex={-1}
                      key={movie.id + movie.name}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        set("movie", movie.name);
                        setShowMovies(false);
                        setActiveMovie(-1);
                      }}
                      onClick={() => {
                        set("movie", movie.name);
                        setShowMovies(false);
                        setActiveMovie(-1);
                      }}
                    >
                      {movie.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {catalogLoading && <p role="status">Loading movie titles…</p>}
            {catalogError && <Notice error>{catalogError}</Notice>}
            {!catalogLoading &&
              input.movie &&
              showMovies &&
              !suggestions.length && (
                <p>No catalog matches. You can enter the full movie title.</p>
              )}
            <div className="field-heading">
              <label htmlFor="theatre-search">Toronto &amp; GTA theatres</label>
              <button type="button" onClick={onRefresh} disabled={refreshing}>
                <RefreshCw size={14} />{" "}
                {refreshing ? "Refreshing…" : "Refresh catalog"}
              </button>
            </div>
            <input
              id="theatre-search"
              value={theatreSearch}
              onChange={(e) => setTheatreSearch(e.target.value)}
              placeholder="Filter theatres"
            />
            <div className="theatre-options">
              {theatreOptions.map((t) => (
                <label className="check" key={t.id}>
                  <input
                    type="checkbox"
                    checked={input.theatreIds.includes(t.id)}
                    onChange={(e) =>
                      set(
                        "theatreIds",
                        e.target.checked
                          ? [...input.theatreIds, t.id]
                          : input.theatreIds.filter((id) => id !== t.id),
                      )
                    }
                  />
                  <span>
                    {t.name}
                    <small>{t.area}</small>
                  </span>
                </label>
              ))}
              {!theatreOptions.length && <p>No theatres match that search.</p>}
            </div>
          </section>
          <section className="form-card">
            <h2>
              <CalendarDays size={20} /> Showtime
            </h2>
            <div className="field-grid">
              <label>
                First date
                <input
                  type="date"
                  required
                  value={input.dateFrom}
                  onChange={(e) => set("dateFrom", e.target.value)}
                />
              </label>
              <label>
                Last date
                <input
                  type="date"
                  min={input.dateFrom}
                  required
                  value={input.dateTo}
                  onChange={(e) => set("dateTo", e.target.value)}
                />
              </label>
              <label>
                Earliest time
                <input
                  type="time"
                  required
                  value={input.timeFrom}
                  onChange={(e) => set("timeFrom", e.target.value)}
                />
              </label>
              <label>
                Latest time
                <input
                  type="time"
                  min={input.timeFrom}
                  required
                  value={input.timeTo}
                  onChange={(e) => set("timeTo", e.target.value)}
                />
              </label>
            </div>
            <div className="field-heading">
              <span>Formats</span>
              <small>Any format if none selected</small>
            </div>
            <Options
              items={formats}
              value={input.formats}
              onChange={(values) => set("formats", values)}
              label="Formats"
            />
          </section>
          <section className="form-card">
            <h2>
              <Sofa size={21} /> Seats
            </h2>
            <div className="field-grid">
              <label>
                Adjacent seats
                <input
                  type="number"
                  min="1"
                  max="12"
                  required
                  value={Number.isNaN(input.quantity) ? "" : input.quantity}
                  onChange={(e) => set("quantity", e.target.valueAsNumber)}
                />
              </label>
              <label>
                Seat preset
                <select
                  value={input.preferences.preset}
                  onChange={(e) =>
                    preference(
                      "preset",
                      e.target.value as Preferences["preset"],
                    )
                  }
                >
                  {presets.map((preset) => (
                    <option key={preset}>{preset}</option>
                  ))}
                </select>
              </label>
            </div>
            {input.preferences.preset === "Custom" && (
              <div className="custom">
                <div className="field-heading">Row zones</div>
                <Options
                  items={rowZones}
                  value={input.preferences.rows}
                  onChange={(v) => preference("rows", v)}
                  label="Row zones"
                />
                <div className="field-heading">Horizontal zones</div>
                <Options
                  items={horizontalZones}
                  value={input.preferences.horizontal}
                  onChange={(v) => preference("horizontal", v)}
                  label="Horizontal zones"
                />
                <label className="check">
                  <input
                    type="checkbox"
                    checked={input.preferences.excludeFront}
                    onChange={(e) =>
                      preference("excludeFront", e.target.checked)
                    }
                  />{" "}
                  Exclude front rows
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={input.preferences.excludeOuter}
                    onChange={(e) =>
                      preference("excludeOuter", e.target.checked)
                    }
                  />{" "}
                  Exclude outer and corner seats
                </label>
              </div>
            )}
            <details className="quick">
              <summary>Quick-fill seat preferences</summary>
              <label>
                Describe your seats
                <input
                  value={quick}
                  maxLength={500}
                  placeholder="Two centre seats, middle or back, no front rows"
                  onChange={(e) => setQuick(e.target.value)}
                />
              </label>
              <button
                type="button"
                onClick={() => setInput(parseQuickFill(quick, input))}
              >
                <ArrowDownLeft size={15} /> Apply to fields
              </button>
            </details>
          </section>
          <section className="form-card">
            <h2>
              <Bell size={20} /> Notifications &amp; expiry
            </h2>
            <div className="field-grid">
              <label>
                ntfy topic
                <input
                  value={input.topic}
                  pattern="[A-Za-z0-9_\-]{1,64}"
                  maxLength={64}
                  placeholder="Use default topic"
                  onChange={(e) => set("topic", e.target.value)}
                />
              </label>
              <label>
                Automatic expiry
                <input
                  type="date"
                  required
                  min={input.dateFrom}
                  value={input.expires}
                  onChange={(e) => set("expires", e.target.value)}
                />
              </label>
            </div>
            <button type="button" onClick={test} disabled={!!busy}>
              <Bell size={15} />{" "}
              {busy === "test" ? "Sending…" : "Send test notification"}
            </button>
            {message && <Notice error={message.error}>{message.text}</Notice>}
          </section>
        </div>
        <aside className="summary">
          <div className="form-card">
            <h2>Tracker summary</h2>
            <dl>
              <dt>Movie</dt>
              <dd>{input.movie || "Choose a movie"}</dd>
              <dt>Theatres</dt>
              <dd>{picked.join(", ") || "Select theatres"}</dd>
              <dt>Showtime window</dt>
              <dd>
                {input.dateFrom && input.dateTo
                  ? dateRange(input.dateFrom, input.dateTo)
                  : "Choose dates"}{" "}
                · {input.timeFrom}–{input.timeTo} ET
              </dd>
              <dt>Formats</dt>
              <dd>{input.formats.join(", ") || "Any format"}</dd>
              <dt>Seats</dt>
              <dd>
                {input.quantity || "—"} adjacent · {input.preferences.preset}
                {input.preferences.preset === "Custom" && (
                  <small>
                    {input.preferences.rows.join(", ") || "Any row zone"} ·{" "}
                    {input.preferences.horizontal.join(", ") ||
                      "Any horizontal zone"}
                    {input.preferences.excludeFront ? " · No front rows" : ""}
                    {input.preferences.excludeOuter ? " · No outer seats" : ""}
                  </small>
                )}
              </dd>
              <dt>Notifications</dt>
              <dd>{input.topic || "Default ntfy topic"}</dd>
              <dt>Expires after</dt>
              <dd>
                {input.expires
                  ? formatDate(input.expires) + " Toronto time"
                  : "Choose a date"}
              </dd>
            </dl>
            {error && <Notice error>{error}</Notice>}
            <button className="primary" disabled={!!busy} type="submit">
              {busy === "save"
                ? "Saving…"
                : tracker
                  ? "Save changes"
                  : "Create tracker"}{" "}
              <ArrowRight size={16} />
            </button>
          </div>
        </aside>
      </form>
    </>
  );
}
