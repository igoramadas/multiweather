// MultiWeather: Utils

import {DailyForecast, MoonPhase, PrecipitationType, ProviderDay, ProviderWeather, WeatherCondition, WeatherData} from "./types"
import logger from "anyhow"
import setmeup from "setmeup"
const packageVersion = require("../package.json").version

/**
 * Error with an HTTP status code, thrown by the MultiWeather methods.
 */
export class MultiWeatherError extends Error {
    /** HTTP status code. */
    statusCode: number

    constructor(message: string, statusCode: number) {
        super(message)
        this.name = "MultiWeatherError"
        this.statusCode = statusCode
    }
}

/**
 * Summaries for each weather condition.
 */
const conditionSummaries: {[key in WeatherCondition]: string} = {
    clear: "Clear",
    "mostly-clear": "Mostly clear",
    "partly-cloudy": "Partly cloudy",
    cloudy: "Cloudy",
    fog: "Fog",
    drizzle: "Drizzle",
    rain: "Rain",
    "heavy-rain": "Heavy rain",
    sleet: "Sleet",
    snow: "Snow",
    "heavy-snow": "Heavy snow",
    thunderstorm: "Thunderstorm",
    windy: "Windy"
}

/**
 * Moon phases in order, starting from the new moon.
 */
const moonPhases: MoonPhase[] = ["new", "waxing-crescent", "first-quarter", "waxing-gibbous", "full", "waning-gibbous", "last-quarter", "waning-crescent"]

/**
 * Rate limit periods (settings key and duration in milliseconds).
 */
export const ratePeriods: [string, number][] = [
    ["perMinute", 60 * 1000],
    ["perHour", 60 * 60 * 1000],
    ["perDay", 24 * 60 * 60 * 1000]
]

// HTTP
// --------------------------------------------------------------------------

/**
 * Mask API keys from URLs, for logging.
 * @param url The URL to be masked.
 */
export const maskUrl = (url: string): string => url.replace(/([?&](?:key|appid|apikey)=)[^&]+/gi, "$1***")

/**
 * Fetch JSON from the specified URL. Throws an error with the "status" set if the response is not OK.
 * @param url The URL to fetch.
 */
export const fetchJson = async (url: string): Promise<any> => {
    const timeout = setmeup.settings.multiweather.timeout
    logger.debug("MultiWeather.fetchJson", maskUrl(url))

    const res = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        headers: {Accept: "application/json", "Accept-Encoding": "gzip, deflate", "User-Agent": `multiweather/${packageVersion}`}
    })

    if (!res.ok) {
        const body = await res.text().catch(() => "")
        const err: any = new Error(`HTTP ${res.status} from ${new URL(url).hostname}: ${body.substring(0, 200)}`)
        err.status = res.status
        throw err
    }

    return res.json()
}

// NUMBERS AND DATES
// --------------------------------------------------------------------------

/**
 * Round the value to the specified decimals. Returns null for invalid values.
 * @param value The value to be rounded.
 * @param decimals Number of decimals, default is 1.
 */
export const round = (value: any, decimals: number = 1): number | null => {
    if (value === null || value === undefined || value === "") return null
    const num = typeof value == "number" ? value : parseFloat(value)
    if (!isFinite(num)) return null
    const factor = Math.pow(10, decimals)
    return Math.round(num * factor) / factor
}

/**
 * Convert km/h to m/s.
 * @param kph Speed in km/h.
 */
export const kphToMs = (kph: number): number | null => (isFinite(kph) && kph !== null ? kph / 3.6 : null)

/**
 * Estimate the UTC offset (seconds) based on the longitude, used when the provider has no timezone data.
 * @param lon The longitude.
 */
export const estimateUtcOffset = (lon: number): number => Math.round(lon / 15) * 3600

/**
 * Get the local date (YYYY-MM-DD) for the specified unix timestamp and UTC offset.
 * @param unix Unix timestamp in seconds.
 * @param utcOffset UTC offset in seconds.
 */
export const toLocalDate = (unix: number, utcOffset: number): string => new Date((unix + utcOffset) * 1000).toISOString().substring(0, 10)

/**
 * Get the UTC date of the local noon for the specified local date.
 * @param localDate Local date (YYYY-MM-DD).
 * @param utcOffset UTC offset in seconds.
 */
export const localNoon = (localDate: string, utcOffset: number): Date => {
    const [y, m, d] = localDate.split("-").map((v) => parseInt(v))
    return new Date(Date.UTC(y, m - 1, d, 12) - utcOffset * 1000)
}

/**
 * Get the UTC offset (seconds) of the IANA timezone at the specified date.
 * @param timeZone The IANA timezone, for example "Europe/Berlin".
 * @param date The date.
 */
export const getTimezoneOffset = (timeZone: string, date: Date): number => {
    const name = new Intl.DateTimeFormat("en-US", {timeZone, timeZoneName: "longOffset"}).formatToParts(date).find((p) => p.type == "timeZoneName")?.value
    const parts = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(name || "")
    if (!parts) return 0
    return (parts[1] == "-" ? -1 : 1) * (parseInt(parts[2]) * 3600 + parseInt(parts[3] || "0") * 60)
}

/**
 * Calculate the apparent temperature (Steadman), for providers that don't return a "feels like" value.
 * @param temperature Temperature in °C.
 * @param humidity Relative humidity in %.
 * @param windSpeed Wind speed in m/s.
 */
export const getApparentTemperature = (temperature: number, humidity: number, windSpeed: number): number | null => {
    if (![temperature, humidity, windSpeed].every((v) => typeof v == "number" && isFinite(v))) return null
    const vaporPressure = (humidity / 100) * 6.105 * Math.exp((17.27 * temperature) / (237.7 + temperature))
    return temperature + 0.33 * vaporPressure - 0.7 * windSpeed - 4
}

/**
 * Validate and round the passed coordinates. Throws a 400 error if invalid.
 * @param lat The latitude.
 * @param lon The longitude.
 */
export const parseCoordinates = (lat: any, lon: any): [number, number] => {
    const precision = setmeup.settings.multiweather.coordinatesPrecision
    const latitude = round(lat, precision)
    const longitude = round(lon, precision)

    if (latitude === null || longitude === null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        throw new MultiWeatherError("Invalid coordinates, lat must be between -90 and 90, lon between -180 and 180", 400)
    }

    return [latitude, longitude]
}

// SUN AND MOON
// --------------------------------------------------------------------------

const rad = Math.PI / 180
const dayMs = 1000 * 60 * 60 * 24
const J1970 = 2440588
const J2000 = 2451545
const obliquity = rad * 23.4397
const toDays = (date: Date) => date.valueOf() / dayMs - 0.5 + J1970 - J2000
const fromJulian = (j: number) => new Date((j + 0.5 - J1970) * dayMs)
const solarMeanAnomaly = (d: number) => rad * (357.5291 + 0.98560028 * d)
const eclipticLongitude = (M: number) => M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI
const declination = (L: number) => Math.asin(Math.sin(obliquity) * Math.sin(L))
const rightAscension = (L: number) => Math.atan2(Math.sin(L) * Math.cos(obliquity), Math.cos(L))

/**
 * Check if the sun is above the horizon at the specified location and date.
 * Based on https://www.npmjs.com/package/suncalc.
 * @param lat The latitude.
 * @param lon The longitude.
 * @param date The date.
 */
export const isDaytime = (lat: number, lon: number, date: Date): boolean => {
    const d = toDays(date)
    const L = eclipticLongitude(solarMeanAnomaly(d))
    const dec = declination(L)
    const H = rad * (280.16 + 360.9856235 * d) - rad * -lon - rightAscension(L)
    const phi = rad * lat
    const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H))
    return altitude > -0.833 * rad
}

/**
 * Get the sunrise and sunset for the specified location and date.
 * Based on https://www.npmjs.com/package/suncalc. Values are null if the sun never rises or sets.
 * @param lat The latitude.
 * @param lon The longitude.
 * @param date The date, preferably the local noon.
 */
export const getSuntimes = (lat: number, lon: number, date: Date): {sunrise: string | null; sunset: string | null} => {
    const J0 = 0.0009
    const lw = rad * -lon
    const phi = rad * lat
    const d = toDays(date)
    const n = Math.round(d - J0 - lw / (2 * Math.PI))
    const ds = J0 + lw / (2 * Math.PI) + n
    const M = solarMeanAnomaly(ds)
    const L = eclipticLongitude(M)
    const dec = declination(L)
    const Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L)
    const h0 = -0.833 * rad
    const w = Math.acos((Math.sin(h0) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)))

    if (isNaN(w)) {
        return {sunrise: null, sunset: null}
    }

    const a = J0 + (w + lw) / (2 * Math.PI) + n
    const Jset = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L)
    const Jrise = Jnoon - (Jset - Jnoon)

    return {sunrise: fromJulian(Jrise).toISOString(), sunset: fromJulian(Jset).toISOString()}
}

/**
 * Get the moon phase for the specified date.
 * @param date The date.
 */
export const getMoonPhase = (date: Date): MoonPhase => {
    const synodicMonth = 29.53058867
    const knownNewMoon = Date.UTC(2000, 0, 6, 18, 14)
    const age = ((((date.valueOf() - knownNewMoon) / dayMs) % synodicMonth) + synodicMonth) % synodicMonth
    return moonPhases[Math.round((age / synodicMonth) * 8) % 8]
}

// CONDITIONS
// --------------------------------------------------------------------------

/**
 * Derive the weather condition from the precipitation, temperature, visibility and cloud coverage.
 * @param data Weather data.
 * @param daily Is it a daily total (precipitation thresholds are higher)?
 */
export const deriveCondition = (data: {precipitation?: number; temperature?: number; visibility?: number; cloudCover?: number}, daily?: boolean): WeatherCondition => {
    const mm = data.precipitation || 0
    const temp = data.temperature ?? 10

    if (mm > (daily ? 0.5 : 0)) {
        if (temp < 1) return mm >= (daily ? 10 : 2.5) ? "heavy-snow" : "snow"
        if (temp < 3) return "sleet"
        if (mm < (daily ? 1 : 0.5)) return "drizzle"
        return mm >= (daily ? 20 : 7.6) ? "heavy-rain" : "rain"
    }
    if (data.visibility !== null && data.visibility !== undefined && data.visibility < 1) return "fog"

    const clouds = data.cloudCover ?? 0
    if (clouds > 70) return "cloudy"
    if (clouds > 30) return "partly-cloudy"
    if (clouds > 10) return "mostly-clear"
    return "clear"
}

/**
 * Get the precipitation type based on the condition, or the precipitation and temperature.
 * @param condition The weather condition.
 * @param mm Precipitation in mm.
 * @param temp Temperature in °C.
 */
export const getPrecipitationType = (condition: WeatherCondition, mm: number, temp: number): PrecipitationType => {
    if (condition == "snow" || condition == "heavy-snow") return "snow"
    if (condition == "sleet") return "sleet"
    if (condition == "drizzle" || condition == "rain" || condition == "heavy-rain" || condition == "thunderstorm") return "rain"
    if (mm > 0) return temp < 1 ? "snow" : temp < 3 ? "sleet" : "rain"
    return "none"
}

/**
 * Get the emoji icon for the specified condition.
 * @param condition The weather condition.
 * @param isDay Is it day time?
 * @param moonPhase Moon phase, used for clear nights.
 */
export const getIcon = (condition: WeatherCondition, isDay: boolean, moonPhase: MoonPhase): string => {
    switch (condition) {
        case "clear":
            return isDay ? "☀️" : moonPhase == "full" ? "🌕" : "🌙"
        case "mostly-clear":
            return isDay ? "🌤️" : "🌙"
        case "partly-cloudy":
            return isDay ? "⛅" : "☁️"
        case "fog":
            return "🌫️"
        case "drizzle":
        case "rain":
        case "heavy-rain":
            return "🌧️"
        case "sleet":
            return "🌨️"
        case "snow":
        case "heavy-snow":
            return "❄️"
        case "thunderstorm":
            return "⛈️"
        case "windy":
            return "💨"
        default:
            return "☁️"
    }
}

/**
 * Convert a US EPA AQI value (0-500) to its category (1 to 6).
 * @param value The US AQI value.
 */
export const usAqiToCategory = (value: number): number | null => {
    if (value === null || value === undefined || !isFinite(value) || value < 0) return null
    if (value > 300) return 6
    if (value > 200) return 5
    if (value > 150) return 4
    if (value > 100) return 3
    if (value > 50) return 2
    return 1
}

// STANDARDIZATION
// --------------------------------------------------------------------------

/**
 * Standardize the weather data returned by a provider.
 * @param raw The provider weather data.
 * @param lat The latitude.
 * @param lon The longitude.
 */
export const toWeatherData = (raw: ProviderWeather, lat: number, lon: number): WeatherData => {
    const date = new Date(raw.time * 1000)
    const precipitation = raw.precipitation ?? 0
    const isDay = raw.isDay ?? isDaytime(lat, lon, date)
    const condition = raw.condition || deriveCondition(raw)
    const windDirection = round(raw.windDirection, 0)

    return {
        date: date.toISOString(),
        condition: condition,
        summary: conditionSummaries[condition],
        icon: getIcon(condition, isDay, getMoonPhase(date)),
        isDay: isDay,
        temperature: round(raw.temperature),
        feelsLike: round(raw.feelsLike ?? raw.temperature),
        dewPoint: round(raw.dewPoint),
        humidity: round(raw.humidity, 0),
        pressure: round(raw.pressure, 0),
        windSpeed: round(raw.windSpeed),
        windGust: round(raw.windGust),
        windDirection: windDirection === null ? null : windDirection % 360,
        cloudCover: round(raw.cloudCover, 0),
        visibility: round(raw.visibility),
        uvIndex: round(raw.uvIndex),
        precipitation: round(precipitation),
        precipitationProbability: round(raw.precipitationProbability, 0),
        precipitationType: raw.precipitationType || getPrecipitationType(condition, precipitation, raw.temperature),
        aqi: raw.aqi ?? null
    }
}

/**
 * Helpers to aggregate hourly values.
 */
const values = (hours: WeatherData[], key: keyof WeatherData): number[] => hours.map((h) => h[key] as number).filter((v) => v !== null && v !== undefined && isFinite(v))
const avg = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null)
const max = (list: number[]) => (list.length ? Math.max(...list) : null)
const min = (list: number[]) => (list.length ? Math.min(...list) : null)
const sum = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) : null)
const avgDirection = (list: number[]): number | null => {
    if (!list.length) return null
    const x = sum(list.map((d) => Math.cos(d * rad)))
    const y = sum(list.map((d) => Math.sin(d * rad)))
    return (Math.atan2(y, x) / rad + 360) % 360
}

/**
 * Standardize the daily forecast returned by a provider. Missing values are aggregated from the hourly data.
 * @param raw The provider daily data.
 * @param hours Standardized hourly data for the day.
 * @param lat The latitude.
 * @param lon The longitude.
 * @param utcOffset UTC offset of the location, in seconds.
 */
export const toDailyForecast = (raw: ProviderDay, hours: WeatherData[], lat: number, lon: number, utcOffset: number): DailyForecast => {
    const noon = localNoon(raw.date, utcOffset)
    const suntimes = getSuntimes(lat, lon, noon)
    const moonPhase = getMoonPhase(noon)
    const temperatureMin = raw.temperatureMin ?? min(values(hours, "temperature"))
    const temperatureMax = raw.temperatureMax ?? max(values(hours, "temperature"))
    const precipitation = raw.precipitation ?? sum(values(hours, "precipitation")) ?? 0
    const cloudCover = raw.cloudCover ?? avg(values(hours, "cloudCover"))
    const visibility = raw.visibility ?? avg(values(hours, "visibility"))
    const avgTemp = temperatureMin !== null && temperatureMax !== null ? (temperatureMin + temperatureMax) / 2 : null
    const condition = raw.condition || deriveCondition({precipitation, temperature: avgTemp, cloudCover, visibility}, true)
    const windDirection = round(raw.windDirection ?? avgDirection(values(hours, "windDirection")), 0)
    const aqi = raw.aqi ?? max(values(hours, "aqi"))

    return {
        date: raw.date,
        condition: condition,
        summary: conditionSummaries[condition],
        icon: getIcon(condition, true, moonPhase),
        temperatureMin: round(temperatureMin),
        temperatureMax: round(temperatureMax),
        feelsLikeMin: round(raw.feelsLikeMin ?? min(values(hours, "feelsLike"))),
        feelsLikeMax: round(raw.feelsLikeMax ?? max(values(hours, "feelsLike"))),
        dewPoint: round(raw.dewPoint ?? avg(values(hours, "dewPoint"))),
        humidity: round(raw.humidity ?? avg(values(hours, "humidity")), 0),
        pressure: round(raw.pressure ?? avg(values(hours, "pressure")), 0),
        windSpeed: round(raw.windSpeed ?? max(values(hours, "windSpeed"))),
        windGust: round(raw.windGust ?? max(values(hours, "windGust"))),
        windDirection: windDirection === null ? null : windDirection % 360,
        cloudCover: round(cloudCover, 0),
        visibility: round(visibility),
        uvIndex: round(raw.uvIndex ?? max(values(hours, "uvIndex"))),
        precipitation: round(precipitation),
        precipitationProbability: round(raw.precipitationProbability ?? max(values(hours, "precipitationProbability")), 0),
        precipitationType: raw.precipitationType || getPrecipitationType(condition, precipitation, avgTemp),
        aqi: aqi ?? null,
        sunrise: suntimes.sunrise,
        sunset: suntimes.sunset,
        moonPhase: moonPhase,
        hours: hours
    }
}
