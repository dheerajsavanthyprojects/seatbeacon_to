import {
  formats,
  horizontalZones,
  localDate,
  presets,
  rowZones,
  type TrackerInput,
} from "../shared/model";
import { record } from "./provider/page-data";

export class InputError extends Error {}
export const validTopic = (topic: unknown): topic is string =>
  typeof topic === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(topic);
const date = (value: unknown): value is string =>
  typeof value === "string" &&
  /^20\d{2}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const time = (value: unknown): value is string =>
  typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
function choices<T>(value: unknown, allowed: readonly T[]): value is T[] {
  return (
    Array.isArray(value) &&
    value.length <= allowed.length &&
    value.every((item) => allowed.includes(item)) &&
    new Set(value).size === value.length
  );
}
export function trackerInput(
  body: unknown,
  theatreIds: string[],
  now = new Date(),
): TrackerInput {
  if (!record(body)) throw new InputError("Enter the tracker configuration.");
  const {
    movie,
    dateFrom,
    dateTo,
    timeFrom,
    timeTo,
    quantity,
    topic,
    expires,
    preferences,
  } = body;
  if (typeof movie !== "string" || !movie.trim() || movie.length > 160)
    throw new InputError("Enter a movie name.");
  if (!choices(body.theatreIds, theatreIds) || !body.theatreIds.length)
    throw new InputError("Select at least one Toronto theatre.");
  if (
    !date(dateFrom) ||
    !date(dateTo) ||
    dateTo < dateFrom ||
    dateTo < localDate(now) ||
    Date.parse(dateTo) - Date.parse(dateFrom) > 30 * 86400000
  )
    throw new InputError(
      "Choose a current or future date range of up to 31 days.",
    );
  if (!date(expires) || expires < dateFrom || expires < localDate(now))
    throw new InputError("Set expiry on or after the first date and today.");
  if (!time(timeFrom) || !time(timeTo) || timeFrom > timeTo)
    throw new InputError("Choose a valid time window in Toronto time.");
  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 12
  )
    throw new InputError("Choose 1 to 12 adjacent seats.");
  if (!choices(body.formats, formats))
    throw new InputError("Choose supported formats.");
  if (
    !record(preferences) ||
    typeof preferences.preset !== "string" ||
    !presets.some((p) => p === preferences.preset) ||
    !choices(preferences.rows, rowZones) ||
    !choices(preferences.horizontal, horizontalZones) ||
    typeof preferences.excludeFront !== "boolean" ||
    typeof preferences.excludeOuter !== "boolean"
  )
    throw new InputError("Choose valid seat preferences.");
  if (topic !== "" && !validTopic(topic))
    throw new InputError(
      "Enter a valid ntfy topic or leave it blank for the default.",
    );
  return {
    movie: movie.trim(),
    theatreIds: body.theatreIds,
    dateFrom,
    dateTo,
    timeFrom,
    timeTo,
    quantity,
    formats: body.formats,
    expires,
    topic,
    preferences: {
      preset: preferences.preset as TrackerInput["preferences"]["preset"],
      rows: preferences.rows,
      horizontal: preferences.horizontal,
      excludeFront: preferences.excludeFront,
      excludeOuter: preferences.excludeOuter,
    },
  };
}
