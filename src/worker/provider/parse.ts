import {
  formats,
  seedTheatres,
  type Format,
  type Movie,
  type Screening,
  type Theatre,
} from "../../shared/model";
import { fuzzyRank, normalize } from "../../shared/matching";
import type { RawRow, RawSeat, SeatMap } from "../../shared/seats";
import { cineplex, publicUrl, ProviderError } from "./http";
import {
  decode,
  links,
  objects,
  pageData,
  record,
  str,
  attributes,
} from "./page-data";

const numericId = (value: unknown) =>
  /^\d{1,16}$/.test(str(value)) ? str(value) : "";
const slug = (value: unknown) =>
  /^[a-z0-9][a-z0-9-]{1,160}$/i.test(str(value))
    ? str(value).toLowerCase()
    : "";
const urlSlug = (url: URL, type: string) =>
  url.pathname.match(new RegExp(`/(?:${type})/([a-z0-9-]+)/?$`, "i"))?.[1];
const entries = (input: unknown) =>
  Array.isArray(input) ? input.filter(record) : [];

export function parseTheatres(
  body: string,
  base: string,
  seeds: Theatre[] = seedTheatres,
) {
  const candidates = pageData(body)
    .flatMap((root) => [...objects(root)])
    .flatMap((item) => {
      const id = numericId(item.theatreId ?? item.locationId);
      const name = str(item.theatreName ?? item.shortTheatreName);
      const path = slug(item.urlSlug ?? item.slug);
      if (!id || !name || !path) return [];
      const canonical = links(body, base).find(
        ({ attrs, url }) =>
          attrs.rel === "canonical" && urlSlug(url, "theatre") === path,
      )?.url;
      return [
        {
          cineplexId: id,
          name,
          url: canonical
            ? canonical.origin + canonical.pathname
            : `${cineplex}/theatre/${path}`,
        },
      ];
    });
  return seeds.flatMap((seed) => {
    const words = normalize(seed.id);
    const match =
      candidates.find(
        (item) => normalize(item.name) === normalize(seed.name),
      ) ??
      candidates.find(
        (item) =>
          normalize(item.name).includes(words) &&
          fuzzyRank([item], seed.name, (t) => t.name).length,
      );
    return match ? [{ ...seed, ...match }] : [];
  });
}

export function parseMovies(body: string, base: string): Movie[] {
  const unique = new Map<string, Movie>();
  for (const root of pageData(body))
    for (const item of objects(root)) {
      const id = numericId(item.movieId ?? item.filmId ?? item.id);
      const name = str(
        item.movieName ?? item.filmName ?? item.title ?? item.name,
      );
      const movieUrl = publicUrl(str(item.movieUrl ?? item.detailsUrl), base);
      const path =
        slug(item.urlSlug ?? item.filmUrl ?? item.movieSlug ?? item.slug) ||
        (movieUrl && urlSlug(movieUrl, "movie"));
      if (path && name && (id || item["@type"] === "Movie")) {
        unique.set(path, { id, name, url: `${cineplex}/movie/${path}` });
      } else if (item["@type"] === "Movie" && name) {
        const canonical = publicUrl(base);
        const canonicalSlug = canonical && urlSlug(canonical, "movie");
        if (canonicalSlug)
          unique.set(canonicalSlug, {
            id: id || canonicalSlug,
            name,
            url: `${cineplex}/movie/${canonicalSlug}`,
          });
      }
    }
  for (const { attrs, url } of links(body, base)) {
    const path = urlSlug(url, "movie");
    const name = attrs.title ?? attrs["aria-label"];
    if (path && name && !unique.has(path))
      unique.set(path, { id: path, name, url: url.origin + url.pathname });
  }
  return [...unique.entries()].map(([path, movie]) => ({
    ...movie,
    id: movie.id || path,
  }));
}

export function parseFormats(value: unknown): Format[] {
  const values = Array.isArray(value) ? value : [value];
  const all = new Set<Format>();
  for (const entry of values) {
    const tag = normalize(
      record(entry)
        ? str(entry.name ?? entry.description ?? entry.experienceType)
        : str(entry),
    );
    if (/\bimax\b/.test(tag))
      all.add(/\b70\s*mm\b/.test(tag) ? "IMAX 70mm" : "IMAX");
    if (/\bultra\s*avx\b/.test(tag)) all.add("UltraAVX");
    if (/\batmos\b/.test(tag)) all.add("Dolby Atmos");
    if (/\bvip\b/.test(tag)) all.add("VIP");
    if (/\b3d\b/.test(tag)) all.add("3D");
    if (/\bd\s*box\b/.test(tag)) all.add("D-BOX");
    if (/\bscreen\s*x\b/.test(tag)) all.add("ScreenX");
    if (/^(?:standard|regular|2d|general admission)$/.test(tag))
      all.add("Regular");
  }
  if (!all.size && Array.isArray(value) && value.length === 0)
    return ["Regular"];
  return formats.filter((format) => all.has(format));
}

const instant = (raw: unknown) => {
  const value = str(raw);
  return /T\d\d:\d\d/.test(value) &&
    /(?:Z|[+-]\d\d:\d\d)$/i.test(value) &&
    Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : "";
};

export function bookingLink(value: string): string {
  const url = publicUrl(value);
  if (!url) return "";
  const path = url.pathname.toLowerCase();
  if (
    !/\/(?:movie\/[-\w]+|ticketing\/(?:preview|tickets|ticket-selection)|routing\/redirect-to-ticketing|theatrical\/deeplink)\/?$/.test(
      path,
    )
  )
    return "";
  const safe = new URL(url.origin + url.pathname);
  const fields =
    /^(?:sessions?Id|VistaSessionId|LocationId|VISTAHOCategoryCode|IsSeriesShowtime|showtimeId|theatreId|dbox|s|a|l|m|ss|date)$/i;
  for (const [key, value] of url.searchParams) {
    if (
      fields.test(key) &&
      /^[A-Za-z0-9-]{1,160}$/.test(value) &&
      !/^sessions?id$/i.test(key)
    )
      safe.searchParams.set(key, value);
  }
  return safe.href;
}

export function parseShowtimes(
  body: string,
  theatre: Theatre,
): { screenings: Screening[]; recognized: boolean } {
  const shows = new Map<string, Screening>();
  let recognized = false;

  function add(
    event: Record<string, unknown>,
    movie: string,
    experience: unknown,
  ) {
    const startsAt = instant(
      event.showStartDateTimeUtc ?? event.startsAt ?? event.startDate,
    );
    const bookingUrl = bookingLink(
      str(
        event.ticketingRedesignUrl ??
          event.ticketingUrl ??
          event.deeplinkUrl ??
          event.bookingUrl ??
          (record(event.offers) ? event.offers.url : event.url),
      ),
    );
    const url = bookingUrl ? new URL(bookingUrl) : undefined;
    const id = numericId(
      event.vistaSessionId ??
        event.showtimeId ??
        url?.searchParams.get("VistaSessionId") ??
        url?.searchParams.get("showtimeId") ??
        url?.searchParams.get("s"),
    );
    const theatreId =
      numericId(
        event.theatreId ??
          url?.searchParams.get("LocationId") ??
          url?.searchParams.get("l"),
      ) || theatre.cineplexId;
    const tags = parseFormats(experience);
    if (
      !startsAt ||
      !bookingUrl ||
      !id ||
      !movie ||
      !theatreId ||
      (theatre.cineplexId && theatreId !== theatre.cineplexId)
    )
      return false;
    // Ticket categories can describe the same physical session. Keep separate links
    // for the UI, but the provider will key seat data by theatre and Vista session.
    const area = numericId(
      event.areaCode ??
        url?.searchParams.get("VISTAHOCategoryCode") ??
        url?.searchParams.get("a"),
    );
    const key = `${theatreId}:${id}${area ? ":" + area : ""}`;
    shows.set(key, {
      id: key,
      movie,
      theatreId: theatre.id,
      theatre: theatre.name,
      startsAt,
      formats: tags,
      bookingUrl,
    });
    return true;
  }

  const roots = pageData(body);
  for (const root of roots) {
    if (Array.isArray(root) && root.length === 0 && body.trim() === "[]")
      recognized = true;
    for (const obj of objects(root)) {
      if (
        str(obj.theatreId) === theatre.cineplexId &&
        Array.isArray(obj.dates)
      ) {
        let sessions = 0;
        let parsed = 0;
        for (const date of entries(obj.dates))
          for (const movie of entries(date.movies)) {
            for (const experience of entries(movie.experiences))
              for (const session of entries(experience.sessions)) {
                sessions++;
                if (
                  add(
                    session,
                    str(movie.name ?? movie.title),
                    experience.experienceTypes,
                  )
                )
                  parsed++;
              }
          }
        if (!sessions || parsed) recognized = true;
      }
      if (obj["@type"] === "ScreeningEvent") {
        const movie = record(obj.workPresented)
          ? str(obj.workPresented.name)
          : str(obj.name);
        recognized =
          add(obj, movie, obj.videoFormat ?? obj.formats) || recognized;
      }
      if (
        Array.isArray(obj.showtimes) &&
        obj.showtimes.length === 0 &&
        obj.showtimesLoaded === true
      )
        recognized = true;
      for (const event of entries(obj.showtimes)) {
        recognized =
          add(
            event,
            str(event.movieTitle ?? event.movieName ?? event.movie),
            event.formats ?? event.format,
          ) || recognized;
      }
    }
  }
  for (const tag of body.matchAll(
    /<a\b([^>]*\bdata-(?:showtime-id|starts-at)\b[^>]*)>/gi,
  )) {
    const a = attributes(tag[1]);
    recognized =
      add(
        {
          showtimeId: a["data-showtime-id"],
          startsAt: a["data-starts-at"],
          bookingUrl: a.href,
          theatreId: a["data-theatre-id"],
        },
        decode(a["data-movie"] ?? ""),
        a["data-formats"],
      ) || recognized;
  }
  return { screenings: [...shows.values()], recognized };
}

const kind = (v: unknown): RawSeat["kind"] => {
  const name = normalize(str(v));
  if (name === "standard") return "standard";
  if (name === "recliner") return "recliner";
  if (name === "wheelchair" || name === "wheelchair space") return "wheelchair";
  if (name === "companion" || name === "companion seat") return "companion";
  if (name === "aisle") return "aisle";
  return "unknown";
};
const state = (v: unknown): RawSeat["state"] => {
  const name = normalize(str(v));
  if (name === "available") return "available";
  if (/^(?:occupied|broken|unavailable|sold|reserved|blocked|held)$/.test(name))
    return "unavailable";
  return "unknown";
};

export function parseSeatMap(raw: unknown): SeatMap | undefined {
  const combined = record(raw) ? raw : {};
  const root = combined.layout ?? raw;
  const availability = new Map<string, RawSeat["state"]>();
  if (combined.availability)
    for (const seat of objects(combined.availability)) {
      const id = str(seat.seatId ?? seat.id);
      const value = state(
        seat.status ?? seat.seatStatus ?? seat.availability ?? seat.state,
      );
      if (id && value !== "unknown") availability.set(id, value);
      for (const [key, status] of Object.entries(seat)) {
        const value = state(status);
        if (/^(?:[\w-]+_){2}[\w-]+$/.test(key) && value !== "unknown")
          availability.set(key, value);
      }
    }
  // Vista lays out standard seats on one physical grid. Include non-standard
  // kinds and gaps in that grid so an apparent numeric label never bridges them.
  const vista = [...objects(root)].find(
    (obj) => record(obj.standardSeats) && Array.isArray(obj.standardSeats.rows),
  );
  const maps = typeof raw === "string" ? pageData(raw) : [root];
  const explicit = maps
    .flatMap((data) => [...objects(data)])
    .find(
      (obj) =>
        Array.isArray(obj.rows) &&
        (obj.screenAt === "front" ||
          obj.rowOrder === "front-to-back" ||
          obj.rowOrder === "back-to-front"),
    );
  const section =
    vista && record(vista.standardSeats) ? vista.standardSeats : undefined;
  const rows = entries(section?.rows ?? explicit?.rows);
  if (!rows.length) return;
  const result: RawRow[] = [];
  for (const [index, row] of rows.entries()) {
    const label = str(row.label ?? row.rowLabel);
    const depth = section
      ? row.number
      : (row.depth ??
        (explicit?.rowOrder === "back-to-front"
          ? rows.length - 1 - index
          : index));
    if (!label || typeof depth !== "number" || !Number.isFinite(depth))
      continue;
    const seats = entries(row.seats).flatMap((seat): RawSeat[] => {
      const id = str(seat.id ?? seat.seatId);
      const position = seat.column ?? seat.position;
      if (typeof position !== "number" || !Number.isSafeInteger(position))
        return [];
      const section = str(seat.section ?? seat.segment ?? seat.areaId);
      return [
        {
          label: str(seat.label ?? seat.seatNumber),
          position,
          x:
            typeof seat.x === "number"
              ? seat.x
              : typeof seat.column === "number"
                ? position
                : undefined,
          section,
          kind: kind(seat.type ?? seat.kind),
          state:
            availability.get(id) ??
            state(
              seat.status ?? seat.seatStatus ?? seat.availability ?? seat.state,
            ),
        },
      ];
    });
    if (seats.length) result.push({ label, depth, seats });
  }
  if (
    !result.length ||
    !result.some((row) =>
      row.seats.some(
        (seat) => seat.state !== "unknown" && seat.kind !== "unknown",
      ),
    )
  )
    return;
  return { rows: result };
}

export function requireSeatMap(raw: unknown) {
  const map = parseSeatMap(raw);
  if (!map)
    throw new ProviderError(
      "seat map unavailable",
      "Cineplex supplied no verifiable seating layout and availability.",
    );
  return map;
}
