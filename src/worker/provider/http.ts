export const cineplex = "https://www.cineplex.com";
const allowed = /^(?:[a-z0-9-]+\.)*cineplex\.com$/i;
export function publicUrl(input: string, base = cineplex): URL | undefined {
  try {
    const url = new URL(input, base);
    if (
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      allowed.test(url.hostname)
    ) {
      url.hash = "";
      return url;
    }
  } catch {
    /* Invalid link. */
  }
}

export type ProviderState =
  | "blocked"
  | "parsing failure"
  | "seat map unavailable"
  | "provider unavailable";
export class ProviderError extends Error {
  constructor(
    public state: ProviderState,
    message: string,
  ) {
    super(message);
  }
}

export function challenge(body: string) {
  return (
    /\b(?:captcha challenge|verify (?:that )?you are human|attention required!\s*\|\s*cloudflare|just a moment\.\.\.<\/title>|access denied<\/title>|_cf_chl_opt|cf-chl-widget|perimeterx captcha)\b/i.test(
      body,
    ) ||
    /<title[^>]*>\s*(?:access denied|just a moment\.\.\.|request blocked|403 forbidden)\s*<\/title>/i.test(
      body,
    )
  );
}

export type PublicResponse = {
  url: URL;
  status: number;
  contentType: string;
  body: string;
  blocked: boolean;
};

export async function fetchPublic(
  input: string,
  fetcher: typeof fetch = fetch,
): Promise<PublicResponse> {
  let url = publicUrl(input);
  for (let redirects = 0; url && redirects < 4; redirects++) {
    const signal = AbortSignal.timeout(8000);
    let response: Response;
    try {
      response = await fetcher(url, {
        redirect: "manual",
        signal,
        headers: { Accept: "text/html, application/json;q=0.9" },
      });
    } catch {
      throw new ProviderError(
        "provider unavailable",
        "Cineplex request timed out or could not connect.",
      );
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      url = location ? publicUrl(location, url.href) : undefined;
      continue;
    }
    const body = await boundedText(response);
    const blocked =
      [401, 403, 407, 429, 451].includes(response.status) ||
      response.headers.get("cf-mitigated") === "challenge" ||
      challenge(body) ||
      /\/(?:login|sign-in|signin|authenticate)(?:\/|$)/i.test(url.pathname);
    return {
      url,
      status: response.status,
      contentType: response.headers.get("content-type")?.split(";")[0] ?? "",
      body,
      blocked,
    };
  }
  throw new ProviderError(
    "blocked",
    "Cineplex redirected outside the public flow.",
  );
}

export async function boundedText(response: Response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 3_000_000)
        throw new ProviderError(
          "parsing failure",
          "Provider response exceeded the size limit.",
        );
      result += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(
      "provider unavailable",
      "Provider response could not be read.",
    );
  } finally {
    reader.releaseLock();
  }
}
