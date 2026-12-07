#!/usr/bin/env node
// MultiWeather: Standalone server

import logger from "anyhow"
import setmeup from "setmeup"
import multiweather from "./index"
import server from "./server"

/**
 * Load the settings (files and SMU_ environment variables) and start the HTTP server.
 */
const start = async (): Promise<void> => {
    if (!logger.isReady) logger.setup()
    logger.setOptions({appName: "MultiWeather"})

    setmeup.load()
    setmeup.loadFromEnv()
    multiweather.init()

    await server.start()

    const shutdown = async (signal: string) => {
        logger.info("MultiWeather", `Received ${signal}, shutting down`)
        await server.stop()
        process.exit(0)
    }
    process.once("SIGTERM", () => shutdown("SIGTERM"))
    process.once("SIGINT", () => shutdown("SIGINT"))
}

start().catch((ex) => {
    logger.error("MultiWeather", "Failed to start", ex)
    process.exit(1)
})
