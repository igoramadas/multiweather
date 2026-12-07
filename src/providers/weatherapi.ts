// MultiWeather: WeatherAPI.com provider

import {ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, kphToMs} from "../utils"

/**
 * Map WeatherAPI.com condition codes to conditions.
 * @param code The WeatherAPI.com condition code.
 */
const toCondition = (code: number): WeatherCondition => {
    if (!code) return undefined
    if (code == 1000) return "clear"
    if (code == 1003) return "partly-cloudy"
    if (code == 1006 || code == 1009) return "cloudy"
    if (code == 1030 || code == 1135 || code == 1147) return "fog"
    if (code == 1087 || (code >= 1273 && code <= 1282)) return "thunderstorm"
    if (code == 1117 || code == 1222 || code == 1225 || code == 1258) return "heavy-snow"
    if (code == 1066 || code == 1114 || (code >= 1210 && code <= 1219) || code == 1255) return "snow"
    if (code == 1069 || code == 1072 || code == 1168 || code == 1171 || (code >= 1198 && code <= 1207) || code == 1237 || code == 1249 || code == 1252 || code == 1261 || code == 1264) return "sleet"
    if (code == 1150 || code == 1153) return "drizzle"
    if (code == 1192 || code == 1195 || code == 1246) return "heavy-rain"
    if (code == 1063 || (code >= 1180 && code <= 1189) || code == 1240 || code == 1243) return "rain"
    return undefined
}

/**
 * Get the UTC offset (seconds) from the location's local time, rounded to 15 minutes.
 * @param location Location data returned by WeatherAPI.com.
 */
const getUtcOffset = (location: any): number => {
    if (!location?.localtime || !location?.localtime_epoch) return undefined
    // Hours are not zero padded ("2026-12-07 9:05").
    const parts = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})/.exec(location.localtime)
    if (!parts) return undefined
    const [y, m, d, hh, mm] = parts.slice(1).map((v) => parseInt(v))
    const localAsUtc = Date.UTC(y, m - 1, d, hh, mm) / 1000
    return Math.round((localAsUtc - location.localtime_epoch) / 900) * 900
}

/**
 * Get the max of the passed values, ignoring invalid ones.
 */
const max = (...list: number[]): number => {
    const valid = list.filter((v) => typeof v == "number" && isFinite(v))
    return valid.length ? Math.max(...valid) : null
}

/**
 * Transform current or hourly data.
 */
const toWeather = (time: number, data: any): ProviderWeather => ({
    time: time,
    condition: toCondition(data.condition?.code),
    isDay: data.is_day === null || data.is_day === undefined ? undefined : data.is_day == 1,
    temperature: data.temp_c,
    feelsLike: data.feelslike_c,
    dewPoint: data.dewpoint_c,
    humidity: data.humidity,
    pressure: data.pressure_mb,
    windSpeed: kphToMs(data.wind_kph),
    windGust: kphToMs(data.gust_kph),
    windDirection: data.wind_degree,
    cloudCover: data.cloud,
    visibility: data.vis_km,
    uvIndex: data.uv,
    precipitation: data.precip_mm,
    precipitationProbability: max(data.chance_of_rain, data.chance_of_snow),
    aqi: data.air_quality?.["us-epa-index"] ?? null
})

/**
 * WeatherAPI.com weather API.
 */
const weatherapi: WeatherProvider = {
    name: "weatherapi",
    title: "WeatherAPI.com",
    requiresSecret: true,

    /**
     * Get the current weather.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const url = `${ps.baseUrl}current.json?q=${lat},${lon}&aqi=yes&key=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        if (!res.current) throw new Error("WeatherAPI.com: missing current data")

        return {timezone: res.location?.tz_id, utcOffset: getUtcOffset(res.location), data: toWeather(res.current.last_updated_epoch, res.current)}
    },

    /**
     * Get the daily and hourly forecast.
     */
    forecast: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const url = `${ps.baseUrl}forecast.json?q=${lat},${lon}&days=${days}&aqi=yes&alerts=no&key=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        const forecastDays: any[] = res.forecast?.forecastday
        if (!forecastDays?.length) throw new Error("WeatherAPI.com: missing forecast data")

        const resultDays: ProviderDay[] = []
        const resultHours: ProviderWeather[] = []

        for (const fd of forecastDays) {
            const d = fd.day || {}

            resultDays.push({
                date: fd.date,
                condition: toCondition(d.condition?.code),
                temperatureMin: d.mintemp_c,
                temperatureMax: d.maxtemp_c,
                humidity: d.avghumidity,
                windSpeed: kphToMs(d.maxwind_kph),
                visibility: d.avgvis_km,
                uvIndex: d.uv,
                precipitation: d.totalprecip_mm,
                precipitationProbability: max(d.daily_chance_of_rain, d.daily_chance_of_snow),
                aqi: d.air_quality?.["us-epa-index"] ?? undefined
            })

            for (const h of fd.hour || []) {
                resultHours.push(toWeather(h.time_epoch, h))
            }
        }

        return {timezone: res.location?.tz_id, utcOffset: getUtcOffset(res.location), days: resultDays, hours: resultHours}
    }
}

export default weatherapi
