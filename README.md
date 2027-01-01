# MultiWeather

Get the current weather and forecasts from multiple weather providers, using a single API and a standard response schema. Use it as a library in your Node.js / Bun app, or as a standalone HTTP server.

Supported providers:

| Provider                                         | Name             | Secret needed       | Forecast days | Air quality |
| ------------------------------------------------ | ---------------- | ------------------- | ------------- | ----------- |
| [Open-Meteo](https://open-meteo.com)             | `openmeteo`      | No (commercial yes) | 16            | Yes         |
| [OpenWeatherMap](https://openweathermap.org/api) | `openweathermap` | Yes                 | 8             | Yes         |
| [Tomorrow.io](https://tomorrow.io)               | `tomorrow`       | Yes                 | 5             | No          |
| [Visual Crossing](https://visualcrossing.com)    | `visualcrossing` | No (recommended)    | 15            | No          |
| [WeatherAPI.com](https://weatherapi.com)         | `weatherapi`     | Yes                 | 3 (paid 14)   | Yes         |
| [Bright Sky](https://brightsky.dev)              | `brightsky`      | No                  | 10            | No          |
| [SMHI](https://www.smhi.se/en)                   | `smhi`           | No                  | 10            | No          |

Bright Sky uses data from the German Weather Service (DWD), so it only covers Germany and its surroundings. It's only used for locations inside its `area` setting, and as it has no timezone data, hours are grouped into days using its `timezone` setting (default `Europe/Berlin`). Its "feels like" values are calculated from the temperature, humidity and wind speed.

SMHI uses the Swedish Meteorological and Hydrological Institute forecast API. It is only used for locations inside its configured Scandinavian `area`, uses `Europe/Stockholm` by default to group hourly values into local days, and calculates "feels like" values from the temperature, humidity and wind speed.

Features:

- Automatic fallback to other providers when a provider fails.
- Preferred providers based on the request location, requester IP range, or time of day.
- Rate limits per minute, hour and day, per provider.
- Providers are disabled temporarily when rate limited (HTTP 429), unauthorized, or failing repeatedly.
- In-memory caching, with concurrent requests for the same data sharing a single provider request.
- Standalone server with token authentication, host and referer restrictions.

Requires Node.js 22+ or Bun 1.3+. Settings are managed with [SetMeUp](https://npmjs.com/package/setmeup), logging with [Anyhow](https://npmjs.com/package/anyhow).

## Library usage

```javascript
// ESM / TypeScript
import multiweather from "multiweather"

// CommonJS
const multiweather = require("multiweather").default

// Current weather.
const now = await multiweather.now(52.3676, 4.9041)

// Forecast for today and the next 2 days.
const forecast = await multiweather.forecast(52.3676, 4.9041, 3)

// Enforce a specific provider (no fallback to other providers).
const fromTomorrow = await multiweather.now(52.3676, 4.9041, {provider: "tomorrow"})

// Pass the requester IP, used to match the preferred provider rules.
const forUser = await multiweather.now(52.3676, 4.9041, {ip: "104.100.1.2"})
```

Settings are read from `setmeup.settings.multiweather`. The defaults from [settings.default.json](settings.default.json) are loaded on the first request (without overwriting your own settings), so you only need to set what's different, for example the provider secrets:

```json
{
    "multiweather": {
        "providers": {
            "openweathermap": {"secret": "my-owm-api-key"},
            "tomorrow": {"secret": "my-tomorrow-api-key"},
            "weatherapi": {"secret": "my-weatherapi-key", "maxForecastDays": 14}
        }
    }
}
```

Errors are thrown as `MultiWeatherError`, with a `statusCode` (400 invalid parameters, 429 enforced provider is rate limited, 502 providers failed, 503 no providers available).

## Standalone server

```bash
npm install
npm run build
npm start
```

The server loads the settings files from the current folder (`settings.json`, `settings.NODE_ENV.json`, `settings.secret.json`), plus environment variables prefixed with `SMU_`. Clients are defined under `multiweather.auth`, with the client ID as the key and its token as the value, preferably on the `settings.secret.json` file (which SetMeUp encrypts automatically):

```json
{
    "multiweather": {
        "auth": {
            "android": "a-long-random-token",
            "strautomator": "another-long-random-token"
        },
        "server": {
            "trustProxy": true,
            "allowedHosts": ["weather.example.com"]
        }
    }
}
```

Or via environment variables: `SMU_multiweather_auth_android=a-long-random-token`.

The settings files are watched by default (`server.watchSettings`), so tokens can be added or removed without restarting. Whenever a file is reloaded, the auth tree is rebuilt from all loaded settings files plus the clients defined via environment variables, so clients removed from a file are revoked immediately.

### Endpoints

| Endpoint        | Parameters                                     | Description                                                                  |
| --------------- | ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /`         |                                                | Homepage with the weather at the browser's location (`server.showHomepage`). |
| `GET /now`      | `key`, `lat`, `lon`, `provider` (optional)     | Current weather.                                                             |
| `GET /forecast` | `key`, `lat`, `lon`, `days`, `provider` (opt.) | Daily forecasts (with hourly data), starting today.                          |
| `GET /health`   |                                                | Health check, no authentication needed.                                      |

Set `server.analytics` to `true` (or `SMU_multiweather_server_analytics=true`) to include the Umami analytics script on the homepage and allow it in the homepage Content-Security-Policy (`false` by default). The default deployment at `weather.ramadas.net` includes the script even when the setting is left disabled, using the same Umami website ID as `ramadas.net`. Tracked page URLs are prefixed with the site name (`weather` on `weather.ramadas.net`), so multiple sites can share one Umami website ID while staying distinguishable in the Pages report.

```bash
curl "https://weather.example.com/now?key=TOKEN&lat=52.3676&lon=4.9041"
curl "https://weather.example.com/forecast?key=TOKEN&lat=52.3676&lon=4.9041&days=5&provider=openmeteo"
```

The token can also be passed via the `Authorization` header, with or without the `Bearer` prefix, instead of the `key` parameter. If both are set, the header wins. Prefer the header, as URLs (and their query strings) often end up in proxy and access logs.

```bash
curl -H "Authorization: Bearer TOKEN" "https://weather.example.com/now?lat=52.3676&lon=4.9041"
```

Errors are returned as `{"error": "message"}` with the matching HTTP status code (400, 401, 403, 404, 405, 429, 502, 503).

### Server security

- `server.allowedHosts`: only accept requests to these hostnames (Host header), so the server can't be used via other CNAMEs. Wildcards like `*.example.com` are supported.
- `server.referers.allow` / `server.referers.deny`: allow or deny requests based on the Referer hostname. Requests without a Referer are allowed if `server.referers.allowEmpty` is true (default), as mobile apps don't send one.
- `server.userAgents.allow` / `server.userAgents.deny`: allow or deny requests based on the User-Agent header. Patterns must match the whole User-Agent (case insensitive), and `*` matches anything, for example `"MyAndroidApp 1.0.0/Gecko*"` or `"MyAndroidApp *"`. Requests without a User-Agent are allowed if `server.userAgents.allowEmpty` is true (default). Keep in mind that the User-Agent is easy to spoof, so this is a filter, not a replacement for the tokens.
- `server.trustProxy`: enable when running behind a reverse proxy (Cloudflare, Caddy, Nginx), so the client IP is taken from `CF-Connecting-IP` (if set) or `X-Forwarded-For`, and the host from `X-Forwarded-Host`. Keep disabled if the server is exposed directly, as these headers can be spoofed. Use `server.proxyHops` (default 1) to set how many trusted proxies are in front of the server: the client IP is the `X-Forwarded-For` entry that many positions from the right, as entries further left can be forged by clients (for example use 2 for Cloudflare + Caddy). Invalid values fall back to the socket address.
- `server.blockBrowsers`: reject requests that send the `Sec-Fetch-Site`, `Sec-Fetch-Dest` or `Origin` headers, which browsers always send. `Sec-Fetch-Mode` is not checked, as Node's built-in fetch (undici) sends it on every request, so it can't tell browsers and server clients apart (Bun's fetch sends no `Sec-Fetch-*` headers at all). WebView-based apps (Capacitor, Cordova) send these headers too, so they would be blocked as well.
- `server.allowQueryKey`: set to false to accept the token only via the `Authorization` header, and not via the `key` query parameter. Recommended, as query strings often end up in proxy and access logs. Combining `blockBrowsers` with `allowQueryKey: false` is the recommended setup for mobile apps.
- `server.signing`: signed requests authenticate with a HMAC-SHA256 signature instead of sending the token, see below. Set `server.signing.required` to true to only accept signed requests.
- `server.rateLimit`: per-IP rate limits (`perMinute`, `perHour`), fixed windows, 0 for unlimited. Use with `trustProxy` when running behind a proxy, otherwise all clients share the proxy's IP. IPv6 addresses are counted per /64, and `maxIps` (default 100000) caps the number of tracked IPs, evicting the least recently used. Mobile carriers can share IPs between users (CGNAT), so keep the limits loose enough for shared IPs.

#### Signed requests

Signed requests use the client token as the HMAC key, so the token itself is never sent over the wire. The signature is the lowercase hex HMAC-SHA256 of the string `${timestamp}\n${METHOD}\n${pathAndQuery}`, where the method is uppercase and the path includes the query string exactly as sent:

```bash
TS=$(date +%s); P="/now?lat=52.3676&lon=4.9041"; SIG=$(printf "%s\nGET\n%s" "$TS" "$P" | openssl dgst -sha256 -hmac "TOKEN" -hex | sed 's/^.* //'); curl -H "X-Client-Id: android" -H "X-Timestamp: $TS" -H "X-Signature: $SIG" "https://weather.example.com$P"
```

The timestamp must be within `server.signing.maxAgeSeconds` (default 60) of the server time, which is the only replay protection. Keep in mind that the signing key ships inside the app, so this stops replaying traced requests, but not someone who extracts the token from the app.

### Docker

```bash
docker run -p 8080:8080 -e SMU_multiweather_auth_android=TOKEN -e SMU_multiweather_providers_weatherapi_secret=KEY ghcr.io/igoramadas/multiweather:latest
```

Or build and run locally:

```bash
docker build -t multiweather .
docker run -p 8080:8080 -e SMU_multiweather_auth_android=TOKEN -e SMU_multiweather_providers_weatherapi_secret=KEY multiweather
```

Published tags are `latest`, the full version `X.Y.Z` (for example `1.0.0`), the minor version `X.Y` (newest patch of that minor), and the commit SHA. You can also mount your secrets file with `-v ./settings.secret.json:/app/settings.secret.json:ro`. If the file is encrypted, also set the `SMU_CRYPTO_KEY` environment variable. The container healthcheck expects the default port 8080.

### Deploying with Dokploy

Pushes to `master` run the `Docker image` workflow, which tests and builds a multi-arch image (amd64 and arm64), publishes it to `ghcr.io/igoramadas/multiweather` (tags `latest`, `X.Y.Z`, `X.Y` and the commit SHA), and triggers a redeploy on Dokploy. It needs these repository secrets:

- `DOKPLOY_URL`: URL of the Dokploy instance.
- `DOKPLOY_API_KEY`: Dokploy API key.
- `DOKPLOY_APP_ID`: ID of the Dokploy application.
- `MULTIWEATHER_URL`: optional, public URL of the service, used for a health check after the deployment.

On Dokploy, create a Docker application using the `ghcr.io/igoramadas/multiweather:latest` image, and point the domain to the container port 8080. Set the settings via environment variables, for example:

```bash
SMU_multiweather_auth_android=a-long-random-token
SMU_multiweather_providers_weatherapi_secret=my-weatherapi-key
SMU_multiweather_server_trustProxy=true
SMU_multiweather_server_allowedHosts=weather.example.com
SMU_multiweather_server_analytics=true
SMU_multiweather_server_userAgents_allow=["MyAndroidApp *"]
```

Lists can be set as comma separated values, or as JSON arrays (needed for user agents, as they might contain commas). Enable `trustProxy` only if the container is reachable exclusively via the Dokploy proxy.

## Preferred providers

By default, providers are tried in the order of `defaultProviders`, then any other available provider, up to `maxAttempts` (default 3). Rules under `preferredProviders` put specific providers first. All conditions of a rule must match, and matching rules are applied in order:

```json
{
    "multiweather": {
        "preferredProviders": [
            {"provider": "openmeteo", "location": {"from": [10.573, 8.001], "to": [11.072, 8.999]}},
            {"provider": "visualcrossing", "ip": ["104.100.0.0/16"]},
            {"provider": ["tomorrow", "weatherapi"], "time": {"from": "08:00", "to": "10:00", "timezone": "Europe/Amsterdam"}}
        ]
    }
}
```

- `location`: bounding box from `[lat, lon]` to `[lat, lon]` (or `"lat,lon"` strings).
- `ip`: IPv4 / IPv6 addresses or CIDR ranges of the requester.
- `time`: time of day range (`HH:mm`), can cross midnight. Uses the server timezone if no `timezone` is set.

Cached results are served regardless of the rules, as they are cached by location only.

## Rate limits, errors and caching

- `providers.NAME.rateLimit`: `perMinute`, `perHour` and `perDay` (UTC) limits, 0 or null for unlimited. The defaults are based on the free plans. For Visual Crossing, each forecast day counts as 1. Air quality requests count towards the limits of their provider.
- `providers.NAME.area`: optional bounding box (from `[lat, lon]` to `[lat, lon]`), the provider is not used for locations outside it.
- Providers returning HTTP 429 are disabled till the next hour, and providers returning 401, 402 or 403 till the next day (UTC). After `maxRepeatedErrors` consecutive errors (HTTP 400 and 404 excluded), providers are disabled for `errorCooldownMinutes`.
- `cache.now` and `cache.forecast`: cache durations in seconds. Coordinates are rounded to `coordinatesPrecision` decimals (3 by default, around 110 meters), and the cache is per location and enforced provider.
- `aqi`: if the weather provider doesn't return air quality data, it's fetched from the `aqi.providers` (in order). Set `aqi.enabled` to false to skip these extra requests.

## Response schema

All values use metric units. Optional values are always present, set to `null` if not available.

### Current weather (`now`)

```json
{
    "provider": "openmeteo",
    "latitude": 52.368,
    "longitude": 4.904,
    "timezone": "Europe/Amsterdam",
    "utcOffset": 3600,
    "fetchedAt": "2026-12-07T15:45:08.302Z",
    "date": "2026-12-07T15:45:00.000Z",
    "condition": "cloudy",
    "summary": "Cloudy",
    "icon": "☁️",
    "isDay": false,
    "temperature": 8,
    "feelsLike": 5.7,
    "dewPoint": 6.4,
    "humidity": 90,
    "pressure": 1039,
    "windSpeed": 2.6,
    "windGust": 4.7,
    "windDirection": 231,
    "cloudCover": 100,
    "visibility": 19.1,
    "uvIndex": 0,
    "precipitation": 0,
    "precipitationProbability": null,
    "precipitationType": "none",
    "aqi": 2,
    "sunrise": "2026-12-07T07:36:51.649Z",
    "sunset": "2026-12-07T15:29:33.007Z",
    "moonPhase": "new"
}
```

### Forecast

```json
{
    "provider": "openmeteo",
    "latitude": 52.368,
    "longitude": 4.904,
    "timezone": "Europe/Amsterdam",
    "utcOffset": 3600,
    "fetchedAt": "2026-12-07T15:45:16.000Z",
    "days": [
        {
            "date": "2026-12-07",
            "condition": "cloudy",
            "summary": "Cloudy",
            "icon": "☁️",
            "temperatureMin": 6.5,
            "temperatureMax": 8.4,
            "feelsLikeMin": 4.1,
            "feelsLikeMax": 7,
            "dewPoint": 6.4,
            "humidity": 93,
            "pressure": 1039,
            "windSpeed": 4.3,
            "windGust": 7.7,
            "windDirection": 212,
            "cloudCover": 95,
            "visibility": 18.2,
            "uvIndex": 0.6,
            "precipitation": 0.1,
            "precipitationProbability": 5,
            "precipitationType": "rain",
            "aqi": 2,
            "sunrise": "2026-12-07T07:36:51.649Z",
            "sunset": "2026-12-07T15:29:33.007Z",
            "moonPhase": "new",
            "hours": [{"date": "2026-12-06T23:00:00.000Z", "condition": "cloudy", "temperature": 7.1, "...": "same fields as the current weather (date to aqi)"}]
        }
    ]
}
```

| Field                                                | Unit / values                                                                                                                                      |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `date`, `fetchedAt`, `sunrise`, `sunset`             | ISO 8601 (UTC). Daily `date` is the local date (YYYY-MM-DD).                                                                                       |
| `utcOffset`                                          | Seconds. Estimated from the longitude if the provider has no timezone data.                                                                        |
| `condition`                                          | `clear`, `mostly-clear`, `partly-cloudy`, `cloudy`, `fog`, `drizzle`, `rain`, `heavy-rain`, `sleet`, `snow`, `heavy-snow`, `thunderstorm`, `windy` |
| `temperature`, `feelsLike`, `dewPoint`               | °C                                                                                                                                                 |
| `humidity`, `cloudCover`, `precipitationProbability` | %                                                                                                                                                  |
| `pressure`                                           | hPa (sea level)                                                                                                                                    |
| `windSpeed`, `windGust`                              | m/s (daily values are the maximum)                                                                                                                 |
| `windDirection`                                      | Degrees, where the wind comes from                                                                                                                 |
| `visibility`                                         | km                                                                                                                                                 |
| `precipitation`                                      | mm (per hour for current / hourly data, total for daily data)                                                                                      |
| `precipitationType`                                  | `none`, `rain`, `snow`, `sleet`                                                                                                                    |
| `aqi`                                                | US EPA category, from 1 (good) to 6 (hazardous). Daily value is the worst of the day.                                                              |
| `moonPhase`                                          | `new`, `waxing-crescent`, `first-quarter`, `waxing-gibbous`, `full`, `waning-gibbous`, `last-quarter`, `waning-crescent`                           |

Hourly data availability depends on the provider (OpenWeatherMap has hourly data for the next 48 hours only, for example), so `hours` might be empty for some days.

## Development

```bash
npm install
npm test
npm run test-bun
```

## License

MIT
