import { describe, expect, it } from "vitest";
import {
  defaultInput,
  isExpired,
  localDate,
  localTime,
  nextCheck,
  screeningExpired,
  seedTheatres,
} from "../src/shared/model";
import { fuzzyRank, parseQuickFill, similarity } from "../src/shared/matching";
import { matchesTracker } from "../src/worker/provider";
import { trackerInput } from "../src/worker/validation";

describe("Title and preference interpretation", () => {
  it("ranks transpositions and spelling errors deterministically", () => {
    expect(
      fuzzyRank(
        ["The Odyssey", "The Odysseys", "Dune"],
        "The Odyssye",
        (x) => x,
      )[0],
    ).toBe("The Odyssey");
    expect(fuzzyRank(seedTheatres, "Scotibank", (t) => t.name)[0]?.id).toBe(
      "scotiabank-toronto",
    );
    expect(similarity("Cinéplex", "Cineplex")).toBe(1);
    expect(fuzzyRank(["The Odyssey"], "Titanic", (x) => x)).toEqual([]);
  });
  it("populates editable preferences and removes negatively mentioned zones", () => {
    const initial = defaultInput();
    const result = parseQuickFill(
      "two centre seats, middle or back, no front rows, avoid corners",
      initial,
    );
    expect(result.quantity).toBe(2);
    expect(result.preferences).toEqual({
      preset: "Custom",
      rows: ["Middle", "Back"],
      horizontal: ["Centre"],
      excludeFront: true,
      excludeOuter: true,
    });
    expect(parseQuickFill("3 adjacent seats", initial).quantity).toBe(3);
    expect(parseQuickFill("", initial)).toEqual(initial);
    expect(initial.preferences.preset).toBe("Centre-middle");
  });
});

describe("Toronto time and expiry", () => {
  it("keeps a watch open through the Toronto expiry date", () => {
    const tracker = { expires: "2026-12-18", dateTo: "2026-12-19" };
    expect(isExpired(tracker, new Date("2026-12-19T04:59:00Z"))).toBe(false);
    expect(isExpired(tracker, new Date("2026-12-19T05:00:00Z"))).toBe(true);
    expect(
      screeningExpired(
        { startsAt: "2026-12-18T23:00:00Z" },
        Date.parse("2026-12-18T23:00:00Z"),
      ),
    ).toBe(true);
    expect(localDate(new Date("2026-07-04T03:59:00Z"))).toBe("2026-07-03");
    expect(localTime(new Date("2026-07-04T04:00:00Z"))).toBe("00:00");
    expect(nextCheck(Date.parse("2026-12-18T23:00:00Z"))).toBe(
      "2026-12-18T23:05:00.000Z",
    );
  });
  it("matches only future Toronto showtimes in the selected filters", () => {
    const screening = {
      id: "x",
      movie: "Example Film",
      theatre: "Toronto",
      theatreId: "a",
      startsAt: "2026-12-19T02:00:00Z",
      formats: ["IMAX 70mm" as const],
      bookingUrl: "https://www.cineplex.com/movie/example-film",
    };
    const tracker = {
      ...defaultInput(),
      movie: "Exampl Film",
      dateFrom: "2026-12-18",
      dateTo: "2026-12-18",
      expires: "2026-12-18",
      timeFrom: "21:00",
      timeTo: "21:00",
      formats: ["IMAX" as const],
    };
    expect(matchesTracker(screening, tracker, Date.parse("2026-12-18"))).toBe(
      true,
    );
    expect(
      matchesTracker(
        screening,
        { ...tracker, movie: "Different Film" },
        Date.parse("2026-12-18"),
      ),
    ).toBe(false);
    expect(
      matchesTracker(
        screening,
        { ...tracker, formats: ["VIP"] },
        Date.parse("2026-12-18"),
      ),
    ).toBe(false);
    expect(matchesTracker(screening, tracker, Date.parse("2026-12-20"))).toBe(
      false,
    );
  });
  it("rejects invalid Gregorian dates and duplicate theatre selections", () => {
    const input = {
      ...defaultInput(),
      movie: "Example Film",
      theatreIds: [seedTheatres[0].id],
      dateFrom: "2027-02-28",
      dateTo: "2027-02-28",
      expires: "2027-02-28",
    };
    const now = new Date("2027-02-25T18:00:00Z");
    expect(trackerInput(input, [seedTheatres[0].id], now)).toEqual(input);
    expect(() =>
      trackerInput(
        { ...input, dateTo: "2027-02-29" },
        [seedTheatres[0].id],
        now,
      ),
    ).toThrow();
    expect(() =>
      trackerInput(
        { ...input, theatreIds: [seedTheatres[0].id, seedTheatres[0].id] },
        [seedTheatres[0].id],
        now,
      ),
    ).toThrow();
  });
});
