// MultiWeather: Tests

import {expect} from "chai"
import {describe, it, before, after, afterEach} from "mocha"
import logger from "anyhow"
import setmeup from "setmeup"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import http from "node:http"

logger.setup("none")

import multiweather from "../src/index"
import server, {getRateLimitKey, matchWildcard, toList} from "../src/server"
import {getPreferredProviders} from "../src/rules"

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8"))
const originalFetch = globalThis.fetch
const originalNow = Date.now

/**
 * Mock fetch, responding based on the URL. Handlers can return an object (JSON) or a number (error status).
 */
const mockFetch = (handler: (url: string) => any) => {
    const calls: string[] = []
    globalThis.fetch = (async (url: string) => {
        calls.push(url)
        const result = handler(url)
        if (typeof result == "number") return new Response("error", {status: result})
        return new Response(JSON.stringify(result), {status: 200, headers: {"Content-Type": "application/json"}})
    }) as any
    return calls
}

/**
 * Reset the providers state (stats and rate limit usage).
 */
const resetProviders = () => {
    for (const name of Object.keys(multiweather.providers)) {
        multiweather.stats[name] = {requestCount: 0, errorCount: 0, repeatedErrors: 0}
        ;(multiweather as any).usage[name] = {}
    }
}

const settings = () => setmeup.settings.multiweather

describe("MultiWeather", function () {
    before(function () {
        setmeup.loadJson({
            multiweather: {
                cache: {enabled: false},
                aqi: {enabled: false},
                auth: {tester: "test-token-123"},
                providers: {
                    openweathermap: {secret: "owm-secret"},
                    tomorrow: {secret: "tomorrow-secret"},
                    weatherapi: {secret: "weatherapi-secret", maxForecastDays: 3}
                }
            }
        })
        multiweather.init()
    })

    afterEach(function () {
        globalThis.fetch = originalFetch
        Date.now = originalNow
        settings().cache.enabled = false
        settings().aqi.enabled = false
        settings().preferredProviders = []
        settings().providers.openmeteo.rateLimit.perMinute = 500
        resetProviders()
    })

    describe("Providers", function () {
        it("Open-Meteo: current weather", async function () {
            mockFetch(() => fixture("openmeteo-now.json"))
            const result = await multiweather.now(52.368, 4.904, {provider: "openmeteo"})

            expect(result.provider).to.equal("openmeteo")
            expect(result.timezone).to.equal("Europe/Amsterdam")
            expect(result.temperature).to.be.a("number")
            expect(result.condition).to.be.a("string")
            expect(result.summary).to.be.a("string")
            expect(result.precipitationType).to.be.oneOf(["none", "rain", "snow", "sleet"])
            expect(result).to.include.all.keys("dewPoint", "uvIndex", "aqi", "precipitationProbability")
            expect(result.sunrise < result.sunset).to.be.true
        })

        it("Open-Meteo: forecast with hours grouped by local date", async function () {
            const raw = fixture("openmeteo-forecast.json")
            Date.now = () => (raw.daily.time[0] + 12 * 3600) * 1000
            mockFetch(() => raw)
            const result = await multiweather.forecast(52.368, 4.904, 3, {provider: "openmeteo"})

            expect(result.days).to.have.length(3)
            for (const day of result.days) {
                expect(day.hours).to.have.length(24)
                expect(day.temperatureMin).to.be.at.most(day.temperatureMax)
                expect(day.hours[0].date).to.equal(new Date((Date.parse(day.date + "T00:00:00Z") / 1000 - result.utcOffset) * 1000).toISOString())
            }
        })

        it("Visual Crossing: forecast without epochs (anonymous)", async function () {
            const raw = fixture("visualcrossing-forecast.json")
            Date.now = () => Date.parse(raw.days[0].datetime + "T12:00:00Z")
            mockFetch(() => raw)
            const result = await multiweather.forecast(52.368, 4.904, 2, {provider: "visualcrossing"})

            expect(result.days.map((d) => d.date)).to.deep.equal([raw.days[0].datetime, raw.days[1].datetime])
            expect(result.days[0].hours).to.have.length(24)
            expect(result.days[0].windSpeed).to.be.closeTo(raw.days[0].windspeed / 3.6, 0.1)
        })

        it("OpenWeatherMap: current weather and forecast", async function () {
            Date.now = () => Date.parse("2026-12-07T12:00:00Z")
            const dt = Date.parse("2026-12-07T12:00:00Z") / 1000
            const weather = [{id: 501, icon: "10d"}]
            mockFetch((url) => {
                expect(url).to.include("appid=owm-secret")
                return {
                    timezone: "Europe/Amsterdam",
                    timezone_offset: 3600,
                    current: {dt, temp: 5.5, feels_like: 2.1, humidity: 80, pressure: 1010, wind_speed: 4, wind_deg: 370, clouds: 90, visibility: 8000, rain: {"1h": 1.2}, weather},
                    hourly: [{dt, temp: 5.5, feels_like: 2, humidity: 80, pop: 0.5, weather}],
                    daily: [{dt, temp: {min: 2, max: 7}, feels_like: {day: 3, night: -1}, humidity: 80, wind_speed: 6, pop: 0.7, rain: 4.5, weather}]
                }
            })

            const now = await multiweather.now(52.37, 4.9, {provider: "openweathermap"})
            expect(now.condition).to.equal("rain")
            expect(now.isDay).to.be.true
            expect(now.visibility).to.equal(8)
            expect(now.windDirection).to.equal(10)
            expect(now.precipitationType).to.equal("rain")

            const forecast = await multiweather.forecast(52.37, 4.9, 1, {provider: "openweathermap"})
            expect(forecast.days[0].feelsLikeMin).to.equal(-1)
            expect(forecast.days[0].precipitationProbability).to.equal(70)
            expect(forecast.days[0].hours[0].precipitationProbability).to.equal(50)
        })

        it("Tomorrow.io: forecast with estimated UTC offset", async function () {
            Date.now = () => Date.parse("2026-12-07T12:00:00Z")
            mockFetch(() => ({
                timelines: {
                    // Daily timesteps start at 6am local time (05:00 UTC in Amsterdam).
                    daily: [{time: "2026-12-07T05:00:00Z", values: {temperatureMin: 1, temperatureMax: 6, weatherCodeMax: 5101, snowAccumulationLweSum: 12}}],
                    hourly: [{time: "2026-12-06T23:00:00Z", values: {temperature: 1, weatherCode: 5000, snowIntensity: 1}}]
                }
            }))

            const result = await multiweather.forecast(52.37, 4.9, 1, {provider: "tomorrow"})
            expect(result.utcOffset).to.equal(3600)
            expect(result.days[0].condition).to.equal("heavy-snow")
            expect(result.days[0].precipitationType).to.equal("snow")
            expect(result.days[0].hours).to.have.length(1)
        })

        it("WeatherAPI.com: current weather with air quality", async function () {
            mockFetch(() => ({
                // Local hours are not zero padded.
                location: {tz_id: "Europe/Madrid", localtime_epoch: 1796623200, localtime: "2026-12-07 7:00"},
                current: {last_updated_epoch: 1796623200, temp_c: -2, is_day: 0, condition: {code: 1225}, wind_kph: 36, gust_kph: 54, humidity: 90, air_quality: {"us-epa-index": 3}}
            }))

            const result = await multiweather.now(40.42, -3.7, {provider: "weatherapi"})
            expect(result.utcOffset).to.equal(3600)
            expect(result.condition).to.equal("heavy-snow")
            expect(result.windSpeed).to.equal(10)
            expect(result.windGust).to.equal(15)
            expect(result.aqi).to.equal(3)
            expect(result.icon).to.equal("❄️")
        })

        it("Bright Sky: current weather with calculated feels like", async function () {
            const raw = fixture("brightsky-now.json")
            mockFetch(() => raw)
            const result = await multiweather.now(52.567, 13.442, {provider: "brightsky"})

            expect(result.timezone).to.equal("Europe/Berlin")
            expect(result.windSpeed).to.be.closeTo(raw.weather.wind_speed_10 / 3.6, 0.1)
            expect(result.feelsLike).to.be.a("number")
            expect(result.feelsLike).to.not.equal(result.temperature)
        })

        it("Bright Sky: forecast with days built from hours", async function () {
            Date.now = () => Date.parse("2026-12-07T12:00:00Z")
            const calls = mockFetch(() => fixture("brightsky-forecast.json"))
            const result = await multiweather.forecast(52.567, 13.442, 2, {provider: "brightsky"})

            expect(calls[0]).to.include("date=2026-12-06T23:00:00.000Z")
            expect(result.days.map((d) => d.date)).to.deep.equal(["2026-12-07", "2026-12-08"])
            for (const day of result.days) {
                expect(day.hours).to.have.length(24)
                expect(day.temperatureMin).to.equal(Math.min(...day.hours.map((h) => h.temperature)))
            }
        })

        it("SMHI: current weather from the closest time series entry", async function () {
            Date.now = () => Date.parse("2026-06-01T11:15:00Z")
            const data = (temperature: number, symbol: number) => ({
                air_temperature: temperature,
                wind_from_direction: 45,
                wind_speed: 3.6,
                wind_speed_of_gust: 7.2,
                relative_humidity: 80,
                air_pressure_at_mean_sea_level: 1012,
                visibility_in_air: 20,
                cloud_area_fraction: 4,
                precipitation_amount_mean: 0.3,
                probability_of_precipitation: 40,
                predominant_precipitation_type_at_surface: 1,
                symbol_code: symbol
            })
            const calls = mockFetch(() => ({
                timeSeries: [
                    {time: "2026-06-01T10:00:00Z", intervalParametersStartTime: "2026-06-01T09:00:00Z", data: data(8, 3)},
                    {time: "2026-06-01T11:00:00Z", intervalParametersStartTime: "2026-06-01T10:00:00Z", data: data(9, 9)}
                ]
            }))

            const result = await multiweather.now(59.3293, 18.0686, {provider: "smhi"})
            expect(calls[0]).to.include("lon/18.069000/lat/59.329000/data.json")
            expect(result.temperature).to.equal(9)
            expect(result.condition).to.equal("rain")
            expect(result.precipitation).to.equal(0.3)
            expect(result.windSpeed).to.equal(3.6)
            expect(result.timezone).to.equal("Europe/Stockholm")
        })

        it("SMHI: expands multi-hour precipitation intervals", async function () {
            Date.now = () => Date.parse("2026-06-01T10:00:00Z")
            const base = {
                air_temperature: 8,
                wind_from_direction: 90,
                wind_speed: 5,
                relative_humidity: 75,
                air_pressure_at_mean_sea_level: 1010,
                visibility_in_air: 25,
                cloud_area_fraction: 8,
                probability_of_precipitation: 50,
                predominant_precipitation_type_at_surface: 1,
                symbol_code: 18
            }
            mockFetch(() => ({
                timeSeries: [
                    {time: "2026-06-01T10:00:00Z", intervalParametersStartTime: "2026-06-01T09:00:00Z", data: {...base, precipitation_amount_mean: 0.3}},
                    {time: "2026-06-01T13:00:00Z", intervalParametersStartTime: "2026-06-01T10:00:00Z", data: {...base, precipitation_amount_mean: 0.6}}
                ]
            }))

            const result = await multiweather.forecast(59.3293, 18.0686, 1, {provider: "smhi"})
            expect(result.days).to.have.length(1)
            expect(result.days[0].hours).to.have.length(4)
            expect(result.days[0].hours.map((hour) => hour.date)).to.deep.equal(["2026-06-01T10:00:00.000Z", "2026-06-01T11:00:00.000Z", "2026-06-01T12:00:00.000Z", "2026-06-01T13:00:00.000Z"])
            expect(result.days[0].precipitation).to.equal(0.9)
            expect(result.days[0].condition).to.equal("drizzle")
        })

        it("SMHI: maps snow1g precipitation types, clamps okta cloud cover, and preserves 6h daily totals", async function () {
            Date.now = () => Date.parse("2026-01-10T10:00:00Z")
            const makeEntry = (time: string, start: string, overrides: any) => ({
                time,
                intervalParametersStartTime: start,
                data: {
                    air_temperature: -2,
                    wind_from_direction: 90,
                    wind_speed: 4,
                    relative_humidity: 80,
                    air_pressure_at_mean_sea_level: 1012,
                    visibility_in_air: 15,
                    cloud_area_fraction: 8,
                    probability_of_precipitation: 60,
                    precipitation_amount_mean: 0,
                    predominant_precipitation_type_at_surface: 0,
                    symbol_code: 5,
                    ...overrides
                }
            })

            mockFetch(() => ({
                timeSeries: [
                    // Dry hour with non-zero snow1g precipitation type should not report "snow", and okta 9 clamps to 100%.
                    makeEntry("2026-01-10T01:00:00Z", "2026-01-10T00:00:00Z", {cloud_area_fraction: 9, precipitation_amount_mean: 0, predominant_precipitation_type_at_surface: 5}),
                    // WMO GRIB Table 4.201: 2 = thunderstorm -> rain, 7 = rain+snow -> sleet, 9 = graupel -> snow (using neutral symbol_code 5 so mapping is tested directly).
                    makeEntry("2026-01-10T02:00:00Z", "2026-01-10T01:00:00Z", {air_temperature: -2, precipitation_amount_mean: 1, predominant_precipitation_type_at_surface: 2, symbol_code: 5}),
                    makeEntry("2026-01-10T03:00:00Z", "2026-01-10T02:00:00Z", {air_temperature: 5, precipitation_amount_mean: 1, predominant_precipitation_type_at_surface: 7, symbol_code: 5}),
                    makeEntry("2026-01-10T04:00:00Z", "2026-01-10T03:00:00Z", {air_temperature: 5, precipitation_amount_mean: 1, predominant_precipitation_type_at_surface: 9, symbol_code: 5}),
                    // Unknown/0 code with precipitation falls back to temperature/condition instead of returning "none".
                    makeEntry("2026-01-10T05:00:00Z", "2026-01-10T04:00:00Z", {precipitation_amount_mean: 0.5, predominant_precipitation_type_at_surface: 0, symbol_code: 5}),
                    // Four 6h intervals with 0.2 mm each (0.8 mm total) should not round to 0 mm.
                    makeEntry("2026-01-11T04:00:00Z", "2026-01-10T22:00:00Z", {precipitation_amount_mean: 0.2, predominant_precipitation_type_at_surface: 5}),
                    makeEntry("2026-01-11T10:00:00Z", "2026-01-11T04:00:00Z", {precipitation_amount_mean: 0.2, predominant_precipitation_type_at_surface: 5}),
                    makeEntry("2026-01-11T16:00:00Z", "2026-01-11T10:00:00Z", {precipitation_amount_mean: 0.2, predominant_precipitation_type_at_surface: 5}),
                    makeEntry("2026-01-11T22:00:00Z", "2026-01-11T16:00:00Z", {precipitation_amount_mean: 0.2, predominant_precipitation_type_at_surface: 5}),
                    // Single 6h interval with 0.3 mm (0.05 mm/h) should not double to 0.6 mm.
                    makeEntry("2026-01-12T04:00:00Z", "2026-01-11T22:00:00Z", {precipitation_amount_mean: 0.3, predominant_precipitation_type_at_surface: 5})
                ]
            }))

            const result = await multiweather.forecast(59.3293, 18.0686, 3, {provider: "smhi"})
            const day0 = result.days[0].hours
            expect(day0[0].cloudCover).to.equal(100)
            expect(day0[0].precipitationType).to.equal("none")
            expect(day0[1].precipitationType).to.equal("rain")
            expect(day0[2].precipitationType).to.equal("sleet")
            expect(day0[3].precipitationType).to.equal("snow")
            expect(day0[4].precipitationType).to.equal("snow")

            expect(result.days[1].precipitation).to.equal(0.8)
            expect(result.days[1].condition).to.equal("snow")
            expect(result.days[2].precipitation).to.equal(0.3)
        })

        it("Rejects forecasts over the provider's max days", async function () {
            try {
                await multiweather.forecast(52.37, 4.9, 5, {provider: "weatherapi"})
                throw new Error("Should have failed")
            } catch (ex) {
                expect(ex.statusCode).to.equal(400)
            }
        })
    })

    describe("Provider selection", function () {
        it("Falls back to the next provider on errors", async function () {
            const calls = mockFetch((url) => (url.includes("open-meteo") ? 500 : fixture("visualcrossing-forecast.json")))
            settings().preferredProviders = [{provider: ["openmeteo", "visualcrossing"], location: {from: [50, 0], to: [55, 10]}}]

            const result = await multiweather.now(52.37, 4.9)
            expect(result.provider).to.equal("visualcrossing")
            expect(calls).to.have.length(2)
            expect(multiweather.stats.openmeteo.errorCount).to.equal(1)
        })

        it("Skips rate limited providers", async function () {
            settings().providers.openmeteo.rateLimit.perMinute = 1
            settings().preferredProviders = [{provider: ["openmeteo", "visualcrossing"], location: {from: [50, 0], to: [55, 10]}}]
            mockFetch((url) => (url.includes("open-meteo") ? fixture("openmeteo-now.json") : fixture("visualcrossing-forecast.json")))

            expect((await multiweather.now(52.37, 4.9)).provider).to.equal("openmeteo")
            expect((await multiweather.now(52.37, 4.9)).provider).to.equal("visualcrossing")

            try {
                await multiweather.now(52.37, 4.9, {provider: "openmeteo"})
                throw new Error("Should have failed")
            } catch (ex) {
                expect(ex.statusCode).to.equal(429)
            }
        })

        it("Rejects inherited object properties as provider names", async function () {
            for (const provider of ["__proto__", "constructor", "toString"]) {
                try {
                    await multiweather.now(52.37, 4.9, {provider})
                    throw new Error("Should have failed")
                } catch (ex) {
                    expect(ex.statusCode).to.equal(400)
                }
            }
            expect(Object.keys(Object.prototype)).to.be.empty
        })

        it("Skips providers for locations outside their area", async function () {
            try {
                await multiweather.now(38.72, -9.14, {provider: "brightsky"})
                throw new Error("Should have failed")
            } catch (ex) {
                expect(ex.statusCode).to.equal(400)
            }
        })

        it("Does not disable providers returning 404", async function () {
            mockFetch(() => 404)
            for (let i = 0; i < 6; i++) {
                try {
                    await multiweather.now(52.567, 13.442, {provider: "brightsky"})
                } catch {}
            }
            expect(multiweather.getUnavailableReason("brightsky", 0)).to.be.null
        })

        it("Disables a provider when it returns 429", async function () {
            mockFetch(() => 429)
            try {
                await multiweather.now(52.37, 4.9, {provider: "openmeteo"})
            } catch {}
            expect(multiweather.getUnavailableReason("openmeteo", 0)).to.equal("temporarily disabled")
        })

        it("Caches results and shares concurrent requests", async function () {
            settings().cache.enabled = true
            const calls = mockFetch(() => fixture("openmeteo-now.json"))

            const [a, b] = await Promise.all([multiweather.now(10.1, 10.1, {provider: "openmeteo"}), multiweather.now(10.1, 10.1, {provider: "openmeteo"})])
            const c = await multiweather.now(10.1001, 10.1001, {provider: "openmeteo"})
            expect(calls).to.have.length(1)
            expect(a).to.deep.equal(b)
            expect(c).to.deep.equal(a)
        })
    })

    describe("Preferred provider rules", function () {
        it("Matches location, IP and time rules", function () {
            const rules: any[] = [
                {provider: "openmeteo", location: {from: "10.573,8.001", to: "11.072,8.999"}},
                {provider: "visualcrossing", ip: ["104.100.0.0/16", "2001:db8::/32"]},
                {provider: "tomorrow", time: {from: "22:00", to: "02:00", timezone: "UTC"}},
                {provider: "weatherapi", location: {from: [-10, 170], to: [10, -170]}}
            ]
            const night = new Date("2026-12-07T23:30:00Z")
            const day = new Date("2026-12-07T12:00:00Z")

            expect(getPreferredProviders(rules, 10.8, 8.5, null, day)).to.deep.equal(["openmeteo"])
            expect(getPreferredProviders(rules, 11.5, 8.5, null, day)).to.deep.equal([])
            expect(getPreferredProviders(rules, 0, 0, "::ffff:104.100.20.1", day)).to.deep.equal(["visualcrossing"])
            expect(getPreferredProviders(rules, 0, 0, "2001:db8::1", day)).to.deep.equal(["visualcrossing"])
            expect(getPreferredProviders(rules, 0, 0, "104.101.0.1", day)).to.deep.equal([])
            expect(getPreferredProviders(rules, 0, 0, null, night)).to.deep.equal(["tomorrow"])
            expect(getPreferredProviders(rules, 0, 179, null, day)).to.deep.equal(["weatherapi"])
        })
    })

    describe("Server", function () {
        let baseUrl: string
        let tmpFile: string

        before(async function () {
            tmpFile = path.join(os.tmpdir(), `multiweather-test-${process.pid}.json`)
            fs.writeFileSync(tmpFile, JSON.stringify({multiweather: {auth: {filed: "file-token-789"}}}))
            setmeup.load(tmpFile)

            settings().server.watchSettings = true
            settings().server.allowedHosts = ["localhost"]
            settings().server.referers = {allow: [], deny: ["*.evil.com"], allowEmpty: true}
            const srv = await server.start(0)
            baseUrl = `http://localhost:${(srv.address() as any).port}`
        })

        after(async function () {
            await server.stop()
            if (tmpFile) fs.rmSync(tmpFile, {force: true})
        })

        const get = async (url: string, headers?: any) => {
            globalThis.fetch = originalFetch
            const res = await fetch(`${baseUrl}${url}`, {headers})
            return {status: res.status, body: await res.json()}
        }

        it("Serves the homepage at /", async function () {
            globalThis.fetch = originalFetch

            expect(settings().server.analytics).to.equal(false)

            const homepage = await fetch(`${baseUrl}/`)
            expect(homepage.status).to.equal(200)
            expect(homepage.headers.get("content-type")).to.match(/^text\/html/)
            const csp = homepage.headers.get("content-security-policy")
            expect(csp).to.contain("script-src 'unsafe-inline';")
            expect(csp).to.contain("connect-src https://api.open-meteo.com;")
            expect(csp).to.not.contain("https://todeolho.ramadas.net")
            const html = await homepage.text()
            expect(html).to.contain("<html")
            expect(html).to.not.contain("https://todeolho.ramadas.net")

            settings().server.analytics = true
            try {
                const withAnalytics = await fetch(`${baseUrl}/`)
                expect(withAnalytics.status).to.equal(200)
                const analyticsCsp = withAnalytics.headers.get("content-security-policy")
                expect(analyticsCsp).to.contain("script-src 'unsafe-inline' https://todeolho.ramadas.net;")
                expect(analyticsCsp).to.contain("connect-src https://api.open-meteo.com https://todeolho.ramadas.net;")
                const analyticsHtml = await withAnalytics.text()
                const snippet = '<script defer src="https://todeolho.ramadas.net/script.js" data-website-id="e424cece-f0e5-4bcc-95f7-39e8a1693fff" data-before-send="umamiBeforeSend"></script>'
                expect(analyticsHtml).to.contain(snippet)
                expect(analyticsHtml).to.contain("window.umamiBeforeSend")
                expect(analyticsHtml).to.contain('hostname = window.location.hostname.replace(/^www\\./, "")')
                expect(analyticsHtml).to.contain('hostname == "ramadas.net" ? "home" : hostname.split(".")[0]')
                expect(analyticsHtml).to.contain("/^[a-z][a-z\\d+.-]*:/i.test(payload.url)")
                expect(analyticsHtml.indexOf(snippet)).to.be.below(analyticsHtml.indexOf("</head>"))
            } finally {
                settings().server.analytics = false
            }

            settings().server.allowedHosts = ["localhost", "weather.ramadas.net"]
            const defaultDeployment = await new Promise<{status: number; csp: string; html: string}>((resolve, reject) => {
                http.get(`${baseUrl}/`, {headers: {Host: "weather.ramadas.net"}}, (res) => {
                    let html = ""
                    res.on("data", (chunk) => (html += chunk))
                    res.on("end", () => resolve({status: res.statusCode, csp: `${res.headers["content-security-policy"] || ""}`, html}))
                }).on("error", reject)
            })
            settings().server.allowedHosts = ["localhost"]
            expect(defaultDeployment.status).to.equal(200)
            expect(defaultDeployment.csp).to.contain("https://todeolho.ramadas.net")
            expect(defaultDeployment.html).to.contain('data-website-id="e424cece-f0e5-4bcc-95f7-39e8a1693fff"')

            settings().server.showHomepage = false
            const disabled = await fetch(`${baseUrl}/`)
            expect(disabled.status).to.equal(404)
            settings().server.showHomepage = true
        })

        it("Requires a valid key", async function () {
            expect((await get("/now?lat=1&lon=1")).status).to.equal(401)
            expect((await get("/now?lat=1&lon=1&key=wrong")).status).to.equal(401)
        })

        it("Accepts the key via the Authorization header", async function () {
            // Invalid coordinates (400) means the client was authenticated.
            expect((await get("/now?lat=100&lon=1", {Authorization: "Bearer test-token-123"})).status).to.equal(400)
            expect((await get("/now?lat=100&lon=1", {Authorization: "test-token-123"})).status).to.equal(400)
            expect((await get("/now?lat=100&lon=1", {Authorization: "Bearer wrong"})).status).to.equal(401)
        })

        it("Only allows the configured hosts", async function () {
            settings().server.allowedHosts = ["weather.example.com"]
            const res = await get("/now?lat=1&lon=1&key=test-token-123")
            settings().server.allowedHosts = ["localhost"]
            expect(res.status).to.equal(403)
        })

        it("Matches user agents with wildcards", function () {
            expect(matchWildcard("MyAndroidApp 1.0.0/Gecko 123", ["MyAndroidApp 1.0.0/Gecko*"])).to.be.true
            expect(matchWildcard("myandroidapp 1.0.0/gecko", ["MyAndroidApp 1.0.0/Gecko*"])).to.be.true
            expect(matchWildcard("MyAndroidApp 1.0.1/Gecko", ["MyAndroidApp 1.0.0/Gecko*"])).to.be.false
            expect(matchWildcard("Evil MyAndroidApp 1.0.0/Gecko", ["MyAndroidApp 1.0.0/Gecko*"])).to.be.false
            expect(matchWildcard("MyAndroidApp 1x0x0/Gecko", ["MyAndroidApp 1.0.0/Gecko*"])).to.be.false
            expect(matchWildcard("App (Linux) 2.0", ["App (*) *"])).to.be.true
        })

        it("Matches user agents with multiple wildcards", function () {
            expect(matchWildcard("Mozilla/5.0 (X11; Linux) Gecko/2010 Firefox/99", ["Mozilla*Linux*Gecko*Firefox*"])).to.be.true
            expect(matchWildcard("abc", ["a*b*c"])).to.be.true
            expect(matchWildcard("ab", ["a*b*b"])).to.be.false
            expect(matchWildcard("abc", ["a**c"])).to.be.true
            expect(matchWildcard("abc", ["*"])).to.be.true
            expect(matchWildcard("", ["*"])).to.be.true
            expect(matchWildcard("aXb", ["a*b*c"])).to.be.false
            expect(matchWildcard("Gecko Linux", ["*Linux*Gecko*"])).to.be.false
            expect(matchWildcard("a1b", ["a*1*b"])).to.be.true
            expect(matchWildcard("a1", ["a*1*1"])).to.be.false
        })

        it("Does not backtrack catastrophically on multiple wildcards", function () {
            const pattern = "*a*a*a*a*a*a*a*a*a*a*a*a*b"
            const start = Date.now()
            expect(matchWildcard("a".repeat(5000) + "c", [pattern])).to.be.false
            expect(matchWildcard("a".repeat(5000), [pattern])).to.be.false
            expect(Date.now() - start).to.be.below(500)
        })

        it("Restricts user agents", async function () {
            settings().server.userAgents = {allow: ["MyAndroidApp *"], deny: ["MyAndroidApp 0.*"], allowEmpty: true}
            const allowed = await get("/now?lat=100&lon=1&key=test-token-123", {"User-Agent": "MyAndroidApp 1.0.0"})
            const denied = await get("/now?lat=100&lon=1&key=test-token-123", {"User-Agent": "MyAndroidApp 0.9.0"})
            const other = await get("/now?lat=100&lon=1&key=test-token-123", {"User-Agent": "curl/8.0"})
            settings().server.userAgents = {allow: [], deny: [], allowEmpty: true}

            expect(allowed.status).to.equal(400)
            expect(denied.status).to.equal(403)
            expect(other.status).to.equal(403)
        })

        it("Accepts lists set via environment variables", async function () {
            expect(toList("a.example.com, b.example.com")).to.deep.equal(["a.example.com", "b.example.com"])
            expect(toList("Mozilla/5.0 (KHTML, like Gecko)", false)).to.deep.equal(["Mozilla/5.0 (KHTML, like Gecko)"])
            expect(toList('["App (KHTML, like Gecko) *"]', false)).to.deep.equal(["App (KHTML, like Gecko) *"])

            settings().server.allowedHosts = "weather.example.com,localhost"
            const res = await get("/now?lat=100&lon=1&key=test-token-123")
            settings().server.allowedHosts = ["localhost"]
            expect(res.status).to.equal(400)
        })

        it("Blocks denied referers", async function () {
            expect((await get("/now?lat=1&lon=1&key=test-token-123", {Referer: "https://www.evil.com/page"})).status).to.equal(403)
        })

        it("Returns the weather for valid requests", async function () {
            const original = globalThis.fetch
            const res = await (async () => {
                // Mock provider requests, but not the request to the local server.
                globalThis.fetch = (async (url: string, init: any) => (url.startsWith(baseUrl) ? original(url, init) : new Response(JSON.stringify(fixture("openmeteo-now.json"))))) as any
                const r = await fetch(`${baseUrl}/now?lat=1&lon=1&key=test-token-123&provider=openmeteo`)
                return {status: r.status, body: await r.json()}
            })()

            expect(res.status).to.equal(200)
            expect(res.body.provider).to.equal("openmeteo")
        })

        it("Revokes removed clients when the settings are reloaded", async function () {
            expect((await get("/now?lat=100&lon=1&key=file-token-789")).status).to.equal(400)

            fs.writeFileSync(tmpFile, JSON.stringify({multiweather: {auth: {other: "other-token-456"}}}))
            setmeup.load(tmpFile)
            expect((await get("/now?lat=100&lon=1&key=file-token-789")).status).to.equal(401)
            expect((await get("/now?lat=100&lon=1&key=other-token-456")).status).to.equal(400)
            expect((await get("/now?lat=100&lon=1&key=test-token-123")).status).to.equal(400)

            // Removing the whole auth tree also revokes the file clients.
            fs.writeFileSync(tmpFile, JSON.stringify({multiweather: {}}))
            setmeup.load(tmpFile)
            expect((await get("/now?lat=100&lon=1&key=other-token-456")).status).to.equal(401)
            expect((await get("/now?lat=100&lon=1&key=test-token-123")).status).to.equal(400)
        })

        it("Rejects invalid provider names", async function () {
            expect((await get("/now?lat=1&lon=1&key=test-token-123&provider=__proto__")).status).to.equal(400)
        })

        it("Blocks browsers when enabled", async function () {
            settings().server.blockBrowsers = true

            // Undici refuses to send Sec-Fetch-* headers, so use node:http for that request.
            const raw = await new Promise<http.IncomingMessage>((resolve, reject) => {
                const req = http.get(`${baseUrl}/now?lat=100&lon=1&key=test-token-123`, {headers: {"Sec-Fetch-Site": "cross-site"}}, resolve)
                req.on("error", reject)
            })
            raw.resume()
            const secFetch = raw.statusCode
            const origin = await get("/now?lat=100&lon=1&key=test-token-123", {Origin: "https://x.com"})
            const plain = await get("/now?lat=100&lon=1&key=test-token-123")
            settings().server.blockBrowsers = false

            expect(secFetch).to.equal(403)
            expect(origin.status).to.equal(403)
            expect(plain.status).to.equal(400)
        })

        it("Ignores the query key when allowQueryKey is false", async function () {
            settings().server.allowQueryKey = false
            const query = await get("/now?lat=100&lon=1&key=test-token-123")
            const header = await get("/now?lat=100&lon=1", {Authorization: "test-token-123"})
            settings().server.allowQueryKey = true

            expect(query.status).to.equal(401)
            expect(header.status).to.equal(400)
        })

        // Sign the path with the passed token and timestamp (defaults to now).
        const sign = (url: string, token: string, timestamp?: number) => {
            timestamp = timestamp ?? Math.floor(Date.now() / 1000)
            const signature = crypto.createHmac("sha256", token).update(`${timestamp}\nGET\n${url}`).digest("hex")
            return {"X-Client-Id": "tester", "X-Timestamp": `${timestamp}`, "X-Signature": signature}
        }

        it("Authenticates signed requests", async function () {
            const url = "/now?lat=100&lon=1"
            const valid = await get(url, sign(url, "test-token-123"))
            const wrong = await get(url, sign(url, "wrong-token"))
            const expired = await get(url, sign(url, "test-token-123", Math.floor(Date.now() / 1000) - 120))
            const unknown = await get(url, {...sign(url, "test-token-123"), "X-Client-Id": "__proto__"})

            expect(valid.status).to.equal(400)
            expect(wrong.status).to.equal(401)
            expect(expired.status).to.equal(401)
            expect(unknown.status).to.equal(401)
        })

        it("Requires signatures when enabled", async function () {
            settings().server.signing = {required: true, maxAgeSeconds: 60}
            const url = "/now?lat=100&lon=1"
            const plain = await get(url, {Authorization: "test-token-123"})
            const signed = await get(url, sign(url, "test-token-123"))
            settings().server.signing = {required: false, maxAgeSeconds: 60}

            expect(plain.status).to.equal(401)
            expect(signed.status).to.equal(400)
        })

        it("Rate limits per client IP", async function () {
            settings().server.rateLimit = {perMinute: 0, perHour: 2}
            const statuses = []
            for (let i = 0; i < 3; i++) {
                statuses.push((await get("/now?lat=100&lon=1&key=test-token-123")).status)
            }
            settings().server.rateLimit = {perMinute: 0, perHour: 0}

            expect(statuses).to.deep.equal([400, 400, 429])
        })

        it("Takes the client IP from trusted proxy headers only", function () {
            const req = (headers: any) => ({headers, socket: {remoteAddress: "10.0.0.1"}}) as any
            const original = {...settings().server}
            const forged = {"x-forwarded-for": "6.6.6.6, 1.2.3.4"}

            settings().server.trustProxy = false
            expect(server.getClientIp(req({...forged, "cf-connecting-ip": "7.7.7.7"}))).to.equal("10.0.0.1")

            settings().server.trustProxy = true
            settings().server.proxyHops = 1
            expect(server.getClientIp(req(forged))).to.equal("1.2.3.4")
            expect(server.getClientIp(req({"x-forwarded-for": "not-an-ip"}))).to.equal("10.0.0.1")
            expect(server.getClientIp(req({}))).to.equal("10.0.0.1")

            settings().server.proxyHops = 2
            expect(server.getClientIp(req(forged))).to.equal("6.6.6.6")
            settings().server.proxyHops = 3
            expect(server.getClientIp(req(forged))).to.equal("10.0.0.1")

            settings().server.proxyHops = 1
            expect(server.getClientIp(req({...forged, "cf-connecting-ip": "7.7.7.7"}))).to.equal("7.7.7.7")
            expect(server.getClientIp(req({...forged, "cf-connecting-ip": "garbage"}))).to.equal("1.2.3.4")

            Object.assign(settings().server, original)
        })

        it("Groups IPv6 addresses by /64 for rate limiting", function () {
            expect(getRateLimitKey("1.2.3.4")).to.equal("1.2.3.4")
            expect(getRateLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).to.equal(getRateLimitKey("2001:db8:1:2::1"))
            expect(getRateLimitKey("2001:db8:1:2::1")).to.not.equal(getRateLimitKey("2001:db8:1:3::1"))
            expect(getRateLimitKey("::1")).to.equal("0:0:0:0::/64")
        })

        it("Caps the number of IPs tracked for rate limiting", function () {
            settings().server.rateLimit = {perMinute: 100, perHour: 0, maxIps: 5}
            const checkRateLimit = (server as any).checkRateLimit
            const usage: Map<string, any> = (server as any).requestUsage
            usage.clear()
            for (let i = 0; i < 20; i++) checkRateLimit(`10.1.1.${i}`)
            const size = usage.size
            const hasOldest = usage.has("10.1.1.0")
            usage.clear()
            settings().server.rateLimit = {perMinute: 0, perHour: 0}

            expect(size).to.equal(5)
            expect(hasOldest).to.equal(false)
        })
    })
})
