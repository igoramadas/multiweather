# Changelog for MultiWeather

## 1.1.4

- Updated dependencies.

## 1.1.3

- The weather.ramadas.net homepage includes Umami analytics, using the same tracking ID as ramadas.net.

## 1.1.2

- Umami page URLs on the homepage are prefixed with the site name, so sites sharing one Umami website ID are distinguishable in the Pages report.

## 1.1.1

- NEW! Server option `analytics` (disabled by default) to include the Umami analytics script on the homepage and allow it in the homepage Content-Security-Policy.

## 1.1.0

- NEW! Server option `showHomepage` (enabled by default) to serve a homepage at `/` with the weather at the browser's location.

## 1.0.1

- NEW! Server option `signing` for HMAC-SHA256 signed requests, so tokens are never sent over the wire.
- NEW! Server option `blockBrowsers` to reject browser requests (Sec-Fetch-Site, Sec-Fetch-Dest or Origin headers).
- NEW! Server option `allowQueryKey` to accept the token only via the Authorization header.
- NEW! Server option `rateLimit` for per-IP rate limits (per minute and hour).

## 1.0.0

- Initial version supporting Open-Meteo, OpenWeatherMap, Tomorrow.io, Visual Crossing, WeatherAPI.com and Bright Sky.
- NEW! Server accepts the auth token via the `Authorization` header, with or without the `Bearer` prefix.
- NEW! Server option `userAgents` to allow or deny requests based on the User-Agent, with wildcards.
- Server list settings (allowed hosts, referers, user agents) can be set via environment variables, as comma separated values or JSON arrays.
