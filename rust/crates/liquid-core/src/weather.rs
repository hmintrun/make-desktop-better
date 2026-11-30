use crate::models::{CityResult, CityTarget, HourlyForecast, WeatherState};
use reqwest::{Client, Url};
use serde::Deserialize;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
const DEFAULT_FORECAST_URL: &str = "https://api.open-meteo.com/v1/forecast";
const DEFAULT_GEOCODING_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";

#[derive(Debug, Clone)]
struct CacheEntry {
    city: CityTarget,
    fetched_at: Instant,
    data: WeatherState,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoCurrent {
    time: Option<String>,
    temperature_2m: Option<f64>,
    relative_humidity_2m: Option<f64>,
    apparent_temperature: Option<f64>,
    is_day: Option<i32>,
    weather_code: Option<i32>,
    wind_speed_10m: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoHourly {
    time: Option<Vec<String>>,
    temperature_2m: Option<Vec<Option<f64>>>,
    weather_code: Option<Vec<Option<i32>>>,
    is_day: Option<Vec<Option<i32>>>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoForecastResponse {
    current: Option<OpenMeteoCurrent>,
    hourly: Option<OpenMeteoHourly>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoGeoItem {
    name: Option<String>,
    country: Option<String>,
    admin1: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoGeoResponse {
    results: Option<Vec<OpenMeteoGeoItem>>,
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub struct WeatherService {
    client: Client,
    forecast_url: String,
    geocoding_url: String,
    ttl: Duration,
    cache: Mutex<Option<CacheEntry>>,
    request_version: std::sync::atomic::AtomicU64,
}

impl Default for WeatherService {
    fn default() -> Self {
        Self::new()
    }
}

impl WeatherService {
    pub fn new() -> Self {
        Self::with_endpoints(
            DEFAULT_FORECAST_URL,
            DEFAULT_GEOCODING_URL,
            DEFAULT_CACHE_TTL,
        )
    }

    pub fn with_endpoints(
        forecast_url: impl Into<String>,
        geocoding_url: impl Into<String>,
        ttl: Duration,
    ) -> Self {
        let client = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            client,
            forecast_url: forecast_url.into(),
            geocoding_url: geocoding_url.into(),
            ttl,
            cache: Mutex::new(None),
            request_version: std::sync::atomic::AtomicU64::new(0),
        }
    }

    fn cached_for_city(&self, city: &CityTarget) -> Option<WeatherState> {
        let guard = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .as_ref()
            .filter(|entry| &entry.city == city)
            .map(|entry| entry.data.clone())
    }

    pub async fn get_weather(&self, city: &CityTarget, force: bool) -> Option<WeatherState> {
        use std::sync::atomic::Ordering;
        let version = self.request_version.fetch_add(1, Ordering::AcqRel) + 1;
        if !force {
            let guard = self
                .cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = guard.as_ref() {
                if &entry.city == city && entry.fetched_at.elapsed() < self.ttl {
                    return Some(entry.data.clone());
                }
            }
        }

        let lat_str = city.lat.to_string();
        let lon_str = city.lon.to_string();
        let Ok(url) = Url::parse_with_params(
            &self.forecast_url,
            &[
                ("latitude", lat_str.as_str()),
                ("longitude", lon_str.as_str()),
                (
                    "current",
                    "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m",
                ),
                ("hourly", "temperature_2m,weather_code,is_day"),
                ("timezone", "auto"),
                ("forecast_days", "2"),
            ],
        ) else {
            return self.cached_for_city(city);
        };

        let Ok(response) = self
            .client
            .get(url)
            .header("Accept", "application/json")
            .send()
            .await
        else {
            return self.cached_for_city(city);
        };

        if !response.status().is_success() {
            return self.cached_for_city(city);
        }

        let Ok(json) = response.json::<OpenMeteoForecastResponse>().await else {
            return self.cached_for_city(city);
        };

        let Some(cur) = json.current else {
            return self.cached_for_city(city);
        };
        let Some(temp_c) = cur.temperature_2m.filter(|v| v.is_finite()) else {
            return self.cached_for_city(city);
        };

        let hourly = extract_next_hours(json.hourly.as_ref(), cur.time.as_deref());
        let state = WeatherState {
            city_name: city.name.clone(),
            country: city.country.clone(),
            temp_c,
            feels_like_c: cur
                .apparent_temperature
                .filter(|v| v.is_finite())
                .unwrap_or(temp_c),
            humidity: cur
                .relative_humidity_2m
                .filter(|v| v.is_finite())
                .unwrap_or(0.0),
            wind_kmh: cur.wind_speed_10m.filter(|v| v.is_finite()).unwrap_or(0.0),
            weather_code: cur.weather_code.unwrap_or(0),
            is_day: cur.is_day != Some(0),
            hourly,
            updated_at: now_unix_ms(),
        };

        let mut guard = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.request_version.load(Ordering::Acquire) != version {
            return None;
        }
        *guard = Some(CacheEntry {
            city: city.clone(),
            fetched_at: Instant::now(),
            data: state.clone(),
        });

        Some(state)
    }

    pub async fn search_city(&self, query: &str) -> Vec<CityResult> {
        let trimmed = query.trim();
        if trimmed.encode_utf16().count() < 2 {
            return Vec::new();
        }

        let Ok(url) = Url::parse_with_params(
            &self.geocoding_url,
            &[
                ("name", trimmed),
                ("count", "8"),
                ("language", "en"),
                ("format", "json"),
            ],
        ) else {
            return Vec::new();
        };

        let Ok(response) = self
            .client
            .get(url)
            .header("Accept", "application/json")
            .send()
            .await
        else {
            return Vec::new();
        };

        if !response.status().is_success() {
            return Vec::new();
        }

        let Ok(json) = response.json::<OpenMeteoGeoResponse>().await else {
            return Vec::new();
        };

        let Some(results) = json.results else {
            return Vec::new();
        };

        results
            .into_iter()
            .filter_map(|r| {
                let name = r.name?;
                let lat = r.latitude.filter(|v| v.is_finite())?;
                let lon = r.longitude.filter(|v| v.is_finite())?;
                Some(CityResult {
                    name,
                    country: r.country.unwrap_or_default(),
                    admin1: r.admin1,
                    lat,
                    lon,
                })
            })
            .collect()
    }
}

fn extract_next_hours(
    hourly: Option<&OpenMeteoHourly>,
    current_time_iso: Option<&str>,
) -> Vec<HourlyForecast> {
    let Some(hourly) = hourly else {
        return Vec::new();
    };
    let (Some(times), Some(temps)) = (&hourly.time, &hourly.temperature_2m) else {
        return Vec::new();
    };
    let codes = hourly.weather_code.as_deref().unwrap_or(&[]);
    let is_days = hourly.is_day.as_deref().unwrap_or(&[]);

    let mut start_idx = 0_usize;
    if let Some(cur_iso) = current_time_iso {
        let cur_prefix = cur_iso.get(..13).unwrap_or(cur_iso);
        if let Some(found) = times
            .iter()
            .position(|t| t.get(..13).unwrap_or(t.as_str()) >= cur_prefix)
        {
            start_idx = found;
        }
    }

    let mut items = Vec::with_capacity(10);
    for (idx, time_iso) in times.iter().enumerate().skip(start_idx) {
        if items.len() >= 10 {
            break;
        }
        let Some(temp_c) = temps.get(idx).and_then(|v| *v).filter(|v| v.is_finite()) else {
            continue;
        };
        let weather_code = codes.get(idx).and_then(|v| *v).unwrap_or(0);
        let is_day = is_days.get(idx).and_then(|v| *v) != Some(0);
        items.push(HourlyForecast {
            time_iso: time_iso.clone(),
            temp_c,
            weather_code,
            is_day,
        });
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_http_server(responses: Vec<(u16, String)>) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            for (status, body) in responses {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                hits_clone.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0_u8; 2048];
                let _ = socket.read(&mut buf).await;
                let status_text = if status == 200 {
                    "OK"
                } else {
                    "Internal Server Error"
                };
                let reply = format!(
                    "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(reply.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });

        (format!("http://{addr}"), hits)
    }

    #[tokio::test]
    async fn forecast_fetches_caches_ttl_and_falls_back_to_stale_on_error() {
        let forecast_json = r#"{
            "current": {
                "time": "2026-11-28T14:15",
                "temperature_2m": 31.4,
                "relative_humidity_2m": 68,
                "apparent_temperature": 35.2,
                "is_day": 1,
                "weather_code": 2,
                "wind_speed_10m": 12.6
            },
            "hourly": {
                "time": ["2026-11-28T13:00", "2026-11-28T14:00", "2026-11-28T15:00"],
                "temperature_2m": [30.0, 31.4, 30.8],
                "weather_code": [1, 2, 3],
                "is_day": [1, 1, 0]
            }
        }"#
        .to_string();

        let (base_url, hits) =
            spawn_mock_http_server(vec![(200, forecast_json), (500, "{}".to_string())]).await;

        let svc = WeatherService::with_endpoints(
            format!("{base_url}/v1/forecast"),
            format!("{base_url}/v1/search"),
            Duration::from_secs(900),
        );
        let city = CityTarget {
            name: "Ho Chi Minh City".to_string(),
            country: "Vietnam".to_string(),
            lat: 10.8231,
            lon: 106.6297,
        };

        let first = svc.get_weather(&city, false).await.unwrap();
        assert_eq!(first.temp_c, 31.4);
        assert_eq!(first.feels_like_c, 35.2);
        assert_eq!(first.hourly.len(), 2);
        assert_eq!(first.hourly[0].time_iso, "2026-11-28T14:00");
        assert!(first.hourly[0].is_day);
        assert!(!first.hourly[1].is_day);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Second call hits 15-min TTL cache without HTTP request
        let cached = svc.get_weather(&city, false).await.unwrap();
        assert_eq!(cached, first);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Force refresh encountering HTTP 500 returns stale cached entry for same city
        let fallback = svc.get_weather(&city, true).await.unwrap();
        assert_eq!(fallback, first);
        assert_eq!(hits.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn geocoding_enforces_min_length_and_filters_results() {
        let geo_json = r#"{
            "results": [
                { "name": "Hanoi", "country": "Vietnam", "admin1": "Ha Noi", "latitude": 21.0285, "longitude": 105.8542 },
                { "name": "BrokenCity" }
            ]
        }"#
        .to_string();
        let (base_url, hits) = spawn_mock_http_server(vec![(200, geo_json)]).await;
        let svc = WeatherService::with_endpoints(
            format!("{base_url}/v1/forecast"),
            format!("{base_url}/v1/search"),
            Duration::from_secs(900),
        );

        assert!(svc.search_city(" ").await.is_empty());
        assert!(svc.search_city("H").await.is_empty());
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        let results = svc.search_city("Hanoi").await;
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "Hanoi");
        assert_eq!(results[0].admin1.as_deref(), Some("Ha Noi"));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }
}
