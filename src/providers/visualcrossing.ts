// MultiWeather: Visual Crossing provider

import {PrecipitationType, ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, kphToMs} from "../utils"

/**
 * Map Visual Crossing icons (icons2 set) and precipitation types to conditions.
 * @param icon The icon name.
 * @param preciptype Precipitation types.
 */
const toCondition = (icon: string, preciptype: string[]): WeatherCondition => {
    if (!icon) return undefined
    if (icon.startsWith("thunder")) return "thunderstorm"
    if (preciptype?.includes("freezingrain") || preciptype?.includes("ice")) return "sleet"
    if (icon.startsWith("snow")) return "snow"
    if (icon == "rain" || icon.startsWith("showers")) return "rain"
    if (icon == "fog") return "fog"
    if (icon == "wind") return "windy"
    if (icon == "cloudy") return "cloudy"
    if (icon.startsWith("partly-cloudy")) return "partly-cloudy"
    if (icon.startsWith("clear")) return "clear"
    return undefined
}

/**
 * Map Visual Crossing precipitation types.
 * @param preciptype Precipitation types.
 */
const toPrecipitationType = (preciptype: string[]): PrecipitationType => {
    if (!preciptype?.length) return undefined
    if (preciptype.includes("snow")) return "snow"
    if (preciptype.includes("freezingrain") || preciptype.includes("ice")) return "sleet"
    if (preciptype.includes("rain")) return "rain"
    return undefined
}

/**
 * Get the unix timestamp from the epoch, or from the local date and time (anonymous requests have no epochs).
 */
const toUnix = (epoch: number, date: string, time: string, tzoffset: number): number => {
    if (epoch) return epoch
    const [y, m, d] = date.split("-").map((v) => parseInt(v))
    const [hh, mm] = (time || "00:00").split(":").map((v) => parseInt(v))
    return (Date.UTC(y, m - 1, d, hh, mm) - (tzoffset || 0) * 3600 * 1000) / 1000
}

/**
 * Transform current or hourly data.
 */
const toWeather = (time: number, data: any): ProviderWeather => {
    const icon: string = data.icon || ""

    return {
        time: time,
        condition: toCondition(icon, data.preciptype),
        isDay: icon.endsWith("-day") ? true : icon.endsWith("-night") ? false : undefined,
        temperature: data.temp,
        feelsLike: data.feelslike,
        dewPoint: data.dew,
        humidity: data.humidity,
        pressure: data.pressure,
        windSpeed: kphToMs(data.windspeed),
        windGust: kphToMs(data.windgust),
        windDirection: data.winddir,
        cloudCover: data.cloudcover,
        visibility: data.visibility,
        uvIndex: data.uvindex,
        precipitation: data.precip,
        precipitationProbability: data.precipprob,
        precipitationType: toPrecipitationType(data.preciptype)
    }
}

/**
 * Get the API key query. The key is optional, as anonymous requests are allowed (with limited data).
 */
const apiKey = (ps: ProviderSettings) => (ps.secret ? `&key=${encodeURIComponent(ps.secret)}` : "")

/**
 * Visual Crossing weather API.
 */
const visualcrossing: WeatherProvider = {
    name: "visualcrossing",
    title: "Visual Crossing",
    requiresSecret: false,

    /**
     * Get the current weather. Falls back to the current hour if there's no current conditions data.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const url = `${ps.baseUrl}timeline/${lat},${lon}/today?unitGroup=metric&include=current,hours&iconSet=icons2${apiKey(ps)}`
        const res = await fetchJson(url)
        const day = res.days?.[0]
        let current = res.currentConditions
        let time: number

        if (current) {
            time = toUnix(current.datetimeEpoch, day?.datetime, current.datetime, res.tzoffset)
        } else if (day?.hours?.length) {
            const now = Date.now() / 1000
            const hours = day.hours.map((h: any) => ({time: toUnix(h.datetimeEpoch, day.datetime, h.datetime, res.tzoffset), data: h}))
            const closest = hours.reduce((a: any, b: any) => (Math.abs(b.time - now) < Math.abs(a.time - now) ? b : a))
            current = closest.data
            time = closest.time
        } else {
            throw new Error("Visual Crossing: missing current data")
        }

        return {timezone: res.timezone, utcOffset: Math.round((res.tzoffset || 0) * 3600), data: toWeather(time, current)}
    },

    /**
     * Get the daily and hourly forecast.
     */
    forecast: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const period = days > 1 ? `next${days - 1}days` : "today"
        const url = `${ps.baseUrl}timeline/${lat},${lon}/${period}?unitGroup=metric&include=days,hours&iconSet=icons2${apiKey(ps)}`
        const res = await fetchJson(url)
        if (!res.days?.length) throw new Error("Visual Crossing: missing daily data")

        const resultDays: ProviderDay[] = []
        const resultHours: ProviderWeather[] = []

        for (const d of res.days) {
            resultDays.push({
                date: d.datetime,
                condition: toCondition(d.icon, d.preciptype),
                temperatureMin: d.tempmin,
                temperatureMax: d.tempmax,
                feelsLikeMin: d.feelslikemin,
                feelsLikeMax: d.feelslikemax,
                dewPoint: d.dew,
                humidity: d.humidity,
                pressure: d.pressure,
                windSpeed: kphToMs(d.windspeed),
                windGust: kphToMs(d.windgust),
                windDirection: d.winddir,
                cloudCover: d.cloudcover,
                visibility: d.visibility,
                uvIndex: d.uvindex,
                precipitation: d.precip,
                precipitationProbability: d.precipprob,
                precipitationType: toPrecipitationType(d.preciptype)
            })

            for (const h of d.hours || []) {
                resultHours.push(toWeather(toUnix(h.datetimeEpoch, d.datetime, h.datetime, res.tzoffset), h))
            }
        }

        return {timezone: res.timezone, utcOffset: Math.round((res.tzoffset || 0) * 3600), days: resultDays, hours: resultHours}
    },

    /**
     * Each forecast day counts as a separate record on the Visual Crossing billing.
     */
    forecastCost: (days: number): number => days
}

export default visualcrossing
