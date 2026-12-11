import { publicUrl } from "./http";

export type RecordData = Record<string, unknown>;
export const record = (value: unknown): value is RecordData =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const str = (value: unknown) =>
  typeof value === "string"
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : "";
export const decode = (value: string) =>
  value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:x27|39);|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
export function attributes(tag: string) {
  const entries = [
    ...tag.matchAll(/([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g),
  ];
  return Object.fromEntries(
    entries.map((match) => [
      match[1].toLowerCase(),
      decode(match[2] ?? match[3] ?? match[4]),
    ]),
  );
}

export function pageData(body: string) {
  const roots: unknown[] = [];
  const parse = (chunk: string) => {
    try {
      roots.push(JSON.parse(chunk));
    } catch {
      /* Some script tags contain executable code. */
    }
  };
  if (/^\s*[\[{]/.test(body)) parse(body);
  for (const match of body.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
  )) {
    const attrs = attributes(match[1]);
    if (
      attrs.id === "__NEXT_DATA__" ||
      /^application\/(?:ld\+)?json$/i.test(attrs.type ?? "")
    )
      parse(match[2]);
  }
  return roots;
}

export function* objects(root: unknown, depth = 0): Generator<RecordData> {
  if (depth > 30) return;
  if (Array.isArray(root)) {
    for (const item of root) yield* objects(item, depth + 1);
  } else if (record(root)) {
    yield root;
    for (const value of Object.values(root)) yield* objects(value, depth + 1);
  }
}

export function links(body: string, base: string) {
  return [...body.matchAll(/<(?:a|link)\b([^>]*)>/gi)].flatMap((match) => {
    const attrs = attributes(match[1]);
    const url = attrs.href && publicUrl(attrs.href, base);
    return url ? [{ attrs, url }] : [];
  });
}
