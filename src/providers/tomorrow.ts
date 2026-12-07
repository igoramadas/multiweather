// MultiWeather: Tomorrow.io provider

import {ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {estimateUtcOffset, fetchJson, toLocalDate} from "../utils"

/**
 * Map Tomorrow.io weather codes to conditions.
 * @param code The Tomorrow.io weather code (4 or 5 digits).
 */
const toCondition = (code: number): WeatherCondition => {
    if (!code) return undefined
    if (code > 9999) code = Math.floor(code / 10)
    if (code == 1000) return "clear"
    if (code == 1100) return "mostly-clear"
    if (code == 1101) return "partly-cloudy"
    if (code == 1001 || code == 1102) return "cloudy"
    if (code >= 2000 && code < 3000) return "fog"
    if (code >= 3000 && code < 4000) return "windy"
    if (code == 4000) return "drizzle"
    if (code == 4201) return "heavy-rain"
    if (code >= 4000 && code < 5000) return "rain"
    if (code == 5101) return "heavy-snow"
    if (code >= 5000 && code < 6000) return "snow"
    if (code >= 6000 && code < 8000) return "sleet"
    if (code == 8000) return "thunderstorm"
    return undefined
}

/**
 * Estimate the UTC offset based on the daily timesteps, which start at 6am local time.
 * Falls back to the longitude based estimation if the result doesn't look right.
 * @param dailyTime Time of the first daily timestep.
 * @param lon The longitude.
 */
const getUtcOffset = (dailyTime: string, lon: number): number => {
    const date = new Date(dailyTime)
    const estimated = lon / 15
    if (isNaN(date.valueOf())) return estimateUtcOffset(lon)

    let offset = 6 - (date.getUTCHours() + date.getUTCMinutes() / 60)
    while (offset - estimated > 12) offset -= 24
    while (estimated - offset > 12) offset += 24

    return Math.abs(offset - estimated) <= 3 ? Math.round(offset * 3600) : estimateUtcOffset(lon)
}

/**
 * Sum the passed values, ignoring invalid ones.
 */
const sum = (...list: number[]): number => list.filter((v) => typeof v == "number" && isFinite(v)).reduce((a, b) => a + b, 0)

/**
 * Transform realtime or hourly data.
 */
const toWeather = (time: string, v: any): ProviderWeather => ({
    time: Math.floor(new Date(time).valueOf() / 1000),
    condition: toCondition(v.weatherCode),
    temperature: v.temperature,
    feelsLike: v.temperatureApparent,
    dewPoint: v.dewPoint,
    humidity: v.humidity,
    pressure: v.pressureSeaLevel ?? v.pressureSurfaceLevel,
    windSpeed: v.windSpeed,
    windGust: v.windGust,
    windDirection: v.windDirection,
    cloudCover: v.cloudCover,
    visibility: v.visibility,
    uvIndex: v.uvIndex,
    precipitation: sum(v.rainIntensity, v.snowIntensity, v.sleetIntensity, v.freezingRainIntensity),
    precipitationProbability: v.precipitationProbability
})

/**
 * Tomorrow.io weather API.
 */
const tomorrow: WeatherProvider = {
    name: "tomorrow",
    title: "Tomorrow.io",
    requiresSecret: true,

    /**
     * Get the current weather.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const url = `${ps.baseUrl}weather/realtime?location=${lat},${lon}&units=metric&apikey=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        if (!res.data?.values) throw new Error("Tomorrow.io: missing realtime data")

        return {data: toWeather(res.data.time, res.data.values)}
    },

    /**
     * Get the daily and hourly forecast.
     */
    forecast: async (lat: number, lon: number, _days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const url = `${ps.baseUrl}weather/forecast?location=${lat},${lon}&timesteps=1h,1d&units=metric&apikey=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        const daily: any[] = res.timelines?.daily
        if (!daily?.length) throw new Error("Tomorrow.io: missing daily data")

        const utcOffset = getUtcOffset(daily[0].time, lon)

        const days: ProviderDay[] = daily.map((d: any) => {
            const v = d.values || {}
            return {
                date: toLocalDate(Math.floor(new Date(d.time).valueOf() / 1000), utcOffset),
                condition: toCondition(v.weatherCodeMax),
                temperatureMin: v.temperatureMin,
                temperatureMax: v.temperatureMax,
                feelsLikeMin: v.temperatureApparentMin,
                feelsLikeMax: v.temperatureApparentMax,
                dewPoint: v.dewPointAvg,
                humidity: v.humidityAvg,
                pressure: v.pressureSeaLevelAvg ?? v.pressureSurfaceLevelAvg,
                windSpeed: v.windSpeedMax,
                windGust: v.windGustMax,
                windDirection: v.windDirectionAvg,
                cloudCover: v.cloudCoverAvg,
                visibility: v.visibilityAvg,
                uvIndex: v.uvIndexMax,
                precipitation: sum(v.rainAccumulationSum, v.snowAccumulationLweSum, v.sleetAccumulationLweSum, v.iceAccumulationLweSum),
                precipitationProbability: v.precipitationProbabilityMax
            }
        })

        const hours = (res.timelines.hourly || []).map((h: any) => toWeather(h.time, h.values || {}))
        return {utcOffset, days, hours}
    }
}

export default tomorrow
