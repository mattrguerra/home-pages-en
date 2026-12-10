import { requestUrl } from "obsidian";

/**
 * Weather data comes from Open-Meteo only: a global forecast API that needs no key.
 * (This fork removed the China Meteorological Administration and QWeather backends.)
 */
export type WeatherSource = "openmeteo";

export type WeatherUnits = "imperial" | "metric";

export interface WeatherInfo {
  /** Current and feels-like temperature, in the query's units (°F for imperial, °C for metric). */
  temp: number;
  feels: number;
  unit: "F" | "C";
  text: string;
  icon: string;
  city: string;
  /** Today's high / low (omitted when unavailable). */
  high?: number;
  low?: number;
  source: WeatherSource;
  /** Location matched automatically by name (callers can persist it to skip the lookup next time). */
  resolved?: WeatherLocation;
}

export interface WeatherLocation {
  /** "lat,lon". */
  id: string;
  name: string;
  /** Where it is, e.g. "United States · Texas". */
  detail: string;
}

export interface WeatherQuery {
  source: WeatherSource;
  /** City name, optionally with a region hint first ("Texas Houston"), or "lat,lon". */
  city: string;
  /** A chosen location id (see WeatherLocation.id); empty means match by city name. */
  location: string;
  /** Temperature units; defaults to imperial (°F). */
  units?: WeatherUnits;
}

type CacheEntry = { expires: number; data?: WeatherInfo };
const cache = new Map<string, CacheEntry>();
const WEATHER_TTL = 30 * 60 * 1000;
const WEATHER_FAIL_TTL = 5 * 60 * 1000;

export function isWeatherSource(value: unknown): value is WeatherSource {
  return value === "openmeteo";
}

function cacheKey(query: WeatherQuery): string {
  const target = query.location.trim() || `name:${query.city.trim()}`;
  if (!query.location.trim() && !query.city.trim()) return "";
  return `${query.source}:${query.units ?? "imperial"}:${target}`;
}

export async function fetchWeather(query: WeatherQuery): Promise<WeatherInfo | undefined> {
  const key = cacheKey(query);
  if (!key) return undefined;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.data;
  try {
    const data = await fetchOpenMeteo(query);
    cache.set(key, { expires: Date.now() + (data ? WEATHER_TTL : WEATHER_FAIL_TTL), data });
    return data;
  } catch (error) {
    console.error("Home Pages: failed to fetch weather", error);
    cache.set(key, { expires: Date.now() + WEATHER_FAIL_TTL });
    return undefined;
  }
}

/** For the settings panel: list candidate locations by name so the user can pick one. */
export async function searchWeatherLocations(_query: WeatherQuery, text: string): Promise<WeatherLocation[]> {
  const { name, hint } = splitQuery(text);
  if (!name) return [];
  const coords = parseCoords(text.trim()) ?? parseCoords(name);
  if (coords) return [{ id: coordsId(coords), name: text.trim(), detail: "Coordinates" }];
  return (await openMeteoSearch(name, hint)).map((item) => ({ id: coordsId(item), name: item.name, detail: item.detail }));
}

// ---- Small helpers ------------------------------------------------------------

/** "Texas Houston" → name=Houston, hint=Texas; a single word has no hint. Commas also separate. */
/** "Houston, Texas" → name "Houston", hint "Texas". Commas separate the city from its region, so multi-word names like "New York" stay whole. */
export function splitQuery(text: string): { name: string; hint: string } {
  const parts = text.trim().split(/\s*,\s*/).filter(Boolean);
  if (parts.length === 0) return { name: "", hint: "" };
  return { name: parts[0], hint: parts.slice(1).join(" ") };
}

export function parseCoords(text: string): { lat: number; lon: number } | null {
  const match = text.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function coordsId(coords: { lat: number; lon: number }): string {
  return `${coords.lat.toFixed(4)},${coords.lon.toFixed(4)}`;
}

function isDaytime(): boolean {
  const hour = new Date().getHours();
  return hour >= 6 && hour < 18;
}

function round(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : undefined;
}

// ---- Open-Meteo ---------------------------------------------------------------

type GeoResult = { lat: number; lon: number; name: string; detail: string };

const FEATURE_RANK: Record<string, number> = { PPLC: 0, ADM1: 1, PPLA: 1, ADM2: 2, PPLA2: 2, ADM3: 3, PPLA3: 3, ADM4: 4, PPLA4: 4, PPL: 8 };

/** Geocode a place name, then re-rank by administrative level, region hint and population. */
async function openMeteoSearch(name: string, hint: string): Promise<GeoResult[]> {
  type Item = { latitude: number; longitude: number; name?: string; country?: string; country_code?: string; admin1?: string; admin2?: string; feature_code?: string; population?: number };
  const response = await requestUrl({ url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json` });
  const items = ((response.json as { results?: Item[] })?.results ?? []).filter((item) => Number.isFinite(item.latitude) && Number.isFinite(item.longitude));
  const lowerHint = hint.toLowerCase();
  const score = (item: Item): number =>
    (FEATURE_RANK[item.feature_code ?? ""] ?? 6) +
    (lowerHint && !`${item.country ?? ""} ${item.admin1 ?? ""} ${item.admin2 ?? ""}`.toLowerCase().includes(lowerHint) ? 10 : 0) -
    Math.min(0.9, Math.log10((item.population ?? 0) + 1) / 10);
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ item }) => ({
      lat: item.latitude,
      lon: item.longitude,
      name: item.name ?? name,
      detail: [item.country, item.admin1, item.admin2].filter(Boolean).join(" · ")
    }));
}

async function fetchOpenMeteo(query: WeatherQuery): Promise<WeatherInfo | undefined> {
  let coords = parseCoords(query.location) ?? parseCoords(query.city);
  let resolved: WeatherLocation | undefined;
  let cityName = query.city.trim();
  if (!coords) {
    const { name, hint } = splitQuery(query.city);
    const best = (await openMeteoSearch(name, hint))[0];
    if (!best) return undefined;
    coords = best;
    cityName = best.name;
    resolved = { id: coordsId(best), name: best.name, detail: best.detail };
  }
  const imperial = (query.units ?? "imperial") === "imperial";
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}` +
    "&current=temperature_2m,apparent_temperature,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1" +
    (imperial ? "&temperature_unit=fahrenheit" : "");
  const response = await requestUrl({ url });
  const json = response.json as {
    current?: { temperature_2m?: number; apparent_temperature?: number; weather_code?: number; is_day?: number };
    daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[] };
  };
  const temp = round(json?.current?.temperature_2m);
  if (temp === undefined) return undefined;
  const isDay = json.current?.is_day === undefined ? isDaytime() : json.current.is_day === 1;
  const info = wmoInfo(Number(json.current?.weather_code ?? -1), isDay);
  return {
    temp,
    feels: round(json.current?.apparent_temperature) ?? temp,
    unit: imperial ? "F" : "C",
    text: info.text,
    icon: info.icon,
    city: cityName || coordsId(coords),
    high: round(json.daily?.temperature_2m_max?.[0]),
    low: round(json.daily?.temperature_2m_min?.[0]),
    source: "openmeteo",
    resolved
  };
}

/** WMO weather_code → icon + English description. */
export function wmoInfo(code: number, isDay = true): { icon: string; text: string } {
  if (code === 0) return { icon: isDay ? "sun" : "moon", text: "Clear" };
  if (code === 1) return { icon: isDay ? "sun" : "moon", text: "Mostly clear" };
  if (code === 2) return { icon: isDay ? "cloud-sun" : "cloud-moon", text: "Partly cloudy" };
  if (code === 3) return { icon: "cloud", text: "Overcast" };
  if (code === 45 || code === 48) return { icon: "cloud-fog", text: "Fog" };
  if (code >= 51 && code <= 57) return { icon: "cloud-drizzle", text: "Drizzle" };
  if (code >= 61 && code <= 67) return { icon: "cloud-rain", text: "Rain" };
  if (code >= 71 && code <= 77) return { icon: "cloud-snow", text: "Snow" };
  if (code >= 80 && code <= 82) return { icon: "cloud-rain-wind", text: "Showers" };
  if (code === 85 || code === 86) return { icon: "cloud-snow", text: "Snow showers" };
  if (code >= 95) return { icon: "cloud-lightning", text: "Thunderstorm" };
  return { icon: "cloud", text: "Unknown" };
}
