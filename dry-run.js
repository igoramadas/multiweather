// MultiWeather: Dry run
// Fetches the current weather and forecast for Berlin from all available providers,
// and prints the results to the console. Run with "make dry-run".

const logger = require("anyhow")
logger.setup()
logger.setOptions({appName: "MultiWeather", levels: ["warn", "error"]})

const fs = require("node:fs")
const setmeup = require("setmeup")
const multiweather = require("./lib/index.js").default

const lat = 52.52
const lon = 13.405
const days = 3

// Load the default settings files, plus the (optional) local settings and SMU_ environment variables.
setmeup.load()
if (fs.existsSync("settings.local.json")) setmeup.load("settings.local.json")
setmeup.loadFromEnv()
multiweather.init()

// Always fetch fresh data.
setmeup.settings.multiweather.cache.enabled = false

const fmt = (value, unit = "") => (value === null || value === undefined ? "-" : `${value}${unit}`)

const run = async () => {
    let failed = 0

    console.log(`\nMultiWeather dry run for Berlin (${lat}, ${lon}), ${days} days forecast\n`)

    for (const [name, provider] of Object.entries(multiweather.providers)) {
        const title = `${provider.title} (${name})`
        const reason = multiweather.getUnavailableReason(name, 0, 1, lat, lon)

        if (reason) {
            console.log(`=== ${title}: skipped, ${reason}\n`)
            continue
        }

        console.log(`=== ${title}`)

        try {
            const started = Date.now()
            const now = await multiweather.now(lat, lon, {provider: name})
            console.log(
                `Now (${Date.now() - started}ms): ${now.icon} ${now.summary}, ${fmt(now.temperature, "°C")} (feels ${fmt(now.feelsLike, "°C")}), humidity ${fmt(now.humidity, "%")}, ` +
                    `wind ${fmt(now.windSpeed, " m/s")} (gusts ${fmt(now.windGust, " m/s")}, ${fmt(now.windDirection, "°")}), precipitation ${fmt(now.precipitation, " mm")}, ` +
                    `clouds ${fmt(now.cloudCover, "%")}, AQI ${fmt(now.aqi)}, timezone ${fmt(now.timezone)} (${now.utcOffset}s)`
            )
        } catch (ex) {
            failed++
            console.log(`Now: FAILED, ${ex.message}`)
        }

        try {
            const maxDays = multiweather.getProviderSettings(name).maxForecastDays || days
            const started = Date.now()
            const forecast = await multiweather.forecast(lat, lon, Math.min(days, maxDays), {provider: name})
            console.log(`Forecast (${Date.now() - started}ms):`)
            for (const day of forecast.days) {
                console.log(
                    `  ${day.date}: ${day.icon} ${day.summary.padEnd(13)} ${fmt(day.temperatureMin, "°C")} to ${fmt(day.temperatureMax, "°C")}, ` +
                        `precipitation ${fmt(day.precipitation, " mm")} (${fmt(day.precipitationProbability, "%")}), wind ${fmt(day.windSpeed, " m/s")}, ` +
                        `AQI ${fmt(day.aqi)}, ${day.hours.length} hours`
                )
            }
        } catch (ex) {
            failed++
            console.log(`Forecast: FAILED, ${ex.message}`)
        }

        console.log("")
    }

    if (failed > 0) {
        console.log(`${failed} request(s) failed`)
        process.exit(1)
    }
}

run()
