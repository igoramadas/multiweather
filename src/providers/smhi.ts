// MultiWeather: SMHI provider (Sweden)

import {PrecipitationType, ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, getApparentTemperature, getTimezoneOffset, toLocalDate} from "../utils"

/**
 * Map SMHI weather symbol codes to conditions.
 * @param code The SMHI symbol code.
 */
const toCondition = (code: number): WeatherCondition => {
    if (code == 1) return "clear"
    if (code == 2) return "mostly-clear"
    if (code == 3 || code == 4) return "partly-cloudy"
    if (code == 5 || code == 6) return "cloudy"
    if (code == 7) return "fog"
    if (code == 8 || code == 18) return "drizzle"
    if (code == 9 || code == 19) return "rain"
    if (code == 10 || code == 20) return "heavy-rain"
    if (code == 11 || code == 21) return "thunderstorm"
    if (code >= 12 && code <= 14) return "sleet"
    if (code >= 22 && code <= 24) return "sleet"
    if ([15, 16, 25, 26].includes(code)) return "snow"
    if (code == 17 || code == 27) return "heavy-snow"
    return undefined
}

/**
 * Map SMHI snow1g precipitation types (WMO GRIB Code Table 4.201) to standardized types.
 * @param category The predominant precipitation type at surface.
 * @param precipitation The precipitation amount in mm.
 */
const toPrecipitationType = (category: number, precipitation: number): PrecipitationType => {
    if (!(precipitation > 0)) return undefined
    if (category == 1 || category == 2 || category == 11) return "rain"
    if (category == 3 || category == 4 || category == 7 || category == 8 || category == 10 || category == 12) return "sleet"
    if (category == 5 || category == 6 || category == 9) return "snow"
    return undefined
}

/**
 * Return an SMHI parameter, treating its missing-value sentinel as absent.
 * @param entry The SMHI time-series entry.
 * @param name The parameter name.
 */
const parameter = (entry: any, name: string): number | null => {
    const value = entry?.data?.[name]
    return typeof value == "number" && isFinite(value) && value != 9999 ? value : null
}

/**
 * Convert an SMHI time-series entry to a standardized provider value.
 * @param entry The SMHI time-series entry.
 * @param time Unix timestamp in seconds.
 * @param precipitation Hourly precipitation amount in mm.
 */
const toWeather = (entry: any, time: number, precipitation: number): ProviderWeather => {
    const temperature = parameter(entry, "air_temperature")
    const humidity = parameter(entry, "relative_humidity")
    const windSpeed = parameter(entry, "wind_speed")
    const cloudCover = parameter(entry, "cloud_area_fraction")

    return {
        time,
        condition: toCondition(parameter(entry, "symbol_code")),
        temperature,
        feelsLike: getApparentTemperature(temperature, humidity, windSpeed),
        humidity,
        pressure: parameter(entry, "air_pressure_at_mean_sea_level"),
        windSpeed,
        windGust: parameter(entry, "wind_speed_of_gust"),
        windDirection: parameter(entry, "wind_from_direction"),
        cloudCover: cloudCover === null ? null : Math.min(100, cloudCover * 12.5),
        visibility: parameter(entry, "visibility_in_air"),
        precipitation,
        precipitationProbability: parameter(entry, "probability_of_precipitation"),
        precipitationType: toPrecipitationType(parameter(entry, "predominant_precipitation_type_at_surface"), precipitation)
    }
}

/**
 * Build the SMHI point forecast URL.
 * @param lat Latitude.
 * @param lon Longitude.
 * @param ps Provider settings.
 */
const getUrl = (lat: number, lon: number, ps: ProviderSettings): string => `${ps.baseUrl}geotype/point/lon/${lon.toFixed(6)}/lat/${lat.toFixed(6)}/data.json`

/**
 * SMHI weather forecast API (https://www.smhi.se/en).
 * The API has no timezone data, so the timezone from settings is used to group hours into days.
 */
const smhi: WeatherProvider = {
    name: "smhi",
    title: "SMHI",
    requiresSecret: false,

    /**
     * Get the time-series entry closest to now.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const res = await fetchJson(getUrl(lat, lon, ps))
        if (!res.timeSeries?.length) throw new Error("SMHI: missing time series")

        const now = Date.now()
        const closest = res.timeSeries.reduce((best: any, entry: any) => (Math.abs(Date.parse(entry.time) - now) < Math.abs(Date.parse(best.time) - now) ? entry : best))
        const end = Date.parse(closest.time)
        const start = Date.parse(closest.intervalParametersStartTime || closest.time)
        const hours = Math.max(1, Math.round((end - start) / 3600000))
        const precipitation = (parameter(closest, "precipitation_amount_mean") ?? 0) / hours
        const timezone = ps.timezone || "Europe/Stockholm"

        return {timezone, utcOffset: getTimezoneOffset(timezone, new Date(end)), data: toWeather(closest, Math.floor(end / 1000), precipitation)}
    },

    /**
     * Get the daily and hourly forecast, expanding intervals longer than one hour.
     */
    forecast: async (lat: number, lon: number, _days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const res = await fetchJson(getUrl(lat, lon, ps))
        if (!res.timeSeries?.length) throw new Error("SMHI: missing time series")

        const timezone = ps.timezone || "Europe/Stockholm"
        const utcOffset = getTimezoneOffset(timezone, new Date(res.timeSeries[0].time))
        const hours: ProviderWeather[] = []
        const dailyPrecipitation = new Map<string, number>()

        for (const entry of res.timeSeries) {
            const end = Date.parse(entry.time)
            const start = Date.parse(entry.intervalParametersStartTime || entry.time)
            const intervalHours = Math.max(1, Math.round((end - start) / 3600000))
            const precipitation = (parameter(entry, "precipitation_amount_mean") ?? 0) / intervalHours

            for (let hour = intervalHours; hour > 0; hour--) {
                const time = Math.floor((end - (hour - 1) * 3600000) / 1000)
                const date = toLocalDate(time, utcOffset)
                dailyPrecipitation.set(date, (dailyPrecipitation.get(date) ?? 0) + precipitation)
                hours.push(toWeather(entry, time, precipitation))
            }
        }

        const dates = [...new Set(hours.map((hour) => toLocalDate(hour.time, utcOffset)))]
        const days: ProviderDay[] = dates.map((date) => ({date, precipitation: dailyPrecipitation.get(date) ?? 0}))
        return {timezone, utcOffset, days, hours}
    }
}

export default smhi
