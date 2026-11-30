import type { CityResult, HourlyForecast, WeatherState } from './store';

export interface CityTarget {
  name: string;
  country: string;
  lat: number;
  lon: number;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

interface CacheEntry {
  key: string;
  fetchedAt: number;
  data: WeatherState;
}

interface OpenMeteoForecastResponse {
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    apparent_temperature?: number;
    is_day?: number;
    weather_code?: number;
    wind_speed_10m?: number;
  };
  hourly?: {
    time?: string[];
    temperature_2m?: number[];
    weather_code?: number[];
    is_day?: number[];
  };
}

interface OpenMeteoGeoResponse {
  results?: Array<{
    name?: string;
    country?: string;
    admin1?: string;
    latitude?: number;
    longitude?: number;
  }>;
}

export function makeCityKey(city: CityTarget): string {
  return JSON.stringify([city.lat, city.lon, city.name, city.country]);
}

export class WeatherService {
  private cache: CacheEntry | null = null;
  private requestVersion = 0;

  async getWeather(city: CityTarget, force = false): Promise<WeatherState | null> {
    const version = ++this.requestVersion;
    const key = makeCityKey(city);
    const now = Date.now();
    if (!force && this.cache && this.cache.key === key && now - this.cache.fetchedAt < CACHE_TTL_MS) {
      return this.cache.data;
    }

    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${encodeURIComponent(city.lat)}` +
      `&longitude=${encodeURIComponent(city.lon)}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m` +
      `&hourly=temperature_2m,weather_code,is_day` +
      `&timezone=auto&forecast_days=2`;

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        return this.cache?.key === key ? this.cache.data : null;
      }

      const json = (await response.json()) as OpenMeteoForecastResponse;
      if (version !== this.requestVersion) return null;
      const cur = json.current;
      if (!cur || typeof cur.temperature_2m !== 'number') {
        return this.cache?.key === key ? this.cache.data : null;
      }

      const hourly = this.extractNextHours(json.hourly, cur.time);
      const state: WeatherState = {
        cityName: city.name,
        country: city.country,
        tempC: cur.temperature_2m,
        feelsLikeC:
          typeof cur.apparent_temperature === 'number'
            ? cur.apparent_temperature
            : cur.temperature_2m,
        humidity:
          typeof cur.relative_humidity_2m === 'number' ? cur.relative_humidity_2m : 0,
        windKmh: typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : 0,
        weatherCode: typeof cur.weather_code === 'number' ? cur.weather_code : 0,
        isDay: cur.is_day !== 0,
        hourly,
        updatedAt: Date.now(),
      };

      this.cache = {
        key,
        fetchedAt: Date.now(),
        data: state,
      };
      return state;
    } catch {
      return this.cache?.key === key ? this.cache.data : null;
    }
  }

  private extractNextHours(
    hourly: OpenMeteoForecastResponse['hourly'],
    currentTimeIso?: string
  ): HourlyForecast[] {
    if (!hourly || !Array.isArray(hourly.time) || !Array.isArray(hourly.temperature_2m)) {
      return [];
    }

    const times = hourly.time;
    const temps = hourly.temperature_2m;
    const codes = hourly.weather_code ?? [];
    const isDays = hourly.is_day ?? [];

    let startIdx = 0;
    if (currentTimeIso) {
      const currentHourPrefix = currentTimeIso.slice(0, 13);
      const foundIdx = times.findIndex((t) => t.slice(0, 13) >= currentHourPrefix);
      if (foundIdx >= 0) {
        startIdx = foundIdx;
      }
    }

    const items: HourlyForecast[] = [];
    for (let i = startIdx; i < times.length && items.length < 10; i += 1) {
      const tempC = temps[i];
      if (typeof tempC !== 'number') continue;
      items.push({
        timeIso: times[i],
        tempC,
        weatherCode: typeof codes[i] === 'number' ? codes[i] : 0,
        isDay: isDays[i] !== 0,
      });
    }
    return items;
  }

  async searchCity(query: string): Promise<CityResult[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];

    const url =
      `https://geocoding-api.open-meteo.com/v1/search` +
      `?name=${encodeURIComponent(trimmed)}&count=8&language=en&format=json`;

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return [];

      const json = (await response.json()) as OpenMeteoGeoResponse;
      if (!Array.isArray(json.results)) return [];

      return json.results
        .filter(
          (r) =>
            typeof r.name === 'string' &&
            typeof r.latitude === 'number' &&
            typeof r.longitude === 'number'
        )
        .map((r) => ({
          name: r.name!,
          country: r.country ?? '',
          admin1: r.admin1,
          lat: r.latitude!,
          lon: r.longitude!,
        }));
    } catch {
      return [];
    }
  }
}
