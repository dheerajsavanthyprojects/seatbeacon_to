export const formats = [
  "Regular",
  "IMAX",
  "IMAX 70mm",
  "UltraAVX",
  "Dolby Atmos",
  "VIP",
  "3D",
  "D-BOX",
  "ScreenX",
] as const;
export type Format = (typeof formats)[number];
export const presets = [
  "Best available",
  "Centre-middle",
  "Centre-back",
  "Anywhere except front and corners",
  "Custom",
] as const;
export const rowZones = ["Front", "Middle", "Back"] as const;
export const horizontalZones = ["Left", "Centre", "Right"] as const;
export type Health =
  | "working"
  | "no matches"
  | "blocked"
  | "parsing failure"
  | "notification failure"
  | "seat map unavailable"
  | "provider unavailable";
export type TrackerStatus = "active" | "paused" | "expired" | "successful";
export type Theatre = {
  id: string;
  name: string;
  url?: string;
  cineplexId?: string;
  area: string;
};
export type Movie = { id: string; name: string; url?: string };
export type Preferences = {
  preset: (typeof presets)[number];
  rows: (typeof rowZones)[number][];
  horizontal: (typeof horizontalZones)[number][];
  excludeFront: boolean;
  excludeOuter: boolean;
};
export type TrackerInput = {
  movie: string;
  theatreIds: string[];
  dateFrom: string;
  dateTo: string;
  timeFrom: string;
  timeTo: string;
  quantity: number;
  formats: Format[];
  preferences: Preferences;
  topic: string;
  expires: string;
};
export type Screening = {
  id: string;
  movie: string;
  theatreId: string;
  theatre: string;
  startsAt: string;
  formats: Format[];
  bookingUrl: string;
};
export type Group = { row: string; seats: string[]; score: number };
export type Match = Screening & {
  groups: Group[];
  seatState:
    | "available"
    | "no qualifying seats"
    | "seat map unavailable"
    | "blocked"
    | "parsing failure"
    | "provider unavailable";
};
export type Run = {
  id: string;
  checkedAt: string;
  health: Health;
  message: string;
};
export type Tracker = TrackerInput & {
  id: string;
  status: TrackerStatus;
  health: Health | null;
  lastCheck: string | null;
  matches: Match[];
};
export type Dashboard = {
  trackers: Tracker[];
  theatres: Theatre[];
  movies: Movie[];
  nextCheck: string;
  mockProvider?: boolean;
};
export const seedTheatres: Theatre[] = [
  {
    id: "scotiabank-toronto",
    name: "Scotiabank Theatre Toronto",
    area: "Entertainment District",
  },
  {
    id: "yonge-dundas",
    name: "Cineplex Cinemas Yonge-Dundas and VIP",
    area: "Downtown",
  },
  {
    id: "varsity",
    name: "Cineplex Odeon Varsity and VIP Cinemas",
    area: "Yorkville",
  },
  {
    id: "yonge-eglinton",
    name: "Cineplex Cinemas Yonge-Eglinton and VIP",
    area: "Midtown",
  },
  { id: "yorkdale", name: "Cineplex Cinemas Yorkdale", area: "North York" },
  {
    id: "queensway",
    name: "Cineplex Cinemas Queensway and VIP",
    area: "Etobicoke",
  },
  { id: "beaches", name: "Cineplex Cinemas Beaches", area: "The Beaches" },
  {
    id: "empress-walk",
    name: "Cineplex Cinemas Empress Walk",
    area: "North York",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-empress-walk",
  },
  {
    id: "fairview-mall",
    name: "Cineplex Cinemas Fairview Mall",
    area: "North York",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-fairview-mall",
  },
  {
    id: "don-mills",
    name: "Cineplex VIP Cinemas Don Mills (age restricted 19+)",
    area: "North York",
    url: "https://www.cineplex.com/theatre/cineplex-vip-cinemas-don-mills-age-restricted-19",
  },
  {
    id: "scarborough",
    name: "Cineplex Cinemas Scarborough",
    area: "Scarborough",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-scarborough",
  },
  {
    id: "eglinton-town-centre",
    name: "Cineplex Odeon Eglinton Town Centre Cinemas",
    area: "Scarborough",
    url: "https://www.cineplex.com/theatre/cineplex-odeon-eglinton-town-centre-cinemas",
  },
  {
    id: "vaughan",
    name: "Cineplex Cinemas Vaughan",
    area: "Vaughan",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-vaughan",
  },
  {
    id: "markham",
    name: "Cineplex Cinemas Markham and VIP",
    area: "Markham",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-markham-and-vip",
  },
  {
    id: "richmond-hill",
    name: "SilverCity Richmond Hill Cinemas",
    area: "Richmond Hill",
    url: "https://www.cineplex.com/theatre/silvercity-richmond-hill-cinemas",
  },
  {
    id: "pickering",
    name: "Cineplex Cinemas Pickering and VIP",
    area: "Pickering",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-pickering-and-vip",
  },
  {
    id: "ajax",
    name: "Cineplex Odeon Ajax Cinemas",
    area: "Ajax",
    url: "https://www.cineplex.com/theatre/cineplex-odeon-ajax-cinemas",
  },
  {
    id: "courtney-park",
    name: "Cineplex Cinemas Courtney Park",
    area: "Mississauga",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-courtney-park",
  },
  {
    id: "winston-churchill",
    name: "Cineplex Cinemas Winston Churchill & VIP",
    area: "Oakville",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-winston-churchill-vip",
  },
  {
    id: "oakville",
    name: "Cineplex Cinemas Oakville and VIP",
    area: "Oakville",
    url: "https://www.cineplex.com/theatre/cineplex-cinemas-oakville-and-vip",
  },
];
export const toronto = "America/Toronto";
const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: toronto,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: toronto,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const localDate = (date = new Date()) => dateFormatter.format(date);
export const localTime = (date: Date) => timeFormatter.format(date);
export const formatToronto = (
  value: string,
  options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
) =>
  new Intl.DateTimeFormat("en-CA", { ...options, timeZone: toronto }).format(
    new Date(value),
  );
export const nextCheck = (now = Date.now()) =>
  new Date((Math.floor(now / 300000) + 1) * 300000).toISOString();
export const isExpired = (
  tracker: Pick<TrackerInput, "expires" | "dateTo">,
  now = new Date(),
) => tracker.expires < localDate(now) || tracker.dateTo < localDate(now);
export const screeningExpired = (
  screening: Pick<Screening, "startsAt">,
  now = Date.now(),
) => Date.parse(screening.startsAt) <= now;

export function defaultInput(): TrackerInput {
  const today = localDate();
  return {
    movie: "",
    theatreIds: [],
    dateFrom: today,
    dateTo: today,
    timeFrom: "12:00",
    timeTo: "23:59",
    quantity: 2,
    formats: [],
    preferences: {
      preset: "Centre-middle",
      rows: [],
      horizontal: [],
      excludeFront: false,
      excludeOuter: false,
    },
    topic: "",
    expires: today,
  };
}
