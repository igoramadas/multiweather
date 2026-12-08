# Changelog for MultiWeather

## 1.0.0

- Initial version supporting Open-Meteo, OpenWeatherMap, Tomorrow.io, Visual Crossing, WeatherAPI.com and Bright Sky.
- NEW! Server accepts the auth token via the `Authorization` header, with or without the `Bearer` prefix.
- NEW! Server option `userAgents` to allow or deny requests based on the User-Agent, with wildcards.
- Server list settings (allowed hosts, referers, user agents) can be set via environment variables, as comma separated values or JSON arrays.
