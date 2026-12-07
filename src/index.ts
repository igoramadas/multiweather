// MultiWeather: Main

import {DailyForecast, ProviderAirQualityResult, ProviderForecastResult, ProviderSettings, ProviderStats, RequestOptions, WeatherData, WeatherForecast, WeatherNow, WeatherProvider} from "./types"
import {MultiWeatherError, estimateUtcOffset, getMoonPhase, getSuntimes, localNoon, parseCoordinates, toDailyForecast, toLocalDate, toWeatherData} from "./utils"
import {getPreferredProviders, isInArea} from "./rules"
import openmeteo from "./providers/openmeteo"
import openweathermap from "./providers/openweathermap"
import tomorrow from "./providers/tomorrow"
import visualcrossing from "./providers/visualcrossing"
import weatherapi from "./providers/weatherapi"
import brightsky from "./providers/brightsky"
import cache from "bitecache"
import logger from "anyhow"
import setmeup from "setmeup"
import path from "node:path"

/**
 * Rate limit periods (settings key and duration in milliseconds).
 */
const ratePeriods: [string, number][] = [
    ["perMinute", 60 * 1000],
    ["perHour", 60 * 60 * 1000],
    ["perDay", 24 * 60 * 60 * 1000]
]

/**
 * Name of the cache collection.
 */
const cacheCollection = "multiweather"

/**
 * Get current weather and forecasts from multiple weather providers.
 */
export class MultiWeather {
    private constructor() {}
    private static _instance: MultiWeather
    static get Instance(): MultiWeather {
        return this._instance || (this._instance = new this())
    }

    /** Available weather providers, keyed by name. */
    providers: {[name: string]: WeatherProvider} = {openmeteo, openweathermap, tomorrow, visualcrossing, weatherapi, brightsky}

    /** Runtime stats of each provider. */
    stats: {[name: string]: ProviderStats} = {}

    /** Rate limit usage of each provider, per period. */
    private usage: {[name: string]: {[period: string]: {window: number; count: number}}} = {}

    /** Pending requests, so concurrent requests for the same data share a single provider request. */
    private pending = new Map<string, Promise<any>>()

    /** Was init() called? */
    private initialized: boolean = false

    /**
     * Shortcut to the MultiWeather settings.
     */
    get settings(): any {
        return setmeup.settings.multiweather
    }

    // INIT
    // --------------------------------------------------------------------------

    /**
     * Load the default settings (without overwriting existing ones) and set up the cache.
     * Called automatically on the first request.
     */
    init = (): void => {
        if (this.initialized) return

        setmeup.load(path.join(__dirname, "..", "settings.default.json"), {overwrite: false})

        const cacheSettings = this.settings.cache || {}
        cache.setup(cacheCollection, {expiresIn: cacheSettings.now || 600, maxItems: cacheSettings.maxItems || 10000, clone: true})

        for (const name of Object.keys(this.providers)) {
            this.stats[name] = {requestCount: 0, errorCount: 0, repeatedErrors: 0}
            this.usage[name] = {}
        }

        const enabled = Object.keys(this.providers).filter((name) => !this.getUnavailableReason(name, 0))
        logger.info("MultiWeather.init", `Available providers: ${enabled.join(", ") || "none"}`)
        this.initialized = true
    }

    // MAIN METHODS
    // --------------------------------------------------------------------------

    /**
     * Get the current weather for the specified coordinates.
     * @param lat The latitude.
     * @param lon The longitude.
     * @param options Optional request options (provider, IP).
     */
    now = async (lat: number, lon: number, options?: RequestOptions): Promise<WeatherNow> => {
        this.init()

        const [latitude, longitude] = parseCoordinates(lat, lon)
        const forced = options?.provider?.toLowerCase() || null
        const cacheKey = `now:${latitude}:${longitude}:${forced || "auto"}`

        return this.cached(cacheKey, this.settings.cache?.now, async () => {
            const queue = this.getQueue(latitude, longitude, 0, forced, options?.ip)
            const {provider, result} = await this.request(
                queue,
                () => 1,
                async (p, ps) => {
                    const res = await p.now(latitude, longitude, ps)
                    const data = toWeatherData(res.data, latitude, longitude)
                    if (data.temperature === null) throw new Error("Invalid data, missing temperature")
                    return {res, data}
                }
            )

            const {res, data} = result
            const utcOffset = res.utcOffset ?? estimateUtcOffset(longitude)
            const suntimes = getSuntimes(latitude, longitude, localNoon(toLocalDate(Date.now() / 1000, utcOffset), utcOffset))

            // Get air quality from a separate provider, if needed.
            if (data.aqi === null && this.settings.aqi?.enabled) {
                const aq = await this.getAirQuality(latitude, longitude, 0)
                data.aqi = aq?.current ?? null
            }

            const weather: WeatherNow = {
                provider: provider,
                latitude: latitude,
                longitude: longitude,
                timezone: res.timezone || null,
                utcOffset: utcOffset,
                fetchedAt: new Date().toISOString(),
                ...data,
                sunrise: suntimes.sunrise,
                sunset: suntimes.sunset,
                moonPhase: getMoonPhase(new Date())
            }

            logger.info("MultiWeather.now", `${latitude}, ${longitude}`, provider, `${weather.temperature}°C, ${weather.summary}`)
            return weather
        })
    }

    /**
     * Get the daily (and hourly) weather forecast for the specified coordinates.
     * @param lat The latitude.
     * @param lon The longitude.
     * @param days How many days, including today.
     * @param options Optional request options (provider, IP).
     */
    forecast = async (lat: number, lon: number, days: number, options?: RequestOptions): Promise<WeatherForecast> => {
        this.init()

        const [latitude, longitude] = parseCoordinates(lat, lon)
        const maxDays = this.settings.maxForecastDays || 16
        const numDays = Number(days)
        if (!Number.isInteger(numDays) || numDays < 1 || numDays > maxDays) {
            throw new MultiWeatherError(`Invalid days, must be between 1 and ${maxDays}`, 400)
        }

        const forced = options?.provider?.toLowerCase() || null
        const cacheKey = `forecast:${latitude}:${longitude}:${numDays}:${forced || "auto"}`

        return this.cached(cacheKey, this.settings.cache?.forecast, async () => {
            const queue = this.getQueue(latitude, longitude, numDays, forced, options?.ip)
            const cost = (p: WeatherProvider) => (p.forecastCost ? p.forecastCost(numDays) : 1)
            const {provider, result} = await this.request(queue, cost, async (p, ps) => {
                const res = await p.forecast(latitude, longitude, numDays, ps)
                const forecast = this.toForecastDays(res, latitude, longitude, numDays)
                if (!forecast.days.length) throw new Error("Invalid data, no valid forecast days")
                return {res, ...forecast}
            })

            // Fill missing air quality data from a separate provider, if needed.
            const missingAqi = result.days.some((d) => d.aqi === null || d.hours.some((h) => h.aqi === null))
            if (missingAqi && this.settings.aqi?.enabled) {
                const aq = await this.getAirQuality(latitude, longitude, numDays)
                if (aq) this.mergeAirQuality(result.days, aq)
            }

            const forecast: WeatherForecast = {
                provider: provider,
                latitude: latitude,
                longitude: longitude,
                timezone: result.res.timezone || null,
                utcOffset: result.utcOffset,
                fetchedAt: new Date().toISOString(),
                days: result.days
            }

            logger.info("MultiWeather.forecast", `${latitude}, ${longitude}`, `${numDays} days`, provider, `Got ${forecast.days.length} days`)
            return forecast
        })
    }

    // PROVIDER SELECTION AND REQUESTS
    // --------------------------------------------------------------------------

    /**
     * Get the provider settings.
     * @param name Name of the provider.
     */
    getProviderSettings = (name: string): ProviderSettings => this.settings.providers?.[name]

    /**
     * Check if a provider can be used, and if not, return the reason.
     * @param name Name of the provider.
     * @param days Forecast days, or 0 for current weather.
     * @param cost Request cost, used for rate limiting.
     * @param lat Optional latitude, to check if it's inside the provider's area.
     * @param lon Optional longitude, to check if it's inside the provider's area.
     */
    getUnavailableReason = (name: string, days: number, cost: number = 1, lat?: number, lon?: number): string => {
        if (!Object.hasOwn(this.providers, name)) return "invalid provider"
        const ps = this.getProviderSettings(name)

        if (!ps || ps.enabled === false) return "disabled"
        if (this.providers[name].requiresSecret && !ps.secret) return "missing secret"
        if (ps.area && lat !== undefined && lon !== undefined) {
            try {
                if (!isInArea(ps.area, lat, lon)) return "location outside the provider's area"
            } catch (ex) {
                logger.error("MultiWeather.getUnavailableReason", name, "Invalid area on settings", ex)
                return "invalid area on settings"
            }
        }
        if (days > 0 && days > (ps.maxForecastDays || 0)) return `max ${ps.maxForecastDays || 0} forecast days`
        if (this.stats[name]?.disabledTill > new Date()) return "temporarily disabled"
        if (this.isRateLimited(name, cost)) return "rate limited"

        return null
    }

    /**
     * Get the ordered list of providers to be used on a request.
     * Order: enforced provider only, or preferred (rules), defaults (settings), then all others.
     * @param lat The latitude.
     * @param lon The longitude.
     * @param days Forecast days, or 0 for current weather.
     * @param forced Optional provider to be enforced.
     * @param ip Optional IP of the requester.
     */
    private getQueue = (lat: number, lon: number, days: number, forced: string, ip: string): string[] => {
        const cost = (name: string) => (days > 0 && Object.hasOwn(this.providers, name) && this.providers[name].forecastCost ? this.providers[name].forecastCost(days) : 1)

        if (forced) {
            if (!Object.hasOwn(this.providers, forced)) {
                throw new MultiWeatherError(`Invalid provider: ${forced}`, 400)
            }
            const reason = this.getUnavailableReason(forced, days, cost(forced), lat, lon)
            if (reason) {
                throw new MultiWeatherError(`Provider ${forced} is not available: ${reason}`, reason == "rate limited" ? 429 : reason.includes("forecast days") || reason.includes("area") ? 400 : 503)
            }
            return [forced]
        }

        const preferred = getPreferredProviders(this.settings.preferredProviders, lat, lon, ip)
        const defaults: string[] = this.settings.defaultProviders || []
        const all = [...new Set([...preferred, ...defaults, ...Object.keys(this.providers)])]
        const queue = all.filter((name) => Object.hasOwn(this.providers, name) && !this.getUnavailableReason(name, days, cost(name), lat, lon))

        if (!queue.length) {
            throw new MultiWeatherError("No weather providers available at the moment", 503)
        }

        return queue.slice(0, this.settings.maxAttempts || 3)
    }

    /**
     * Try the providers in the queue till one of them returns valid data.
     * @param queue Ordered list of provider names.
     * @param cost Function to get the request cost for a provider.
     * @param call The actual request, should throw if the data is invalid.
     */
    private request = async <T>(queue: string[], cost: (p: WeatherProvider) => number, call: (p: WeatherProvider, ps: ProviderSettings) => Promise<T>): Promise<{provider: string; result: T}> => {
        let lastError: Error

        for (const name of queue) {
            const provider = this.providers[name]
            const requestCost = cost(provider)

            // Concurrent requests might have used the quota in the meantime.
            if (this.isRateLimited(name, requestCost)) {
                logger.warn("MultiWeather.request", name, "Rate limited, skipping")
                lastError = new MultiWeatherError(`Provider ${name} is rate limited`, 429)
                continue
            }

            try {
                this.consume(name, requestCost)
                const result = await call(provider, this.getProviderSettings(name))
                this.onSuccess(name)
                return {provider: name, result}
            } catch (ex) {
                this.onError(name, ex)
                lastError = ex
            }
        }

        if (queue.length == 1 && lastError instanceof MultiWeatherError) throw lastError
        throw new MultiWeatherError(`Failed to get weather data from: ${queue.join(", ")}`, 502)
    }

    /**
     * Get the air quality using the providers defined on the aqi settings. Returns null on failure.
     * @param lat The latitude.
     * @param lon The longitude.
     * @param days Forecast days, or 0 for current air quality only.
     */
    private getAirQuality = async (lat: number, lon: number, days: number): Promise<ProviderAirQualityResult> => {
        const names: string[] = this.settings.aqi?.providers || []

        for (const name of names) {
            const provider = this.providers[name]
            if (!provider?.airQuality || this.getUnavailableReason(name, 0, 1, lat, lon)) continue

            try {
                this.consume(name, 1)
                const result = await provider.airQuality(lat, lon, days, this.getProviderSettings(name))
                this.onSuccess(name)
                return result
            } catch (ex) {
                this.onError(name, ex)
            }
        }

        logger.warn("MultiWeather.getAirQuality", `${lat}, ${lon}`, "No air quality data available")
        return null
    }

    /**
     * Merge air quality data into the forecast days and hours (only missing values).
     */
    private mergeAirQuality = (days: DailyForecast[], aq: ProviderAirQualityResult): void => {
        for (const day of days) {
            for (const hour of day.hours) {
                if (hour.aqi === null) {
                    const hourKey = Math.floor(Date.parse(hour.date) / 3600000) * 3600
                    hour.aqi = aq.hourly.get(hourKey) ?? null
                }
            }
            if (day.aqi === null) {
                const hourly = day.hours.map((h) => h.aqi).filter((v) => v !== null)
                day.aqi = hourly.length ? Math.max(...hourly) : null
            }
        }
    }

    /**
     * Group the provider hours into days, and standardize the forecast data.
     */
    private toForecastDays = (res: ProviderForecastResult, lat: number, lon: number, days: number): {utcOffset: number; days: DailyForecast[]} => {
        const utcOffset = res.utcOffset ?? estimateUtcOffset(lon)
        const today = toLocalDate(Date.now() / 1000, utcOffset)
        const hoursByDate = new Map<string, WeatherData[]>()

        const sortedHours = (res.hours || []).filter((h) => isFinite(h.time) && typeof h.temperature == "number").sort((a, b) => a.time - b.time)
        for (const raw of sortedHours) {
            const date = toLocalDate(raw.time, utcOffset)
            if (!hoursByDate.has(date)) hoursByDate.set(date, [])
            hoursByDate.get(date).push(toWeatherData(raw, lat, lon))
        }

        const result = (res.days || [])
            .filter((d) => d.date >= today)
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(0, days)
            .map((d) => toDailyForecast(d, hoursByDate.get(d.date) || [], lat, lon, utcOffset))
            .filter((d) => d.temperatureMin !== null && d.temperatureMax !== null)

        return {utcOffset, days: result}
    }

    // CACHE, RATE LIMITS AND ERRORS
    // --------------------------------------------------------------------------

    /**
     * Get the data from cache, or call the loader. Concurrent calls for the same key share the same loader.
     */
    private cached = async <T>(key: string, duration: number, loader: () => Promise<T>): Promise<T> => {
        if (!this.settings.cache?.enabled || !(duration > 0)) return loader()

        const hit = cache.get<T>(cacheCollection, key)
        if (hit) return hit

        let loading = this.pending.get(key)
        if (!loading) {
            loading = loader()
                .then((value) => {
                    cache.set(cacheCollection, key, value, duration)
                    return value
                })
                .finally(() => this.pending.delete(key))
            this.pending.set(key, loading)
        }

        return structuredClone(await loading)
    }

    /**
     * Check if the provider would exceed its rate limits with the specified cost.
     * @param name Name of the provider.
     * @param cost Request cost.
     */
    isRateLimited = (name: string, cost: number = 1): boolean => {
        const limits = this.getProviderSettings(name)?.rateLimit || {}
        const now = Date.now()

        for (const [key, ms] of ratePeriods) {
            const limit = limits[key]
            if (!limit) continue
            const usage = this.usage[name]?.[key]
            const count = usage?.window == Math.floor(now / ms) ? usage.count : 0
            if (count + cost > limit) return true
        }

        return false
    }

    /**
     * Increment the rate limit usage of a provider.
     */
    private consume = (name: string, cost: number): void => {
        const now = Date.now()
        if (!this.usage[name]) this.usage[name] = {}

        for (const [key, ms] of ratePeriods) {
            const window = Math.floor(now / ms)
            const usage = this.usage[name][key]
            if (usage?.window == window) usage.count += cost
            else this.usage[name][key] = {window, count: cost}
        }
    }

    /**
     * Update the provider stats after a successful request.
     */
    private onSuccess = (name: string): void => {
        const stats = this.stats[name]
        stats.requestCount++
        stats.repeatedErrors = 0
        stats.lastRequest = new Date()
    }

    /**
     * Update the provider stats after a failed request, and temporarily disable
     * the provider if it's rate limited, unauthorized or failing repeatedly.
     */
    private onError = (name: string, ex: any): void => {
        const stats = this.stats[name]
        const status = ex?.status
        const now = new Date()

        stats.errorCount++
        stats.repeatedErrors++
        stats.lastRequest = now

        if (status == 429) {
            stats.disabledTill = new Date(Math.ceil((now.valueOf() + 1) / 3600000) * 3600000)
            logger.warn("MultiWeather.onError", name, "Rate limited by the provider", `Disabled till ${stats.disabledTill.toISOString()}`)
        } else if (status == 401 || status == 402 || status == 403) {
            stats.disabledTill = new Date(Math.ceil((now.valueOf() + 1) / 86400000) * 86400000)
            logger.error("MultiWeather.onError", name, `Unauthorized or quota exceeded (HTTP ${status})`, `Disabled till ${stats.disabledTill.toISOString()}`)
        } else if (status == 400 || status == 404) {
            // Client errors (location not covered, invalid parameters) should not disable the provider.
            stats.repeatedErrors--
            logger.warn("MultiWeather.onError", name, ex)
        } else if (stats.repeatedErrors >= (this.settings.maxRepeatedErrors || 5)) {
            stats.disabledTill = new Date(now.valueOf() + (this.settings.errorCooldownMinutes || 30) * 60000)
            stats.repeatedErrors = 0
            logger.error("MultiWeather.onError", name, "Too many repeated errors", `Disabled till ${stats.disabledTill.toISOString()}`, ex)
        } else {
            logger.warn("MultiWeather.onError", name, ex)
        }
    }
}

// Exports...
export * from "./types"
export {MultiWeatherError} from "./utils"
export default MultiWeather.Instance
