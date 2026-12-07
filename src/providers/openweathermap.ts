// MultiWeather: OpenWeatherMap provider (One Call API 3.0)

import {ProviderAirQualityResult, ProviderDay, ProviderForecastResult, ProviderNowResult, ProviderSettings, ProviderWeather, WeatherCondition, WeatherProvider} from "../types"
import {fetchJson, toLocalDate} from "../utils"

/**
 * Map OpenWeatherMap condition IDs to conditions.
 * @param id The OpenWeatherMap weather condition ID.
 */
const toCondition = (id: number): WeatherCondition => {
    if (!id) return undefined
    if (id >= 200 && id < 300) return "thunderstorm"
    if (id == 302 || id == 312 || id == 314) return "rain"
    if (id >= 300 && id < 400) return "drizzle"
    if (id == 511) return "sleet"
    if ((id >= 502 && id <= 504) || id == 522) return "heavy-rain"
    if (id >= 500 && id < 600) return "rain"
    if (id >= 611 && id <= 616) return "sleet"
    if (id == 602 || id == 622) return "heavy-snow"
    if (id >= 600 && id < 700) return "snow"
    if (id == 771 || id == 781) return "windy"
    if (id >= 700 && id < 800) return "fog"
    if (id == 800) return "clear"
    if (id == 801) return "mostly-clear"
    if (id == 802) return "partly-cloudy"
    if (id > 802) return "cloudy"
    return undefined
}

/**
 * Get the precipitation amount, which can be a number or an object with the "1h" value.
 */
const getMm = (value: any): number => (value === null || value === undefined ? 0 : typeof value == "number" ? value : value["1h"] || 0)

/**
 * Transform current or hourly data.
 */
const toWeather = (data: any): ProviderWeather => {
    const weather = data.weather?.[0] || {}
    const icon: string = weather.icon || ""

    return {
        time: data.dt,
        condition: toCondition(weather.id),
        isDay: icon.endsWith("d") ? true : icon.endsWith("n") ? false : undefined,
        temperature: data.temp,
        feelsLike: data.feels_like,
        dewPoint: data.dew_point,
        humidity: data.humidity,
        pressure: data.pressure,
        windSpeed: data.wind_speed,
        windGust: data.wind_gust,
        windDirection: data.wind_deg,
        cloudCover: data.clouds,
        visibility: data.visibility !== null && data.visibility !== undefined ? data.visibility / 1000 : null,
        uvIndex: data.uvi,
        precipitation: getMm(data.rain) + getMm(data.snow),
        precipitationProbability: data.pop !== null && data.pop !== undefined ? data.pop * 100 : null
    }
}

/**
 * OpenWeatherMap weather API.
 */
const openweathermap: WeatherProvider = {
    name: "openweathermap",
    title: "OpenWeatherMap",
    requiresSecret: true,

    /**
     * Get the current weather.
     */
    now: async (lat: number, lon: number, ps: ProviderSettings): Promise<ProviderNowResult> => {
        const url = `${ps.baseUrl}?lat=${lat}&lon=${lon}&units=metric&exclude=minutely,hourly,daily,alerts&appid=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        if (!res.current) throw new Error("OpenWeatherMap: missing current data")

        return {timezone: res.timezone, utcOffset: res.timezone_offset, data: toWeather(res.current)}
    },

    /**
     * Get the daily and hourly forecast. Hourly data is available for the next 48 hours only.
     */
    forecast: async (lat: number, lon: number, _days: number, ps: ProviderSettings): Promise<ProviderForecastResult> => {
        const url = `${ps.baseUrl}?lat=${lat}&lon=${lon}&units=metric&exclude=minutely,current,alerts&appid=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        if (!res.daily) throw new Error("OpenWeatherMap: missing daily data")

        const utcOffset = res.timezone_offset || 0

        const days: ProviderDay[] = res.daily.map((d: any) => {
            const feelsLike = Object.values(d.feels_like || {}).filter((v) => typeof v == "number") as number[]
            const weather = d.weather?.[0] || {}

            return {
                date: toLocalDate(d.dt, utcOffset),
                condition: toCondition(weather.id),
                temperatureMin: d.temp?.min,
                temperatureMax: d.temp?.max,
                feelsLikeMin: feelsLike.length ? Math.min(...feelsLike) : null,
                feelsLikeMax: feelsLike.length ? Math.max(...feelsLike) : null,
                dewPoint: d.dew_point,
                humidity: d.humidity,
                pressure: d.pressure,
                windSpeed: d.wind_speed,
                windGust: d.wind_gust,
                windDirection: d.wind_deg,
                cloudCover: d.clouds,
                uvIndex: d.uvi,
                precipitation: getMm(d.rain) + getMm(d.snow),
                precipitationProbability: d.pop !== null && d.pop !== undefined ? d.pop * 100 : null
            }
        })

        return {timezone: res.timezone, utcOffset, days, hours: (res.hourly || []).map(toWeather)}
    },

    /**
     * Get the air quality. OpenWeatherMap's index (1 to 5) is mapped directly to the US EPA categories.
     */
    airQuality: async (lat: number, lon: number, days: number, ps: ProviderSettings): Promise<ProviderAirQualityResult> => {
        const path = days > 0 ? "/forecast" : ""
        const url = `${ps.aqiBaseUrl}${path}?lat=${lat}&lon=${lon}&appid=${encodeURIComponent(ps.secret)}`
        const res = await fetchJson(url)
        const list: any[] = res.list || []
        const hourly = new Map<number, number>()

        for (const item of list) {
            if (item.main?.aqi) hourly.set(item.dt, item.main.aqi)
        }

        return {current: list[0]?.main?.aqi ?? null, hourly}
    }
}

export default openweathermap
