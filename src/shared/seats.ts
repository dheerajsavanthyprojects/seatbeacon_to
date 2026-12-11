import type { Group, Preferences } from "./model";

export type RawSeat = {
  label: string;
  position: number;
  x?: number;
  section: string;
  kind:
    "standard" | "recliner" | "wheelchair" | "companion" | "aisle" | "unknown";
  state: "available" | "unavailable" | "unknown";
};
export type RawRow = { label: string; depth: number; seats: RawSeat[] };
export type SeatMap = { rows: RawRow[] };
type Seat = RawSeat & { horizontal: number };
type Row = { label: string; depth: number; seats: Seat[] };

export const thresholds = {
  centre: [0.3, 0.7],
  middle: [0.4, 0.7],
  back: [0.6, 0.9],
  frontEnd: 0.3,
  outer: 0.15,
  rowZones: [1 / 3, 2 / 3],
  allowRecliners: false,
};
export type SeatThresholds = typeof thresholds;
const scaled = (n: number, min: number, max: number) =>
  min === max ? 0.5 : (n - min) / (max - min);
const bounds = (values: number[]) =>
  [Math.min(...values), Math.max(...values)] as const;

export function normalizeSeats(map: SeatMap): Row[] {
  const rows = map.rows
    .filter((row) => Number.isFinite(row.depth))
    .sort((a, b) => a.depth - b.depth);
  if (!rows.length) return [];
  const depth = bounds(rows.map((row) => row.depth));
  const allSeats = rows.flatMap((row) => row.seats);
  const hasGlobalX =
    allSeats.length > 0 && allSeats.every((seat) => Number.isFinite(seat.x));
  const auditorium = hasGlobalX
    ? bounds(allSeats.map((seat) => seat.x!))
    : undefined;
  return rows.map((row) => {
    const seats = row.seats
      .filter((seat) => Number.isSafeInteger(seat.position))
      .sort((a, b) => a.position - b.position);
    const scale = auditorium ?? bounds(seats.map((seat) => seat.position));
    return {
      label: row.label,
      depth: scaled(row.depth, ...depth),
      seats: seats.map((seat) => ({
        ...seat,
        horizontal: scaled(auditorium ? seat.x! : seat.position, ...scale),
      })),
    };
  });
}

export function scoreSeats(
  map: SeatMap,
  quantity: number,
  preferences: Preferences,
  config = thresholds,
): Group[] {
  if (quantity < 1 || !Number.isInteger(quantity)) return [];
  const rows = normalizeSeats(map);
  const groups: Group[] = [];
  const custom = preferences.preset === "Custom";
  const avoid = preferences.preset === "Anywhere except front and corners";
  const preferredRow = preferences.preset === "Centre-back" ? 0.75 : 0.55;
  const depthRange =
    preferences.preset === "Centre-middle"
      ? config.middle
      : preferences.preset === "Centre-back"
        ? config.back
        : undefined;
  for (const row of rows) {
    const rowZone =
      row.depth < config.rowZones[0]
        ? "Front"
        : row.depth < config.rowZones[1]
          ? "Middle"
          : "Back";
    if (
      (avoid || (custom && preferences.excludeFront)) &&
      row.depth < config.frontEnd
    )
      continue;
    if (
      custom &&
      preferences.rows.length &&
      !preferences.rows.includes(rowZone)
    )
      continue;
    if (
      row.seats.some(
        (s, i) => i > 0 && s.position === row.seats[i - 1].position,
      )
    )
      continue;
    for (let start = 0; start <= row.seats.length - quantity; start++) {
      const group = row.seats.slice(start, start + quantity);
      if (
        !group.every((seat, i) => {
          const x = seat.horizontal;
          const horizontal =
            x < config.centre[0]
              ? "Left"
              : x > config.centre[1]
                ? "Right"
                : "Centre";
          return (
            seat.state === "available" &&
            (seat.kind === "standard" ||
              (config.allowRecliners && seat.kind === "recliner")) &&
            !!seat.label &&
            seat.section === group[0].section &&
            seat.position === group[0].position + i &&
            (!(avoid || (custom && preferences.excludeOuter)) ||
              (x >= config.outer && x <= 1 - config.outer)) &&
            (!custom ||
              !preferences.horizontal.length ||
              preferences.horizontal.includes(horizontal))
          );
        })
      )
        continue;
      const center =
        group.reduce((sum, seat) => sum + seat.horizontal, 0) / quantity;
      const offCentre = Math.abs(center - 0.5);
      const offDepth = Math.abs(row.depth - preferredRow);
      const outside =
        depthRange && (row.depth < depthRange[0] || row.depth > depthRange[1]);
      const outsideCentre =
        depthRange && (center < config.centre[0] || center > config.centre[1]);
      const score = Math.max(
        0,
        Math.round(
          100 -
            offCentre * 75 -
            offDepth * 45 -
            (outside ? 10 : 0) -
            (outsideCentre ? 8 : 0),
        ),
      );
      groups.push({
        row: row.label,
        seats: group.map((seat) => seat.label),
        score,
      });
    }
  }
  return groups.sort(
    (a, b) =>
      b.score - a.score ||
      a.row.localeCompare(b.row, undefined, { numeric: true }) ||
      a.seats[0].localeCompare(b.seats[0], undefined, { numeric: true }),
  );
}
