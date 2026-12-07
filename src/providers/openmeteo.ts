// MultiWeather: Open-Meteo provider

import {ProviderAirQualityResult, ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, toLocalDate, usAqiToCategory} from "../utils"

const currentFields = "temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index"
const hourlyFields = `${currentFields},precipitation_probability`
const dailyFields = "weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant,uv_index_max"

/**
 * Map WMO weather codes to conditions.
 * @param code The WMO weather code.
 */
const toCondition = (code: number): WeatherCondition => {
    if (code === null || code === undefined) return undefined
    if (code == 0) return "clear"
    if (code == 1) return "mostly-clear"
    if (code == 2) return "partly-cloudy"
    if (code == 3) return "cloudy"
    if (code == 45 || code == 48) return "fog"
    if (code == 56 || code == 57 || code == 66 || code == 67) return "sleet"
    if (code >= 51 && code <= 55) return "drizzle"
    if (code == 65 || code == 82) return "heavy-rain"
    if ((code >= 61 && code <= 64) || code == 80 || code == 81) return "rain"
    if (code == 75 || code == 86) return "heavy-snow"
    if ((code >= 71 && code <= 77) || code == 85) return "snow"
    if (code >= 95) return "thunderstorm"
    return undefined
}

/**
 * Get the API key query (only needed for commercial plans).
 */
const apiKey = (ps: ProviderSettings) => (ps.secret ? `&apikey=${encodeURIComponent(ps.secret)}` : "")

/**
 * Open-Meteo weather API.
 */
const openmeteo: WeatherProvider = {
    name: "openmeteo",
    title: "Open-Meteo",
    requiresSecret: false,

    /**
     * Get the current weather.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const url = `${ps.baseUrl}?latitude=${lat}&longitude=${lon}&current=${currentFields}&wind_speed_unit=ms&timezone=auto&timeformat=unixtime${apiKey(ps)}`
        const res = await fetchJson(url)
        const c = res.current
        if (!c) throw new Error("Open-Meteo: missing current data")

        // Precipitation is the sum of the current interval (usually 15 minutes), convert to mm/h.
        const precipitation = c.precipitation !== null && c.interval ? (c.precipitation * 3600) / c.interval : c.precipitation

        const data: ProviderWeather = {
            time: c.time,
            condition: toCondition(c.weather_code),
            isDay: c.is_day === null || c.is_day === undefined ? undefined : c.is_day == 1,
            temperature: c.temperature_2m,
            feelsLike: c.apparent_temperature,
            dewPoint: c.dew_point_2m,
            humidity: c.relative_humidity_2m,
            pressure: c.pressure_msl,
            windSpeed: c.wind_speed_10m,
            windGust: c.wind_gusts_10m,
            windDirection: c.wind_direction_10m,
            cloudCover: c.cloud_cover,
            visibility: c.visibility !== null && c.visibility !== undefined ? c.visibility / 1000 : null,
            uvIndex: c.uv_index,
            precipitation: precipitation
        }

        return {timezone: res.timezone, utcOffset: res.utc_offset_seconds, data}
    },

    /**
     * Get the daily and hourly forecast.
     */
    forecast: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const url = `${ps.baseUrl}?latitude=${lat}&longitude=${lon}&daily=${dailyFields}&hourly=${hourlyFields}&forecast_days=${days}&wind_speed_unit=ms&timezone=auto&timeformat=unixtime${apiKey(ps)}`
        const res = await fetchJson(url)
        if (!res.daily?.time || !res.hourly?.time) throw new Error("Open-Meteo: missing daily or hourly data")

        const utcOffset = res.utc_offset_seconds || 0
        const d = res.daily
        const h = res.hourly

        const resultDays: ProviderDay[] = d.time.map((time: number, i: number) => ({
            date: toLocalDate(time, utcOffset),
            condition: toCondition(d.weather_code?.[i]),
            temperatureMin: d.temperature_2m_min?.[i],
            temperatureMax: d.temperature_2m_max?.[i],
            feelsLikeMin: d.apparent_temperature_min?.[i],
            feelsLikeMax: d.apparent_temperature_max?.[i],
            windSpeed: d.wind_speed_10m_max?.[i],
            windGust: d.wind_gusts_10m_max?.[i],
            windDirection: d.wind_direction_10m_dominant?.[i],
            uvIndex: d.uv_index_max?.[i],
            precipitation: d.precipitation_sum?.[i],
            precipitationProbability: d.precipitation_probability_max?.[i]
        }))

        const resultHours: ProviderWeather[] = h.time.map((time: number, i: number) => ({
            time: time,
            condition: toCondition(h.weather_code?.[i]),
            isDay: h.is_day?.[i] === null || h.is_day?.[i] === undefined ? undefined : h.is_day[i] == 1,
            temperature: h.temperature_2m?.[i],
            feelsLike: h.apparent_temperature?.[i],
            dewPoint: h.dew_point_2m?.[i],
            humidity: h.relative_humidity_2m?.[i],
            pressure: h.pressure_msl?.[i],
            windSpeed: h.wind_speed_10m?.[i],
            windGust: h.wind_gusts_10m?.[i],
            windDirection: h.wind_direction_10m?.[i],
            cloudCover: h.cloud_cover?.[i],
            visibility: h.visibility?.[i] !== null && h.visibility?.[i] !== undefined ? h.visibility[i] / 1000 : null,
            uvIndex: h.uv_index?.[i],
            precipitation: h.precipitation?.[i],
            precipitationProbability: h.precipitation_probability?.[i]
        }))

        return {timezone: res.timezone, utcOffset, days: resultDays, hours: resultHours}
    },

    /**
     * Get the air quality, using the US AQI.
     */
    airQuality: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderAirQualityResult> => {
        const url = `${ps.aqiBaseUrl}?latitude=${lat}&longitude=${lon}&current=us_aqi&hourly=us_aqi&forecast_days=${Math.min(Math.max(days, 1), 7)}&timeformat=unixtime${apiKey(ps)}`
        const res = await fetchJson(url)
        const hourly = new Map<number, number>()

        res.hourly?.time?.forEach((time: number, i: number) => {
            const value = usAqiToCategory(res.hourly.us_aqi?.[i])
            if (value !== null) hourly.set(time, value)
        })

        return {current: usAqiToCategory(res.current?.us_aqi), hourly}
    }
}

export default openmeteo
