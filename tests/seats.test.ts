import { expect, it } from "vitest";
import {
  normalizeSeats,
  scoreSeats,
  thresholds,
  type RawRow,
  type RawSeat,
} from "../src/shared/seats";
import { defaultInput } from "../src/shared/model";

const seat = (position: number, options: Partial<RawSeat> = {}): RawSeat => ({
  label: String(position + 1),
  position,
  kind: "standard",
  state: "available",
  section: "main",
  ...options,
});
const row = (depth: number, width: number): RawRow => ({
  label: String(depth),
  depth,
  seats: Array.from({ length: width }, (_, i) => seat(i)),
});

it("normalizes absolute coordinates across uneven rows in physical depth order", () => {
  const normalized = normalizeSeats({
    rows: [
      { label: "A", depth: 4, seats: [seat(2, { x: 2 }), seat(3, { x: 3 })] },
      { label: "J", depth: 0, seats: [seat(0, { x: 0 }), seat(4, { x: 4 })] },
    ],
  });
  expect(
    normalized.map((item) => [
      item.label,
      item.depth,
      item.seats.map((seat) => seat.horizontal),
    ]),
  ).toEqual([
    ["J", 0, [0, 1]],
    ["A", 1, [0.5, 0.75]],
  ]);
  expect(normalizeSeats({ rows: [row(2, 1)] })[0].seats[0].horizontal).toBe(
    0.5,
  );
});

it("favors the requested center and depth on wide and narrow rows", () => {
  const rows = [row(8, 16), row(0, 9), row(4, 12), row(6, 7), row(2, 13)];
  const preferences = defaultInput().preferences;
  expect(scoreSeats({ rows }, 2, preferences)[0].row).toBe("4");
  expect(
    scoreSeats({ rows }, 2, { ...preferences, preset: "Centre-back" })[0].row,
  ).toBe("6");
  expect(
    scoreSeats({ rows }, 2, {
      ...preferences,
      preset: "Anywhere except front and corners",
    }).every((group) => Number(group.row) >= 4),
  ).toBe(true);
});

it("uses physical succession, gaps, sections and restrictive seat types", () => {
  const seats = [
    seat(0),
    seat(2),
    seat(3, { section: "other" }),
    seat(4, { section: "other", kind: "wheelchair" }),
    seat(5, { kind: "companion" }),
    seat(6, { kind: "recliner" }),
    seat(7, { kind: "aisle" }),
    seat(8, { state: "unknown" }),
    seat(9, { state: "unavailable" }),
    seat(10),
    seat(11),
    seat(12, { kind: "unknown" }),
  ];
  expect(
    scoreSeats(
      { rows: [{ label: "R", depth: 1, seats }] },
      2,
      defaultInput().preferences,
    ).map((group) => group.seats),
  ).toEqual([["11", "12"]]);
  expect(
    scoreSeats(
      {
        rows: [
          {
            label: "R",
            depth: 1,
            seats: [seat(6, { kind: "recliner" }), seat(7)],
          },
        ],
      },
      2,
      defaultInput().preferences,
      { ...thresholds, allowRecliners: true },
    ),
  ).toHaveLength(1);
});

it("checks every seat against custom zones and configurable exclusions", () => {
  const map = { rows: [row(1, 9), row(5, 9), row(9, 9)] };
  const preferences = {
    preset: "Custom" as const,
    rows: ["Back" as const],
    horizontal: ["Centre" as const],
    excludeFront: true,
    excludeOuter: true,
  };
  expect(scoreSeats(map, 2, preferences).map((group) => group.seats)).toEqual([
    ["4", "5"],
    ["5", "6"],
  ]);
  expect(
    scoreSeats(map, 3, preferences, { ...thresholds, outer: 0.48 }),
  ).toEqual([]);
});

it("counts seating rows rather than empty aisle bands when excluding the front", () => {
  const rows = [
    "AA",
    "BB",
    "CC",
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
    "G",
    "H",
    "I",
    "J",
    "K",
  ].map((label, index) => ({
    ...row(index < 3 ? index + 1 : index + 3, 12),
    label,
  }));
  rows.push({ label: "aisle", depth: 4, seats: [] });
  const groups = scoreSeats({ rows }, 1, {
    preset: "Custom",
    rows: ["Middle", "Back"],
    horizontal: [],
    excludeFront: true,
    excludeOuter: true,
  });
  expect(groups.length).toBeGreaterThan(0);
  expect(
    groups.some((group) => ["AA", "BB", "CC", "A"].includes(group.row)),
  ).toBe(false);
});
