import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { seedTheatres } from "../src/shared/model";
import {
  bookingLink,
  parseMovies,
  parseFormats,
  parseSeatMap,
  parseShowtimes,
  parseTheatres,
  requireSeatMap,
} from "../src/worker/provider/parse";
import { fetchPublic } from "../src/worker/provider/http";
import { normalizeSeats } from "../src/shared/seats";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const theatreUrl =
  "https://www.cineplex.com/theatre/scotiabank-theatre-toronto";
const theatre = { ...seedTheatres[0], cineplexId: "1001" };

it("extracts canonical theatres and structured movie titles without seed provider IDs", () => {
  const body = fixture("theatre.html");
  expect(parseTheatres(body, theatreUrl)).toEqual([
    { ...theatre, url: theatreUrl },
  ]);
  expect(parseMovies(body, theatreUrl)).toEqual([
    {
      id: "2001",
      name: "Example Film",
      url: "https://www.cineplex.com/movie/example-film",
    },
  ]);
  expect(parseShowtimes(body, theatre).recognized).toBe(false);
});

it("parses Vista showtimes and keeps the public booking parameters only", () => {
  const result = parseShowtimes(fixture("showtimes.json"), theatre);
  expect(result.recognized).toBe(true);
  expect(result.screenings).toHaveLength(1);
  expect(result.screenings[0]).toMatchObject({
    id: "1001:3001:0000000001",
    startsAt: "2026-12-18T23:00:00.000Z",
    formats: ["IMAX 70mm", "Dolby Atmos"],
  });
  expect(result.screenings[0].bookingUrl).toContain("VistaSessionId=3001");
  expect(result.screenings[0].bookingUrl).not.toContain("privateFixtureField");
  expect(
    bookingLink("https://www.cineplex.com.attacker.example/movie/example"),
  ).toBe("");
  expect(
    bookingLink("https://www.cineplex.com/ticketing/seats?dbox=False"),
  ).toBe("");
});

it("joins reversed Vista seat labels by their physical IDs and fails closed for shells", () => {
  const map = requireSeatMap(JSON.parse(fixture("vista-seats.json")));
  const normalized = normalizeSeats(map);
  expect(normalized.map((row) => row.label)).toEqual(["A", "D"]);
  expect(normalized[0].seats[0]).toMatchObject({
    label: "A2",
    state: "unknown",
  });
  expect(normalized[1].seats.find((seat) => seat.label === "D4")?.state).toBe(
    "unavailable",
  );
  expect(parseSeatMap(fixture("seat-page.html"))).toBeUndefined();
});

it("classifies a challenge and rejects external redirects without a second request", async () => {
  const challenge = vi.fn(
    async () => new Response("<title>Just a moment...</title>"),
  );
  expect((await fetchPublic(theatreUrl, challenge)).blocked).toBe(true);
  const redirect = vi.fn(
    async () =>
      new Response("", {
        status: 302,
        headers: { Location: "https://elsewhere.invalid/" },
      }),
  );
  await expect(fetchPublic(theatreUrl, redirect)).rejects.toMatchObject({
    state: "blocked",
  });
  expect(redirect).toHaveBeenCalledTimes(1);
});

it("reads Cineplex homepage filmUrl records for autocomplete", () => {
  expect(
    parseMovies(
      JSON.stringify({
        films: [
          { id: 37998, name: "Dune: Part Three", filmUrl: "dune-part-three" },
        ],
      }),
      "https://www.cineplex.com/",
    ),
  ).toEqual([
    {
      id: "37998",
      name: "Dune: Part Three",
      url: "https://www.cineplex.com/movie/dune-part-three",
    },
  ]);
});

it("ignores another theatre's shows in a rendered capture", () => {
  const body = JSON.stringify([{ theatreId: 999, dates: [] }]);
  expect(
    parseShowtimes(body, { ...seedTheatres[0], cineplexId: "1001" }),
  ).toEqual({ screenings: [], recognized: false });
});

it("recognizes ScreenX experience labels", () => {
  expect(parseFormats(["ScreenX"])).toEqual(["ScreenX"]);
  expect(parseFormats(["SCREEN X", "Dolby Atmos"])).toEqual([
    "Dolby Atmos",
    "ScreenX",
  ]);
  expect(parseFormats(["Regular"])).not.toContain("ScreenX");
});
