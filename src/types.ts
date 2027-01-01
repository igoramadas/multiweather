// MultiWeather: Types

/**
 * Standardized weather conditions.
 */
export type WeatherCondition = "clear" | "mostly-clear" | "partly-cloudy" | "cloudy" | "fog" | "drizzle" | "rain" | "heavy-rain" | "sleet" | "snow" | "heavy-snow" | "thunderstorm" | "windy"

/**
 * Standardized precipitation types.
 */
export type PrecipitationType = "none" | "rain" | "snow" | "sleet"

/**
 * Moon phases.
 */
export type MoonPhase = "new" | "waxing-crescent" | "first-quarter" | "waxing-gibbous" | "full" | "waning-gibbous" | "last-quarter" | "waning-crescent"

/**
 * Weather conditions at a specific point in time. All values use metric units.
 */
export interface WeatherData {
    /** Date and time (ISO 8601, UTC). */
    date: string
    /** Standardized condition. */
    condition: WeatherCondition
    /** Short summary in English, based on the condition. */
    summary: string
    /** Emoji icon representing the condition. */
    icon: string
    /** Is it day time (sun above the horizon)? */
    isDay: boolean
    /** Temperature in °C. */
    temperature: number
    /** Apparent "feels like" temperature in °C. */
    feelsLike: number
    /** Dew point in °C. */
    dewPoint: number | null
    /** Relative humidity in %. */
    humidity: number | null
    /** Sea level air pressure in hPa. */
    pressure: number | null
    /** Wind speed in m/s. */
    windSpeed: number | null
    /** Wind gust speed in m/s. */
    windGust: number | null
    /** Wind direction in degrees (0-359, where the wind comes from). */
    windDirection: number | null
    /** Cloud coverage in %. */
    cloudCover: number | null
    /** Visibility in km. */
    visibility: number | null
    /** UV index. */
    uvIndex: number | null
    /** Precipitation amount in mm (per hour for current / hourly data). */
    precipitation: number
    /** Precipitation probability in %. */
    precipitationProbability: number | null
    /** Precipitation type. */
    precipitationType: PrecipitationType
    /** Air quality, using the US EPA categories from 1 (good) to 6 (hazardous). */
    aqi: number | null
}

/**
 * Daily forecast. All values use metric units.
 */
export interface DailyForecast {
    /** Local date (YYYY-MM-DD). */
    date: string
    /** Standardized condition. */
    condition: WeatherCondition
    /** Short summary in English, based on the condition. */
    summary: string
    /** Emoji icon representing the condition. */
    icon: string
    /** Minimum temperature in °C. */
    temperatureMin: number
    /** Maximum temperature in °C. */
    temperatureMax: number
    /** Minimum apparent temperature in °C. */
    feelsLikeMin: number | null
    /** Maximum apparent temperature in °C. */
    feelsLikeMax: number | null
    /** Average dew point in °C. */
    dewPoint: number | null
    /** Average relative humidity in %. */
    humidity: number | null
    /** Average sea level air pressure in hPa. */
    pressure: number | null
    /** Maximum wind speed in m/s. */
    windSpeed: number | null
    /** Maximum wind gust speed in m/s. */
    windGust: number | null
    /** Dominant wind direction in degrees. */
    windDirection: number | null
    /** Average cloud coverage in %. */
    cloudCover: number | null
    /** Average visibility in km. */
    visibility: number | null
    /** Maximum UV index. */
    uvIndex: number | null
    /** Total precipitation in mm. */
    precipitation: number
    /** Maximum precipitation probability in %. */
    precipitationProbability: number | null
    /** Precipitation type. */
    precipitationType: PrecipitationType
    /** Worst air quality of the day, using the US EPA categories from 1 (good) to 6 (hazardous). */
    aqi: number | null
    /** Sunrise (ISO 8601, UTC), not set if the sun does not rise. */
    sunrise: string | null
    /** Sunset (ISO 8601, UTC), not set if the sun does not set. */
    sunset: string | null
    /** Moon phase. */
    moonPhase: MoonPhase
    /** Hourly data for the day (might be empty if the provider has no hourly data for that day). */
    hours: WeatherData[]
}

/**
 * Base result properties, shared by current weather and forecasts.
 */
export interface WeatherResultBase {
    /** Name of the provider that returned the data. */
    provider: string
    /** Latitude used on the request. */
    latitude: number
    /** Longitude used on the request. */
    longitude: number
    /** IANA timezone of the location, if returned by the provider. */
    timezone: string | null
    /** UTC offset of the location in seconds. */
    utcOffset: number
    /** When the data was fetched from the provider (ISO 8601, UTC). */
    fetchedAt: string
}

/**
 * Current weather result.
 */
export interface WeatherNow extends WeatherResultBase, WeatherData {
    /** Today's sunrise (ISO 8601, UTC), not set if the sun does not rise. */
    sunrise: string | null
    /** Today's sunset (ISO 8601, UTC), not set if the sun does not set. */
    sunset: string | null
    /** Moon phase. */
    moonPhase: MoonPhase
}

/**
 * Weather forecast result.
 */
export interface WeatherForecast extends WeatherResultBase {
    /** Daily forecasts, starting today (local date). */
    days: DailyForecast[]
}

/**
 * Options for the now() and forecast() methods.
 */
export interface RequestOptions {
    /** Enforce a specific provider (no fallback to other providers). */
    provider?: string
    /** IP of the requester, used to match the preferred provider rules. */
    ip?: string
}

/**
 * Weather data as returned by a provider, before being standardized.
 */
export type ProviderWeather = Partial<Omit<WeatherData, "date" | "summary" | "icon">> & {
    /** Unix timestamp in seconds. */
    time: number
}

/**
 * Daily forecast as returned by a provider, before being standardized.
 */
export type ProviderDay = Partial<Omit<DailyForecast, "summary" | "icon" | "sunrise" | "sunset" | "moonPhase" | "hours">> & {
    /** Local date (YYYY-MM-DD). */
    date: string
}

/**
 * Current weather as returned by a provider.
 */
export interface ProviderNowResult {
    timezone?: string
    utcOffset?: number
    data: ProviderWeather
}

/**
 * Forecast as returned by a provider. Hours are grouped into days by the core.
 */
export interface ProviderForecastResult {
    timezone?: string
    utcOffset?: number
    days: ProviderDay[]
    hours: ProviderWeather[]
}

/**
 * Air quality as returned by a provider, using the US EPA categories (1 to 6).
 */
export interface ProviderAirQualityResult {
    /** Current air quality. */
    current?: number
    /** Hourly air quality, keyed by unix timestamp (seconds, rounded to the hour). */
    hourly: Map<number, number>
}

/**
 * Provider settings (multiweather.providers.NAME on settings).
 */
export interface ProviderSettings {
    /** Set to false to disable the provider. */
    enabled: boolean
    /** API secret / key. */
    secret?: string
    /** Base URL of the weather API. */
    baseUrl: string
    /** Base URL of the air quality API, if any. */
    aqiBaseUrl?: string
    /** Maximum days supported for forecasts. */
    maxForecastDays: number
    /** Optional area covered by the provider, it won't be used for locations outside it. */
    area?: BoundingBox
    /** Optional IANA timezone, for providers that have no timezone data (Bright Sky, SMHI). */
    timezone?: string
    /** Rate limits (0 or null means unlimited). */
    rateLimit?: {
        perMinute?: number
        perHour?: number
        perDay?: number
    }
}

/**
 * A weather provider implementation.
 */
export interface WeatherProvider {
    /** Name of the provider (lowercased, also the key on settings). */
    name: string
    /** Title of the provider. */
    title: string
    /** Does the provider require an API secret? */
    requiresSecret: boolean
    /** Get the current weather. */
    now(lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult>
    /** Get the daily (and hourly) forecast. */
    forecast(lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderForecastResult>
    /** Optional, get the air quality (current and hourly forecasts). */
    airQuality?(lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderAirQualityResult>
    /** Optional, request cost of a forecast (used for rate limiting), defaults to 1. */
    forecastCost?(days: number): number
}

/**
 * Bounding box, from [lat, lon] to [lat, lon] (or "lat,lon" strings).
 */
export interface BoundingBox {
    from: [number, number] | string
    to: [number, number] | string
}

/**
 * Preferred provider rule. All the defined conditions must match.
 */
export interface PreferredProviderRule {
    /** Provider name(s), in order of preference. */
    provider: string | string[]
    /** Location bounding box, from [lat, lon] to [lat, lon]. */
    location?: BoundingBox
    /** IP or CIDR ranges of the requester. */
    ip?: string | string[]
    /** Time of day range (HH:mm), optionally on a specific IANA timezone (default is the server's timezone). */
    time?: {from: string; to: string; timezone?: string}
}

/**
 * Provider runtime stats and state.
 */
export interface ProviderStats {
    /** Total successful requests. */
    requestCount: number
    /** Total failed requests. */
    errorCount: number
    /** Consecutive errors. */
    repeatedErrors: number
    /** Date of last request. */
    lastRequest?: Date
    /** Provider is disabled till this date (rate limited or too many errors). */
    disabledTill?: Date
}
