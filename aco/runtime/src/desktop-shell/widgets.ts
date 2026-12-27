// oxlint-disable effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- Desktop widgets fetch public services outside Effect.
/**
 * 06 · 6.10 小组件 and the 公网出口 window: where this computer reaches the internet from, the
 * weather there (or in the city you set), and what comes next (calendar events and bots'
 * scheduled runs). Every outside call has a timeout and a cache; failures are reported, never
 * guessed.
 */
import type {
  DesktopAgenda,
  DesktopAgendaItem,
  DesktopEgress,
  DesktopWeather,
} from "@t3tools/pac-contracts";

import { isRecord, PacHttpError } from "../util.ts";

export type FetchLike = (input: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const EGRESS_TTL_MS = 10 * 60_000;
const EGRESS_FAILURE_TTL_MS = 60_000;
const WEATHER_TTL_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    return await response.json();
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error(`${new URL(url).host} did not answer in time`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : undefined;

type EgressFields = Omit<Extract<DesktopEgress, { ok: true }>, "ok" | "checkedAt" | "source">;

/** "What is my IP" services, tried in order. Neither needs a key. */
export const EGRESS_SOURCES: ReadonlyArray<{
  name: string;
  url: string;
  parse: (body: unknown) => EgressFields | undefined;
}> = [
  {
    name: "ipinfo.io",
    url: "https://ipinfo.io/json",
    parse: (body) => {
      if (!isRecord(body) || !text(body.ip)) return undefined;
      const [lat, lon] = (text(body.loc) ?? "").split(",").map(Number);
      return compact({
        ip: text(body.ip)!,
        city: text(body.city),
        region: text(body.region),
        country: text(body.country),
        org: text(body.org),
        timezone: text(body.timezone),
        latitude: Number.isFinite(lat) ? lat : undefined,
        longitude: Number.isFinite(lon) ? lon : undefined,
      });
    },
  },
  {
    name: "ip.sb",
    url: "https://api.ip.sb/geoip",
    parse: (body) => {
      if (!isRecord(body) || !text(body.ip)) return undefined;
      return compact({
        ip: text(body.ip)!,
        city: text(body.city),
        region: text(body.region),
        country: text(body.country_code) ?? text(body.country),
        org: text(body.organization) ?? text(body.isp),
        timezone: text(body.timezone),
        latitude: number(body.latitude),
        longitude: number(body.longitude),
      });
    },
  },
];

/** Drops the fields a service left out (exactOptionalPropertyTypes). */
function compact(
  value: { ip: string } & Record<string, string | number | undefined>,
): EgressFields {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as unknown as EgressFields;
}

export class EgressProbe {
  private cached: { value: DesktopEgress; until: number } | undefined;
  private pending: Promise<DesktopEgress> | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(options: { fetch?: FetchLike; now?: () => number } = {}) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  /** The cached answer unless `refresh`; concurrent callers share one lookup. */
  get(refresh = false): Promise<DesktopEgress> {
    if (!refresh && this.cached && this.cached.until > this.now()) {
      return Promise.resolve(this.cached.value);
    }
    this.pending ??= this.lookup().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async lookup(): Promise<DesktopEgress> {
    const errors: string[] = [];
    for (const source of EGRESS_SOURCES) {
      try {
        const fields = source.parse(await getJson(this.fetchImpl, source.url));
        if (!fields) throw new Error(`${source.name} gave no IP address`);
        const value: DesktopEgress = {
          ok: true,
          ...fields,
          source: source.name,
          checkedAt: new Date(this.now()).toISOString(),
        };
        this.cached = { value, until: this.now() + EGRESS_TTL_MS };
        return value;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    const value: DesktopEgress = {
      ok: false,
      error: errors.join("; "),
      checkedAt: new Date(this.now()).toISOString(),
    };
    this.cached = { value, until: this.now() + EGRESS_FAILURE_TTL_MS };
    return value;
  }
}

/** open-meteo: free, no key. https://open-meteo.com/en/docs */
export const OPEN_METEO = {
  geocode: (city: string) =>
    `https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=${encodeURIComponent(city)}`,
  current: (latitude: number, longitude: number) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,is_day&timezone=auto`,
} as const;

export class WeatherService {
  private readonly cache = new Map<string, { value: DesktopWeather; until: number }>();
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly egress: EgressProbe;

  constructor(options: { egress: EgressProbe; fetch?: FetchLike; now?: () => number }) {
    this.egress = options.egress;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  /** Weather in `city`, or at the computer's egress location. Throws 404 `unavailable`. */
  async get(city: string | undefined): Promise<DesktopWeather> {
    const place = await this.place(city);
    const key = `${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}|${place.name}`;
    const cached = this.cache.get(key);
    if (cached && cached.until > this.now()) return cached.value;
    let body: unknown;
    try {
      body = await getJson(this.fetchImpl, OPEN_METEO.current(place.latitude, place.longitude));
    } catch (error) {
      throw unavailable(`天气服务没有回应：${error instanceof Error ? error.message : error}`);
    }
    const current = isRecord(body) && isRecord(body.current) ? body.current : undefined;
    const temperature = number(current?.temperature_2m);
    const code = number(current?.weather_code);
    if (temperature === undefined || code === undefined)
      throw unavailable("天气服务的回答不完整。");
    const value: DesktopWeather = {
      city: place.name,
      temperatureC: Math.round(temperature),
      weatherCode: code,
      isDay: number(current?.is_day) !== 0,
      cityFrom: place.from,
      checkedAt: new Date(this.now()).toISOString(),
    };
    this.cache.set(key, { value, until: this.now() + WEATHER_TTL_MS });
    return value;
  }

  private async place(city: string | undefined): Promise<{
    name: string;
    latitude: number;
    longitude: number;
    from: DesktopWeather["cityFrom"];
  }> {
    if (city && city.trim() !== "") {
      let body: unknown;
      try {
        body = await getJson(this.fetchImpl, OPEN_METEO.geocode(city.trim()));
      } catch (error) {
        throw unavailable(`找不到城市：${error instanceof Error ? error.message : error}`);
      }
      const first = isRecord(body) && Array.isArray(body.results) ? body.results[0] : undefined;
      const latitude = isRecord(first) ? number(first.latitude) : undefined;
      const longitude = isRecord(first) ? number(first.longitude) : undefined;
      if (!isRecord(first) || latitude === undefined || longitude === undefined) {
        throw unavailable(`找不到城市「${city.trim()}」。`);
      }
      return { name: text(first.name) ?? city.trim(), latitude, longitude, from: "setting" };
    }
    const egress = await this.egress.get();
    if (!egress.ok || egress.latitude === undefined || egress.longitude === undefined) {
      throw unavailable("不知道这台电脑在哪个城市。");
    }
    return {
      name: egress.city ?? egress.region ?? egress.country ?? "",
      latitude: egress.latitude,
      longitude: egress.longitude,
      from: "egress",
    };
  }
}

const unavailable = (message: string) => new PacHttpError(404, "unavailable", message);

/** The 日历 app's events.list, through the apps service; duck-typed so either can be missing. */
export interface AgendaCalendar {
  installed(): Promise<boolean>;
  list(from: Date, to: Date): Promise<unknown>;
}

const AGENDA_LIMIT = 20;

/** 接下来: events and bot runs from now to `days` ahead, soonest first. */
export async function buildAgenda(input: {
  calendar: AgendaCalendar | undefined;
  now: Date;
  days: number;
}): Promise<DesktopAgenda> {
  const from = input.now;
  const to = new Date(from.getTime() + input.days * 86_400_000);
  const items: DesktopAgendaItem[] = [];
  let calendar: DesktopAgenda["calendar"] = "not-installed";
  if (input.calendar) {
    try {
      if (await input.calendar.installed()) {
        calendar = "installed";
        const body = await input.calendar.list(from, to);
        const events = isRecord(body) && Array.isArray(body.events) ? body.events : [];
        for (const event of events) {
          if (!isRecord(event) || !text(event.id) || !text(event.title) || !text(event.start))
            continue;
          items.push({
            id: `event:${text(event.id)}`,
            kind: "event",
            title: text(event.title)!,
            startsAt: text(event.start)!,
            ...(event.allDay === true ? { allDay: true } : {}),
          });
        }
      }
    } catch {
      calendar = "unavailable";
    }
  }
  const sortKey = (item: DesktopAgendaItem) =>
    item.allDay ? Date.parse(`${item.startsAt}T00:00:00`) : Date.parse(item.startsAt);
  items.sort((a, b) => sortKey(a) - sortKey(b));
  return { items: items.slice(0, AGENDA_LIMIT), calendar };
}
