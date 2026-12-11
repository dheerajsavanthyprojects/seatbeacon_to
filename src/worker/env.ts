export type Env = {
  DB: D1Database;
  ASSETS?: Fetcher;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  LOCAL_HTTP_SESSION?: string;
  NTFY_TOPIC?: string;
  NTFY_TEST_DELIVERY?: string;
  BROWSERLESS_TOKEN?: string;
  BROWSERLESS_DAILY_LIMIT?: string;
  CINEPLEX_PROVIDER?: string;
  CATALOG_PROVIDER?: string;
  NOTIFICATION_COOLDOWN_MINUTES?: string;
  NOTIFICATION_SCORE_IMPROVEMENT?: string;
  SEAT_THRESHOLDS?: string;
};

export function integerSetting(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
) {
  const parsed = value === undefined || value === "" ? fallback : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : fallback;
}
