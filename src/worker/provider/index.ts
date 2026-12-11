import {
  localDate,
  localTime,
  screeningExpired,
  seedTheatres,
  type Movie,
  type Screening,
  type Theatre,
  type TrackerInput,
} from "../../shared/model";
import { normalize, similarity } from "../../shared/matching";
import type { SeatMap } from "../../shared/seats";
import type { Env } from "../env";
import { Browserless } from "./browserless";
import {
  cineplex,
  fetchPublic,
  ProviderError,
  publicUrl,
  type PublicResponse,
} from "./http";
import {
  parseMovies,
  parseSeatMap,
  parseShowtimes,
  parseTheatres,
  requireSeatMap,
} from "./parse";

type Showtimes = { screenings: Screening[]; issues: ProviderError[] };
export interface Provider {
  discoverMovies(): Promise<Movie[]>;
  discoverTheatres(): Promise<Theatre[]>;
  discoverShowtimes(tracker: TrackerInput): Promise<Showtimes>;
  fetchSeatMap(screening: Screening): Promise<unknown>;
  normalizeSeatMap(raw: unknown): SeatMap;
  createBookingUrl(screening: Screening): string;
}
const hints: Record<string, string> = {
  "scotiabank-toronto": "scotiabank-theatre-toronto",
  "yonge-dundas": "cineplex-cinemas-yongedundas-and-vip",
  varsity: "cineplex-cinemas-varsity-and-vip",
  "yonge-eglinton": "cineplex-cinemas-yongeeglinton-and-vip",
  yorkdale: "cineplex-cinemas-yorkdale",
  queensway: "cineplex-cinemas-queensway-and-vip",
  beaches: "cineplex-cinemas-beaches",
};
const theatrePage = (t: Theatre) =>
  t.url ?? `${cineplex}/theatre/${hints[t.id]}`;
export const asProviderError = (error: unknown) =>
  error instanceof ProviderError
    ? error
    : new ProviderError(
        "provider unavailable",
        "Cineplex data could not be checked.",
      );
export const physicalId = (screening: Screening) =>
  screening.id.split(":").slice(0, 2).join(":");

export async function parallel<T, R>(
  items: T[],
  concurrency: number,
  run: (item: T) => Promise<R>,
) {
  let index = 0;
  const result: R[] = [];
  await Promise.all(
    Array.from({ length: Math.min(items.length, concurrency) }, async () => {
      while (index < items.length) {
        const at = index++;
        result[at] = await run(items[at]);
      }
    }),
  );
  return result;
}

export function matchesTracker(
  show: Screening,
  tracker: TrackerInput,
  now = Date.now(),
) {
  const start = new Date(show.startsAt);
  const movie = normalize(show.movie);
  const wanted = normalize(tracker.movie);
  const removeFormat = (title: string) =>
    title.replace(/\s+(?:the imax experience|imax 70mm|imax|3d|vip)\s*$/, "");
  const canonical = removeFormat(movie);
  const requested = removeFormat(wanted);
  const edition = (title: string) =>
    title
      .match(/\b(?:part|chapter|episode)\s+(?:[a-z0-9]+)|\b\d+\b/g)
      ?.join(" ") ?? "";
  if (
    canonical !== requested &&
    (requested.length < 5 ||
      edition(canonical) !== edition(requested) ||
      similarity(canonical, requested) < 0.8)
  )
    return false;
  if (!Number.isFinite(start.getTime()) || screeningExpired(show, now))
    return false;
  const date = localDate(start);
  const time = localTime(start);
  return (
    date >= tracker.dateFrom &&
    date <= tracker.dateTo &&
    date <= tracker.expires &&
    time >= tracker.timeFrom &&
    time <= tracker.timeTo &&
    (!tracker.formats.length ||
      tracker.formats.some(
        (format) =>
          show.formats.includes(format) ||
          (format === "IMAX" && show.formats.includes("IMAX 70mm")),
      ))
  );
}

export class CineplexProvider implements Provider {
  private readonly showtimes = new Map<string, Promise<Screening[]>>();
  private readonly seats = new Map<string, Promise<unknown>>();
  private readonly fetched = new Map<string, Promise<PublicResponse>>();
  private readonly browser: Browserless;
  private readonly limitedFetch: typeof fetch;
  private networkCalls = 0;
  private scheduleSources = 0;
  private readonly deadline = Date.now() + 95000;
  private readonly scheduleWarnings = new Map<string, ProviderError>();
  private blocked = false;
  constructor(
    private env: Env,
    private theatres: Theatre[],
    fetcher: typeof fetch = fetch,
  ) {
    this.limitedFetch = (input, init) => {
      if (Date.now() >= this.deadline || this.networkCalls++ >= 34)
        throw new ProviderError(
          "provider unavailable",
          "The check reached its read-only request budget.",
        );
      return fetcher(input, init);
    };
    this.browser = new Browserless(env, this.limitedFetch);
  }

  private read(url: string, allowMissing = false) {
    const cached = this.fetched.get(url);
    if (cached) return cached;
    const load = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (this.blocked)
          throw new ProviderError(
            "blocked",
            "Cineplex blocked an earlier request in this check.",
          );
        try {
          const response = await fetchPublic(url, this.limitedFetch);
          if (response.blocked) {
            this.blocked = true;
            throw new ProviderError("blocked", "Cineplex blocked the request.");
          }
          if (
            response.status < 400 ||
            (allowMissing && [404, 410].includes(response.status))
          )
            return response;
          if (response.status < 500)
            throw new ProviderError(
              "parsing failure",
              "Cineplex returned an unexpected response.",
            );
          throw new ProviderError(
            "provider unavailable",
            "Cineplex service returned an error.",
          );
        } catch (error) {
          const problem = asProviderError(error);
          if (
            problem.state !== "provider unavailable" ||
            attempt === 2 ||
            this.networkCalls >= 34
          )
            throw problem;
          await new Promise((resolve) =>
            setTimeout(resolve, 300 * 2 ** attempt),
          );
        }
      }
      throw new ProviderError(
        "provider unavailable",
        "Cineplex service could not be reached.",
      );
    };
    const pending = load();
    this.fetched.set(url, pending);
    return pending;
  }

  async discoverTheatres() {
    const rows = await parallel(this.theatres, 2, async (t) => {
      const response = await this.read(theatrePage(t), true);
      return response.status === 200
        ? parseTheatres(response.body, response.url.href, [t])
        : [];
    });
    const update = rows.flat();
    if (!update.length)
      throw new ProviderError(
        "parsing failure",
        "No seeded theatres could be verified in the Cineplex catalog.",
      );
    return update;
  }

  async discoverMovies() {
    const pages = [
      "https://www.cineplex.com/",
      ...this.theatres.slice(0, 2).map(theatrePage),
    ];
    const results = await parallel(pages, 2, async (url) => {
      const response = await this.read(url, true);
      return parseMovies(response.body, response.url.href);
    });
    const movies = [
      ...new Map(
        results.flat().map((movie) => [normalize(movie.name), movie]),
      ).values(),
    ];
    if (!movies.length)
      throw new ProviderError(
        "parsing failure",
        "No movie titles could be verified in the Cineplex catalog.",
      );
    return movies;
  }

  async discoverShowtimes(tracker: TrackerInput): Promise<Showtimes> {
    const selected = this.theatres.filter((t) =>
      tracker.theatreIds.includes(t.id),
    );
    const samples: { theatre: Theatre; date: string }[] = [];
    const begin = [tracker.dateFrom, localDate()].sort()[1];
    const end = [tracker.dateTo, tracker.expires].sort()[0];
    for (let day = Date.parse(begin); day <= Date.parse(end); day += 86400000) {
      for (const theatre of selected)
        samples.push({
          theatre,
          date: new Date(day).toISOString().slice(0, 10),
        });
    }
    // Rotate large windows so every date gets a chance within the request budget.
    const count = samples.length;
    const offset =
      count > 7 ? (Math.floor(Date.now() / 300000) * 7) % count : 0;
    const work = [...samples.slice(offset), ...samples.slice(0, offset)].slice(
      0,
      7,
    );
    const issues: ProviderError[] = [];
    const results = await parallel(work, 2, async ({ theatre, date }) => {
      const resource = `showtimes:${theatre.id}:${date}`;
      try {
        if (!this.showtimes.has(resource)) {
          if (this.scheduleSources >= 10) {
            throw new ProviderError(
              "provider unavailable",
              "The scan reached its showtime request budget. Remaining dates will be rotated.",
            );
          }
          this.scheduleSources++;
          this.showtimes.set(
            resource,
            this.loadShowtimes(theatre, date, resource),
          );
        }
        const shows = await this.showtimes.get(resource)!;
        const warning = this.scheduleWarnings.get(resource);
        if (warning) issues.push(warning);
        return shows;
      } catch (error) {
        issues.push(asProviderError(error));
        return [];
      }
    });
    const screenings = [
      ...new Map(
        results
          .flat()
          .filter((screening) => matchesTracker(screening, tracker))
          .map((screening) => [screening.id, screening]),
      ).values(),
    ];
    return { screenings, issues };
  }

  private async loadShowtimes(
    theatre: Theatre,
    date: string,
    resource: string,
  ) {
    const page = publicUrl(theatrePage(theatre))!;
    page.searchParams.set("openTM", "true");
    page.searchParams.set("date", date);
    const response = await this.read(page.href, true);
    if (response.status !== 200)
      throw new ProviderError(
        "provider unavailable",
        "This seeded theatre has no current page at its known address.",
      );
    const verified = theatre.cineplexId
      ? theatre
      : (parseTheatres(response.body, response.url.href, [theatre])[0] ??
        theatre);
    const direct = parseShowtimes(response.body, verified);
    if (
      direct.recognized &&
      direct.screenings.some(
        (show) => localDate(new Date(show.startsAt)) === date,
      )
    )
      return direct.screenings;
    const old = await this.env.DB.prepare(
      "SELECT screenings,discovered_at FROM showtime_cache WHERE resource=? AND discovered_at>?",
    )
      .bind(resource, Date.now() - 86400000)
      .first<{ screenings: string; discovered_at: number }>();
    if (old && old.discovered_at > Date.now() - 15 * 60000)
      return JSON.parse(old.screenings) as Screening[];
    if (this.blocked)
      throw new ProviderError(
        "blocked",
        "Cineplex blocked an earlier request in this check.",
      );
    let unavailable: ProviderError | undefined;
    try {
      const rendered = await this.browser.showtimes(
        response.url.href,
        resource,
        date,
      );
      if (rendered) {
        const parsed = parseShowtimes(rendered, verified);
        if (parsed.recognized) {
          const shows = parsed.screenings.filter(
            (show) => localDate(new Date(show.startsAt)) === date,
          );
          await this.env.DB.prepare(
            `INSERT INTO showtime_cache VALUES (?,?,?) ON CONFLICT(resource)
            DO UPDATE SET discovered_at=excluded.discovered_at,screenings=excluded.screenings`,
          )
            .bind(resource, Date.now(), JSON.stringify(shows))
            .run();
          return shows;
        }
      }
    } catch (error) {
      unavailable = asProviderError(error);
      if (unavailable.state === "blocked") {
        this.blocked = true;
        throw unavailable;
      }
    }
    if (
      direct.recognized &&
      !direct.screenings.length &&
      /(?:application\/json|ld\+json)/.test(response.contentType)
    )
      return [];
    if (old) {
      this.scheduleWarnings.set(
        resource,
        new ProviderError(
          "provider unavailable",
          "Using previously discovered showtimes while showtime rendering is unavailable.",
        ),
      );
      return JSON.parse(old.screenings) as Screening[];
    }
    throw (
      unavailable ??
      new ProviderError(
        "parsing failure",
        this.env.BROWSERLESS_TOKEN
          ? "Showtimes were not available from the public page. The rendering allowance or page format may have changed."
          : "Showtimes are client-rendered. Set BROWSERLESS_TOKEN to enable the public-page fallback.",
      )
    );
  }

  async fetchSeatMap(screening: Screening) {
    const id = physicalId(screening);
    if (screeningExpired(screening))
      throw new ProviderError(
        "seat map unavailable",
        "This screening has already started.",
      );
    if (screening.formats.includes("D-BOX"))
      throw new ProviderError(
        "seat map unavailable",
        "The public seat map does not verify D-BOX ticket category eligibility.",
      );
    if (!this.seats.has(id)) this.seats.set(id, this.loadSeats(id));
    return this.seats.get(id)!;
  }

  private async loadSeats(id: string) {
    const [theatre, vista] = id.split(":");
    if (!/^\d+$/.test(theatre) || !/^\d+$/.test(vista))
      throw new ProviderError(
        "seat map unavailable",
        "No public screening identifier was provided.",
      );
    const endpoint = `https://apis.cineplex.com/prod/ticketing/api/v1/theatre/${theatre}/showtime/${vista}`;
    const layout = await this.read(endpoint + "/seat-layout", true);
    if (layout.status === 200 && /json/.test(layout.contentType)) {
      const availability = await this.read(
        endpoint + "/seat-availability",
        true,
      );
      if (
        availability.status === 200 &&
        /json/.test(availability.contentType)
      ) {
        try {
          const raw = {
            layout: JSON.parse(layout.body),
            availability: JSON.parse(availability.body),
          };
          if (parseSeatMap(raw)) return raw;
        } catch {
          /* A public preview may still expose a usable layout. */
        }
      }
    }
    const url = `${cineplex}/en-Mobile/ticketing/preview?theatreId=${theatre}&showtimeId=${vista}&dbox=False`;
    const preview = await this.read(url, true);
    if (preview.status === 200 && parseSeatMap(preview.body))
      return preview.body;
    if (preview.status === 200 && !this.blocked) {
      try {
        const rendered = await this.browser.content(url, id);
        if (rendered && parseSeatMap(rendered)) return rendered;
      } catch (error) {
        if (asProviderError(error).state === "blocked") this.blocked = true;
        throw error;
      }
    }
    throw new ProviderError(
      "seat map unavailable",
      "Cineplex showtime found. Its public seat map could not be verified.",
    );
  }

  normalizeSeatMap = requireSeatMap;
  createBookingUrl(screening: Screening) {
    return screening.bookingUrl;
  }
}

export class MockProvider implements Provider {
  constructor(private theatres: Theatre[]) {}
  async discoverMovies(): Promise<Movie[]> {
    return [
      "Dune: Part Three",
      "The Odyssey",
      "Avengers: Doomsday",
      "Interstellar",
    ].map((name, i) => ({ name, id: "mock-" + i }));
  }
  async discoverTheatres() {
    return this.theatres;
  }
  async discoverShowtimes(tracker: TrackerInput) {
    const date = [tracker.dateFrom, localDate()].sort()[1];
    const start = Array.from(
      { length: 5 * 24 },
      (_, i) => new Date(Date.parse(date) - 86400000 + i * 3600000),
    ).find(
      (value) =>
        localDate(value) === date &&
        value.getTime() > Date.now() &&
        localTime(value) >= tracker.timeFrom &&
        localTime(value) <= tracker.timeTo,
    );
    if (!start) return { screenings: [], issues: [] };
    return {
      issues: [],
      screenings: this.theatres
        .filter((theatre) => tracker.theatreIds.includes(theatre.id))
        .slice(0, 2)
        .map((theatre): Screening => ({
          id: `mock:${theatre.id}-${start.getTime()}-${normalize(tracker.movie).replaceAll(" ", "-")}`,
          movie: tracker.movie,
          theatreId: theatre.id,
          theatre: theatre.name,
          startsAt: start.toISOString(),
          formats: tracker.formats.length ? tracker.formats : ["Regular"],
          bookingUrl: cineplex,
        })),
    };
  }
  async fetchSeatMap(): Promise<SeatMap> {
    return {
      rows: Array.from({ length: 9 }, (_, i) => ({
        label: String.fromCharCode(65 + i),
        depth: i,
        seats: Array.from({ length: 16 }, (_, position) => ({
          label: String(position + 1),
          position,
          section: position < 8 ? "left" : "right",
          kind: "standard",
          state:
            i > 2 && position > 3 && position < 13
              ? "available"
              : "unavailable",
        })),
      })),
    };
  }
  normalizeSeatMap(raw: unknown) {
    return raw as SeatMap;
  }
  createBookingUrl(screening: Screening) {
    return screening.bookingUrl;
  }
}

export const providerFor = (env: Env, theatres: Theatre[]) =>
  env.CINEPLEX_PROVIDER === "mock"
    ? new MockProvider(theatres)
    : new CineplexProvider(env, theatres);
