import type { TrackerInput } from "./model";

export function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function distance(a: string, b: string) {
  const table = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  table[0] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      table[i][j] = Math.min(
        table[i - 1][j] + 1,
        table[i][j - 1] + 1,
        table[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        table[i][j] = Math.min(table[i][j], table[i - 2][j - 2] + 1);
      }
    }
  }
  return table[a.length][b.length];
}

export function similarity(a: string, b: string) {
  a = normalize(a);
  b = normalize(b);
  if (!a || !b) return 0;
  return 1 - distance(a, b) / Math.max(a.length, b.length);
}

export function fuzzyRank<T>(
  items: T[],
  query: string,
  label: (item: T) => string,
) {
  const search = normalize(query);
  if (!search) return items;
  return items
    .map((item) => {
      const title = normalize(label(item));
      const score =
        title === search
          ? 2
          : title.includes(search)
            ? 1 + search.length / title.length
            : Math.max(
                similarity(search, title),
                ...title
                  .split(" ")
                  .map((word) => similarity(search, word) * 0.85),
              );
      return { item, score, title };
    })
    .filter(({ score }) => score >= 0.55)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .map(({ item }) => item);
}

export function parseQuickFill(
  text: string,
  input: TrackerInput,
): TrackerInput {
  const words = normalize(text);
  const positive = words.replace(
    /\b(?:no|not|exclude|except|avoid) (?:the )?(?:front(?: rows?)?|outer(?: seats?)?|corner(?:s| seats?)?)/g,
    "",
  );
  const counts: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
  };
  const count = words.match(
    /\b(1[0-2]|[1-9]|one|two|three|four|five|six|seven|eight) (?:adjacent )?(?:(?:centre|center|left|right) )?seats?\b/,
  )?.[1];
  const rows = (["Front", "Middle", "Back"] as const).filter((zone) =>
    new RegExp(`\\b${zone.toLowerCase()}\\b`).test(positive),
  );
  const horizontal = (["Left", "Centre", "Right"] as const).filter((zone) =>
    new RegExp(
      zone === "Centre" ? "\\bcent(?:re|er)\\b" : `\\b${zone.toLowerCase()}\\b`,
    ).test(positive),
  );
  const excludeFront =
    /\b(?:no|not|exclude|except|avoid) (?:the )?front\b/.test(words);
  const excludeOuter =
    /\b(?:no|not|exclude|except|avoid) (?:the )?(?:outer|corners?)\b/.test(
      words,
    );
  return {
    ...input,
    quantity: count ? (counts[count] ?? Number(count)) : input.quantity,
    preferences:
      rows.length || horizontal.length || excludeFront || excludeOuter
        ? { preset: "Custom", rows, horizontal, excludeFront, excludeOuter }
        : input.preferences,
  };
}
