import { mkdir, writeFile } from "node:fs/promises";
import {
  fetchPublic,
  ProviderError,
  publicUrl,
} from "../src/worker/provider/http";
import { links, objects, pageData } from "../src/worker/provider/page-data";

const input = process.argv[2];
if (!input || !/^https:\/\//i.test(input) || !publicUrl(input)) {
  console.error(
    "Usage: npm run diagnose -- https://www.cineplex.com/theatre/example",
  );
  process.exit(1);
}

function routeShape(url: URL) {
  return url.pathname
    .split("/")
    .filter(Boolean)
    .map((part, index) =>
      index === 0 &&
      /^(?:theatres?|movies?|showtimes?|ticketing|booking|seats?|purchase|en|api)$/i.test(
        part,
      )
        ? part.toLowerCase()
        : ":segment",
    )
    .join("/");
}

try {
  const response = await fetchPublic(input);
  const roots = response.blocked ? [] : pageData(response.body);
  const candidateKeys = new Set<string>();
  const recordCounts = { showtimes: 0, seatRecords: 0, theatres: 0 };
  for (const root of roots)
    for (const obj of objects(root)) {
      for (const key of Object.keys(obj)) {
        if (
          /^(?:props|pageProps|data|items|movies?|theatres?|cinemas?|performances?|screenings?|sessions?|showtimes?|auditoriums?|seatMap|sections?|rows?|seats?|bookingUrl|purchaseUrl|showtimeId|performanceId|theatreId|cinemaId|start(?:sAt|Date|Time)|seatNumber|rowLabel|availability|status|type|format|formats|attributes|position|aisle|orientation|screenAt|metadata|result|@type)$/i.test(
            key,
          )
        )
          candidateKeys.add(key);
      }
      if (
        "showtimeId" in obj ||
        "performanceId" in obj ||
        obj["@type"] === "ScreeningEvent"
      )
        recordCounts.showtimes++;
      if ("seatNumber" in obj || ("position" in obj && "status" in obj))
        recordCounts.seatRecords++;
      if ("theatreId" in obj || obj["@type"] === "MovieTheater")
        recordCounts.theatres++;
    }
  const file = `diagnostics/cineplex-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const shapes = roots.flatMap((root) =>
    [...objects(root)].flatMap((obj) => {
      const keys = Object.keys(obj);
      return keys.some((key) =>
        /^(?:pageProps|theatreId|filmId|locationId|movieId|seatMap|auditoriums|showTimeId|vistaSessionId)$/i.test(
          key,
        ),
      )
        ? [
            keys
              .filter((key) => /^[a-z][a-zA-Z]{1,34}$/.test(key))
              .sort()
              .join(", "),
          ]
        : [];
    }),
  );
  const report = {
    status: response.status,
    blocked: response.blocked,
    host: response.url.hostname,
    route: routeShape(response.url),
    contentType: [
      "text/html",
      "application/json",
      "application/ld+json",
    ].includes(response.contentType)
      ? response.contentType
      : "other",
    bytes: Buffer.byteLength(response.body),
    structuredDocuments: roots.length,
    candidateKeys: [...candidateKeys].sort(),
    recordCounts,
    recordShapes: [...new Set(shapes)].slice(0, 24),
    linkedRoutes: response.blocked
      ? []
      : [
          ...new Set(
            links(response.body, response.url.href)
              .map(({ url }) => routeShape(url))
              .filter((path) => !path.startsWith(":")),
          ),
        ].slice(0, 25),
  };
  await mkdir("diagnostics", { recursive: true });
  await writeFile(file, JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
  });
  console.log(
    `HTTP ${response.status}${response.blocked ? " (blocked)" : ""}. Sanitized report saved to ${file}.`,
  );
  if (response.blocked || response.status >= 400) process.exitCode = 2;
} catch (error) {
  console.error(
    error instanceof ProviderError
      ? error.message
      : "Diagnostic could not be completed.",
  );
  process.exitCode = 1;
}
