// MultiWeather: Bright Sky provider (DWD data, Germany and surroundings)

import {ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, getApparentTemperature, getTimezoneOffset, kphToMs, localNoon, toLocalDate} from "../utils"

/**
 * Map Bright Sky icons and conditions to conditions.
 * @param icon The icon name.
 * @param condition The Bright Sky condition.
 */
const toCondition = (icon: string, condition: string): WeatherCondition => {
    if (condition == "thunderstorm" || icon == "thunderstorm") return "thunderstorm"
    if (["sleet", "hail"].includes(condition) || ["sleet", "hail"].includes(icon)) return "sleet"
    if (condition == "snow" || icon == "snow") return "snow"
    if (condition == "rain" || icon == "rain") return "rain"
    if (condition == "fog" || icon == "fog") return "fog"
    if (icon == "wind") return "windy"
    if (icon == "cloudy") return "cloudy"
    if (icon?.startsWith("partly-cloudy")) return "partly-cloudy"
    if (icon?.startsWith("clear")) return "clear"
    return undefined
}

/**
 * Transform current or hourly data. Values without suffix are hourly, current data
 * has values with the _10, _30 and _60 (minutes) suffixes.
 * @param data The weather record.
 * @param suffix Suffix of the values for current data.
 */
const toWeather = (data: any, suffix: string = ""): ProviderWeather => {
    const icon: string = data.icon || ""
    const windSpeed = kphToMs(data[`wind_speed${suffix}`])

    return {
        time: Math.floor(Date.parse(data.timestamp) / 1000),
        condition: toCondition(icon, data.condition),
        isDay: icon.endsWith("-day") ? true : icon.endsWith("-night") ? false : undefined,
        temperature: data.temperature,
        feelsLike: getApparentTemperature(data.temperature, data.relative_humidity, windSpeed),
        dewPoint: data.dew_point,
        humidity: data.relative_humidity,
        pressure: data.pressure_msl,
        windSpeed: windSpeed,
        windGust: kphToMs(data[`wind_gust_speed${suffix}`]),
        windDirection: data[`wind_direction${suffix}`],
        cloudCover: data.cloud_cover,
        visibility: data.visibility !== null && data.visibility !== undefined ? data.visibility / 1000 : null,
        precipitation: suffix ? data.precipitation_60 : data.precipitation,
        precipitationProbability: data.precipitation_probability
    }
}

/**
 * Bright Sky weather API (https://brightsky.dev), with data from the German Weather Service (DWD).
 * The API has no timezone data, so the timezone from settings is used to group hours into days.
 */
const brightsky: WeatherProvider = {
    name: "brightsky",
    title: "Bright Sky",
    requiresSecret: false,

    /**
     * Get the current weather.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const res = await fetchJson(`${ps.baseUrl}current_weather?lat=${lat}&lon=${lon}`)
        if (!res.weather?.timestamp) throw new Error("Bright Sky: missing current data")

        const timezone = ps.timezone || "Europe/Berlin"
        return {timezone, utcOffset: getTimezoneOffset(timezone, new Date(Date.now())), data: toWeather(res.weather, "_10")}
    },

    /**
     * Get the hourly forecast, starting at the local midnight. Days are built from the hourly data.
     */
    forecast: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const timezone = ps.timezone || "Europe/Berlin"
        const utcOffset = getTimezoneOffset(timezone, new Date(Date.now()))
        const start = localNoon(toLocalDate(Date.now() / 1000, utcOffset), utcOffset).valueOf() - 12 * 3600 * 1000
        const end = start + days * 24 * 3600 * 1000
        const url = `${ps.baseUrl}weather?lat=${lat}&lon=${lon}&date=${new Date(start).toISOString()}&last_date=${new Date(end).toISOString()}`

        const res = await fetchJson(url)
        if (!res.weather?.length) throw new Error("Bright Sky: missing weather data")

        const hours: ProviderWeather[] = res.weather.map((h: any) => toWeather(h))
        const dates = [...new Set(hours.map((h) => toLocalDate(h.time, utcOffset)))]
        const resultDays: ProviderDay[] = dates.map((date) => ({date}))

        return {timezone, utcOffset, days: resultDays, hours}
    }
}

export default brightsky
