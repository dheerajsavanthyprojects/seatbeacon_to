import { integerSetting, type Env } from "../env";
import { boundedText, challenge, ProviderError, publicUrl } from "./http";

// This runs in Browserless, not in the Worker. It uses the public theatre UI
// and records only the showtime response the page itself requests.
const showtimeActions = String.raw`
  const captures = [];
  let stage = 'page load';
  let blocked = false;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const target = new URL(request.url());
    const allowed = target.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*cineplex\.com$/i.test(target.hostname)
      && ['GET','HEAD','OPTIONS'].includes(request.method())
      && !/\/(?:ticketing|checkout|login|sign-in|reserve|cart|Account)(?:\/|$)/i.test(target.pathname);
    void (allowed ? request.continue() : request.abort()).catch(()=>{});
  });
  page.on('response', async (response) => {
    const target = new URL(response.url());
    if (target.hostname !== 'apis.cineplex.com' || !/\/theatrical\/api\/v1\/showtimes\/?$/i.test(target.pathname)) return;
    if ([401,403,429,451].includes(response.status())) { blocked = true; return; }
    if (!response.ok()) return;
    try {
      const payload = await response.json();
      if (Array.isArray(payload)) captures.push({
        date: target.searchParams.get('date') || target.searchParams.get('startDate') || '',
        theatreId: target.searchParams.get('locationId') || target.searchParams.get('theatreId') || '',
        payload
      });
    } catch {}
  });
  const results = (state) => ({state,captures,stage});
  const initial = await page.goto(url,{waitUntil:'domcontentloaded',timeout:6000});
  if (!initial || [401,403,429,451].includes(initial.status())) return results('blocked');
  if (!initial.ok()) return results('unavailable');
  if (/just a moment|access denied|request blocked/i.test(await page.title())
      || await page.$('iframe[title*="CAPTCHA" i]')) return results('blocked');
  const wait = (ms) => new Promise((resolve)=>setTimeout(resolve,ms));
  const clickButton = (pattern) => page.evaluate((pattern)=>{
    const regex = new RegExp(pattern,'i');
    const buttons = [...document.querySelectorAll('button,[role=button]')];
    const button = buttons.find((item)=>item.getClientRects().length && !item.matches('[disabled],[aria-disabled=true]')
      && regex.test((item.getAttribute('aria-label') || item.textContent || '').trim()));
    if (!button) return false;
    button.click();
    return true;
  },pattern);
  await wait(1200);
  const theatreInfo = await page.evaluate(()=>{
    try {
      const find=(value)=> {
        if(!value || typeof value!=='object')return '';
        if(typeof value.theatreName==='string' && value.theatreId)return {name:value.theatreName,id:String(value.theatreId)};
        for(const child of Object.values(value)){const name=find(child);if(name)return name;}
        return '';
      };
      return find(JSON.parse(document.querySelector('#__NEXT_DATA__').textContent).props.pageProps);
    }catch{return '';}
  });
  if (!theatreInfo) return results('unavailable');
  const theatreName=theatreInfo.name;
  stage = 'theatre selection';
  await clickButton('^Theatre');
  await wait(300);
  const search = await page.$('input[placeholder="Search by theatres or cities"]');
  if (!search) return results('unavailable');
  await search.type(theatreName);
  await wait(1000);
  const picked = await page.evaluate((name)=>{
    const item=[...document.querySelectorAll('button,[role=button],[role=option]')].find(item=>item.getClientRects().length && (item.textContent||'').includes(name) && !item.textContent.includes('Watch trailer'));
    if(!item)return false;
    item.click();return true;
  },theatreName);
  if(!picked)return results('unavailable');
  await wait(600);
  const hasDate = () => captures.some((item)=>(!item.payload.length && item.date.slice(0,10)===date && item.theatreId===theatreInfo.id) || item.payload.some((theatre)=>theatre.theatre === theatreName && Array.isArray(theatre.dates) && theatre.dates.some((entry)=>String(entry.startDate || '').slice(0,10) === date)));
  if (!blocked && !hasDate()) {
    stage = 'date selection';
    if (!blocked && !hasDate()) {
      const selected = await page.evaluate(({date, labels})=>{
        const candidates = [...document.querySelectorAll('button,[role=button],[role=tab],[role=option],input[type=date]')];
        const item = candidates.find((item)=>{
          if (!item.getClientRects().length || item.matches('[disabled],[aria-disabled=true]')) return false;
          const full = [item.getAttribute('data-date'),item.getAttribute('datetime'),item.value,item.getAttribute('aria-label'),item.textContent];
          return full.some((label)=>{
            const value = (label || '').trim().toLowerCase().replace(/[,.]/g,'').replace(/\s+/g,' ');
            return value === date || labels.includes(value) || labels.some(label=>value.endsWith(label));
          });
        });
        if (!item || item instanceof HTMLInputElement) return false;
        item.click();
        return true;
      },{date,labels});
      if (!selected && !blocked && !hasDate()) {
        await clickButton('^(?:(?:select|choose|change) (?:a )?date|showtime date|DateToday.*|Date[A-Za-z].*)$');
        await wait(300);
        await page.evaluate(({labels})=>{
          const button=[...document.querySelectorAll('button,[role=option]')].find(item=>item.getClientRects().length && labels.some(label=>(item.textContent||'').trim().toLowerCase().replace(/[,.]/g,'').replace(/\s+/g,' ').endsWith(label)));
          button?.click();
        },{labels});
      }
    }
    for (let attempt=0;attempt<9 && !blocked && !hasDate();attempt++) await wait(325);
  }
  if (blocked) return results('blocked');
  return results(hasDate() ? 'working' : 'unavailable');
`;

export class Browserless {
  private limited = false;
  constructor(
    private env: Env,
    private fetcher: typeof fetch,
  ) {}

  private async request(
    endpoint: "function" | "content",
    resource: string,
    payload: string,
    contentType: string,
  ) {
    if (!this.env.BROWSERLESS_TOKEN) return;
    if (this.limited)
      throw new ProviderError(
        "provider unavailable",
        "Browserless is unavailable for this check.",
      );
    const now = Date.now();
    const startOfDay = Math.floor(now / 86400000) * 86400000;
    const budget = integerSetting(this.env.BROWSERLESS_DAILY_LIMIT, 10, 0, 200);
    const inserted = await this.env.DB.prepare(
      `
      INSERT INTO browserless_limits(resource,attempted_at)
      SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM browserless_limits WHERE resource=? AND attempted_at>?)
      AND (SELECT COUNT(*) FROM browserless_limits WHERE attempted_at>=?) < ?`,
    )
      .bind(resource, now, resource, now - 15 * 60000, startOfDay, budget)
      .run();
    if (!inserted.meta.changes) {
      const previous = await this.env.DB.prepare(
        "SELECT attempted_at FROM browserless_limits WHERE resource=? ORDER BY attempted_at DESC LIMIT 1",
      )
        .bind(resource)
        .first<{ attempted_at: number }>();
      throw new ProviderError(
        "provider unavailable",
        previous && previous.attempted_at > now - 15 * 60000
          ? "Rendered showtime check is cooling down. Next attempt after " +
              new Date(previous.attempted_at + 15 * 60000).toISOString() +
              "."
          : "The configured Browserless daily attempt limit has been reached.",
      );
    }
    const url = new URL(`https://production-sfo.browserless.io/${endpoint}`);
    url.searchParams.set("token", this.env.BROWSERLESS_TOKEN);
    url.searchParams.set("timeout", "16000");
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: payload,
        redirect: "manual",
        signal: AbortSignal.timeout(18000),
      });
    } catch {
      throw new ProviderError(
        "provider unavailable",
        "Browserless could not complete its request.",
      );
    }
    const sourceStatus = Number(response.headers.get("X-Response-Code"));
    if (
      response.status === 429 ||
      response.status === 401 ||
      response.status === 403
    )
      this.limited = true;
    if ([401, 403, 429, 451].includes(sourceStatus)) {
      throw new ProviderError(
        "blocked",
        "Cineplex blocked the rendered request.",
      );
    }
    const sourceUrl = response.headers.get("X-Response-URL");
    if (
      sourceUrl &&
      (!publicUrl(sourceUrl) ||
        /\/(?:login|sign-in|signin|authenticate)(?:\/|$)/i.test(
          new URL(sourceUrl).pathname,
        ))
    ) {
      throw new ProviderError(
        "blocked",
        "The rendered page redirected outside the public flow.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError(
        "provider unavailable",
        "Browserless returned an error or exhausted its allowance.",
      );
    }
    const body = await boundedText(response);
    if (challenge(body))
      throw new ProviderError("blocked", "Cineplex returned a challenge page.");
    return body;
  }

  async showtimes(url: string, resource: string, date: string) {
    const label = new Date(date + "T12:00:00Z");
    const labels = [
      { weekday: "long", month: "long", day: "numeric" },
      { weekday: "short", month: "short", day: "numeric" },
      { month: "long", day: "numeric", year: "numeric" },
      { month: "long", day: "numeric" },
      { month: "short", day: "numeric" },
    ].map((options) =>
      new Intl.DateTimeFormat("en-CA", {
        ...options,
        timeZone: "UTC",
      } as Intl.DateTimeFormatOptions)
        .format(label)
        .toLowerCase()
        .replace(/[,.]/g, ""),
    );
    const dayPattern =
      "^(?:" +
      labels.map((value) => value.replace(/[^a-z0-9 ]/gi, "")).join("|") +
      ")$";
    const code = `export default async ({page}) => {
      const {url, date, labels, dayPattern} = ${JSON.stringify({ url, date, labels, dayPattern })};
      ${showtimeActions}
    };`;
    const result = await this.request(
      "function",
      resource,
      code,
      "application/javascript",
    );
    if (!result) return;
    const data = JSON.parse(result) as {
      state: string;
      stage?: string;
      captures: { date: string; payload: unknown[] }[];
    };
    if (data.state === "blocked")
      throw new ProviderError(
        "blocked",
        "Cineplex blocked the rendered showtime flow.",
      );
    if (data.state !== "working")
      throw new ProviderError(
        "parsing failure",
        "Cineplex showtime discovery could not complete " +
          (["page load", "theatre selection", "date selection"].includes(
            data.stage ?? "",
          )
            ? data.stage
            : "page navigation") +
          ".",
      );
    return JSON.stringify(
      data.captures
        .filter(
          (entry) =>
            entry.date.slice(0, 10) === date || entry.payload.length > 0,
        )
        .flatMap((entry) => entry.payload),
    );
  }

  async content(url: string, id: string) {
    return this.request(
      "content",
      "screening:" + id,
      JSON.stringify({
        url,
        gotoOptions: { waitUntil: "networkidle2", timeout: 10000 },
      }),
      "application/json",
    );
  }
}
