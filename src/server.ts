// MultiWeather: HTTP server

import multiweather from "./index"
import {MultiWeatherError, parseCoordinates} from "./utils"
import {normalizeIp} from "./rules"
import logger from "anyhow"
import setmeup from "setmeup"
import {loadFile} from "setmeup/lib/utils"
import crypto from "node:crypto"
import http from "node:http"
import path from "node:path"
import {AddressInfo} from "node:net"

/**
 * Get a list from settings, which can be an array, a JSON array string, or (if split is true) a comma separated
 * string, as lists set via environment variables are loaded as strings.
 * @param value The setting value.
 * @param split Split strings by comma? Default is true.
 */
export const toList = (value: any, split: boolean = true): string[] => {
    if (Array.isArray(value)) return value.map((v) => `${v}`.trim()).filter((v) => v)
    if (typeof value != "string" || !value.trim()) return []

    if (value.trim().startsWith("[")) {
        try {
            return toList(JSON.parse(value), split)
        } catch {
            throw new MultiWeatherError("Invalid list on settings", 500)
        }
    }

    return (split ? value.split(",") : [value]).map((v) => v.trim()).filter((v) => v)
}

/**
 * Check if the hostname matches any of the patterns. Wildcards are supported ("*.example.com" or "*").
 * @param hostname The hostname.
 * @param patterns List of hostnames or wildcard patterns.
 */
export const matchHostname = (hostname: string, patterns: string[]): boolean => {
    hostname = (hostname || "").toLowerCase()

    return (patterns || []).some((pattern) => {
        pattern = pattern.toLowerCase().trim()
        if (pattern == "*") return true
        if (pattern.startsWith("*.")) return hostname.endsWith(pattern.substring(1))
        return hostname == pattern
    })
}

/**
 * Check if the value matches any of the patterns, where "*" matches any sequence of characters.
 * Patterns must match the whole value, and are case insensitive.
 * @param value The value, for example a User-Agent.
 * @param patterns List of patterns, for example "MyAndroidApp 1.0.0/Gecko*".
 */
export const matchWildcard = (value: string, patterns: string[]): boolean => {
    const lowerValue = (value || "").toLowerCase()

    return (patterns || []).some((pattern) => {
        const parts = pattern.trim().toLowerCase().split("*")
        if (parts.length == 1) return lowerValue == parts[0]

        // Linear matching without regular expressions, to avoid catastrophic backtracking.
        const prefix = parts[0]
        const suffix = parts[parts.length - 1]
        if (lowerValue.length < prefix.length + suffix.length) return false
        if (!lowerValue.startsWith(prefix) || !lowerValue.endsWith(suffix)) return false

        const end = lowerValue.length - suffix.length
        let pos = prefix.length
        for (let i = 1; i < parts.length - 1; i++) {
            if (!parts[i]) continue
            const idx = lowerValue.indexOf(parts[i], pos)
            if (idx < 0 || idx + parts[i].length > end) return false
            pos = idx + parts[i].length
        }

        return true
    })
}

/**
 * Timing safe comparison of two strings.
 */
const safeEqual = (a: string, b: string): boolean => {
    const hashA = crypto.createHash("sha256").update(a).digest()
    const hashB = crypto.createHash("sha256").update(b).digest()
    return crypto.timingSafeEqual(hashA, hashB)
}

/**
 * Standalone HTTP server, exposing the /now and /forecast endpoints.
 */
export class Server {
    private constructor() {}
    private static _instance: Server
    static get Instance(): Server {
        return this._instance || (this._instance = new this())
    }

    /** The underlying HTTP server. */
    server: http.Server = null

    /** Clients that were not defined via settings files (environment variables or code). */
    private nonFileAuth: {[clientId: string]: string} = {}

    /**
     * Shortcut to the server settings.
     */
    get settings(): any {
        return setmeup.settings.multiweather.server
    }

    /**
     * Start the HTTP server.
     * @param port Optional port, defaults to the port defined on settings.
     */
    start = async (port?: number): Promise<http.Server> => {
        if (this.server) {
            logger.warn("MultiWeather.Server.start", "Server already started")
            return this.server
        }

        multiweather.init()

        if (this.settings.watchSettings) {
            const filesAuth = this.getFilesAuth()
            const currentAuth: {[clientId: string]: string} = setmeup.settings.multiweather.auth || {}
            this.nonFileAuth = Object.fromEntries(Object.entries(currentAuth).filter(([clientId, token]) => filesAuth[clientId] !== token))
            setmeup.on("load", this.onSettingsLoad)
            setmeup.watch()
        }

        const server = http.createServer((req, res) => this.handle(req, res))
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject)
            server.listen(port ?? this.settings.port, this.settings.host || undefined, () => {
                server.off("error", reject)
                resolve()
            })
        })
        this.server = server

        const clients = Object.keys(setmeup.settings.multiweather.auth || {})
        if (!clients.length) {
            logger.warn("MultiWeather.Server.start", "No clients defined on the multiweather.auth settings, all requests will be denied")
        }

        logger.info("MultiWeather.Server.start", `Listening on port ${(server.address() as AddressInfo).port}`, `${clients.length} clients`)
        return server
    }

    /**
     * Stop the HTTP server and the settings watcher.
     */
    stop = async (): Promise<void> => {
        if (!this.server) return

        setmeup.off("load", this.onSettingsLoad)
        if (this.settings.watchSettings) setmeup.unwatch()

        const server = this.server
        this.server = null
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
        logger.info("MultiWeather.Server.stop", "Server stopped")
    }

    /**
     * Get the merged auth trees from all the loaded settings files, read directly from disk.
     */
    private getFilesAuth = (): {[clientId: string]: string} => {
        const result = {}

        for (const file of setmeup.files) {
            try {
                const isSecret = path.basename(file.filename).toLowerCase() == "settings.secret.json" || null
                const json = loadFile(file.filename, file.options?.crypto || isSecret)
                const data = file.options?.rootKey ? json?.[file.options.rootKey] : json
                Object.assign(result, data?.multiweather?.auth || {})
            } catch (ex) {
                logger.warn("MultiWeather.Server.getFilesAuth", file.filename, ex)
            }
        }

        return result
    }

    /**
     * When settings are (re)loaded, rebuild the auth tree from the loaded files plus the clients
     * that were not set via files (environment variables, code), so clients removed from the
     * files are revoked immediately (SetMeUp only merges settings by default).
     */
    private onSettingsLoad = (filename: string): void => {
        const auth = {...this.nonFileAuth, ...this.getFilesAuth()}
        setmeup.settings.multiweather.auth = auth
        logger.info("MultiWeather.Server.onSettingsLoad", filename, `Reloaded auth, ${Object.keys(auth).length} clients`)
    }

    // REQUEST HANDLING
    // --------------------------------------------------------------------------

    /**
     * Handle incoming requests.
     */
    private handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
        const started = Date.now()
        const ip = this.getClientIp(req)
        let clientId = "-"
        let status = 200
        let body: any

        try {
            const url = new URL(req.url, "http://localhost")

            if (req.method != "GET" && req.method != "HEAD") {
                throw new MultiWeatherError("Method not allowed", 405)
            }

            // Health check (no auth or host restrictions, used by Docker and load balancers).
            if (url.pathname == "/health") {
                return this.send(res, req, 200, {ok: true})
            }

            this.checkHost(req)
            this.checkReferer(req)
            this.checkUserAgent(req)

            if (url.pathname != "/now" && url.pathname != "/forecast") {
                throw new MultiWeatherError("Not found", 404)
            }

            clientId = this.authenticate(this.getToken(req) || url.searchParams.get("key"))

            const params = url.searchParams
            const provider = params.get("provider") || undefined
            if (provider && !/^[a-z]{2,30}$/i.test(provider)) throw new MultiWeatherError("Invalid provider", 400)

            const options = {provider: provider, ip: ip}
            const [lat, lon] = parseCoordinates(params.get("lat"), params.get("lon"))

            if (url.pathname == "/now") {
                body = await multiweather.now(lat, lon, options)
            } else {
                body = await multiweather.forecast(lat, lon, params.get("days") as any, options)
            }
        } catch (ex) {
            status = ex instanceof MultiWeatherError ? ex.statusCode : 500
            body = {error: status == 500 ? "Internal server error" : ex.message}
            if (status == 500) logger.error("MultiWeather.Server", req.method, req.url?.split("?")[0], clientId, ip, ex)
        }

        this.send(res, req, status, body)

        const logLine = [req.method, req.url?.split("?")[0], status, clientId, ip, `${Date.now() - started}ms`]
        if (status >= 400 && status != 500) logger.warn("MultiWeather.Server", ...logLine, body.error)
        else if (status < 400) logger.info("MultiWeather.Server", ...logLine)
    }

    /**
     * Send a JSON response.
     */
    private send = (res: http.ServerResponse, req: http.IncomingMessage, status: number, body: any): void => {
        if (res.headersSent) return
        const json = JSON.stringify(body)
        res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(json),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        })
        res.end(req.method == "HEAD" ? undefined : json)
    }

    /**
     * Get the client IP, from the proxy headers if trustProxy is enabled.
     */
    getClientIp = (req: http.IncomingMessage): string => {
        if (this.settings.trustProxy) {
            const cfIp = req.headers["cf-connecting-ip"]
            const forwarded = req.headers["x-forwarded-for"]
            const ip = (Array.isArray(cfIp) ? cfIp[0] : cfIp) || (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]
            if (ip?.trim()) return normalizeIp(ip.trim())
        }
        return normalizeIp(req.socket.remoteAddress)
    }

    /**
     * Make sure the request was made to an allowed hostname.
     */
    private checkHost = (req: http.IncomingMessage): void => {
        const allowedHosts = toList(this.settings.allowedHosts)
        if (!allowedHosts.length) return

        const forwardedHost = this.settings.trustProxy ? req.headers["x-forwarded-host"] : null
        const host = ((Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(",")[0] || req.headers.host || "").trim()
        const hostname = host.startsWith("[") ? host.substring(0, host.indexOf("]") + 1) : host.split(":")[0]

        if (!matchHostname(hostname, allowedHosts)) {
            throw new MultiWeatherError("Host not allowed", 403)
        }
    }

    /**
     * Make sure the request referer is allowed.
     */
    private checkReferer = (req: http.IncomingMessage): void => {
        const referers = this.settings.referers || {}
        const allow = toList(referers.allow)
        const deny = toList(referers.deny)
        const referer = req.headers.referer

        if (!referer) {
            if (referers.allowEmpty === false) throw new MultiWeatherError("Referer required", 403)
            return
        }
        if (!allow.length && !deny.length) return

        let hostname: string
        try {
            hostname = new URL(referer).hostname
        } catch {
            throw new MultiWeatherError("Invalid referer", 403)
        }

        if (matchHostname(hostname, deny) || (allow.length && !matchHostname(hostname, allow))) {
            throw new MultiWeatherError("Referer not allowed", 403)
        }
    }

    /**
     * Make sure the request user agent is allowed.
     */
    private checkUserAgent = (req: http.IncomingMessage): void => {
        const userAgents = this.settings.userAgents || {}
        const allow = toList(userAgents.allow, false)
        const deny = toList(userAgents.deny, false)
        const userAgent = req.headers["user-agent"]?.trim()

        if (!userAgent) {
            if (userAgents.allowEmpty === false) throw new MultiWeatherError("User agent required", 403)
            return
        }

        if (matchWildcard(userAgent, deny) || (allow.length && !matchWildcard(userAgent, allow))) {
            throw new MultiWeatherError("User agent not allowed", 403)
        }
    }

    /**
     * Get the token from the Authorization header, with or without the "Bearer" prefix.
     */
    private getToken = (req: http.IncomingMessage): string => {
        const header = req.headers.authorization?.trim()
        if (!header) return null
        return header.replace(/^bearer\s+/i, "").trim() || null
    }

    /**
     * Get the client ID for the passed key (token). Throws a 401 if invalid.
     * @param key The client token.
     */
    private authenticate = (key: string): string => {
        const auth = setmeup.settings.multiweather.auth || {}

        if (key) {
            for (const [clientId, token] of Object.entries(auth)) {
                if (typeof token == "string" && token.length > 0 && safeEqual(key, token)) {
                    return clientId
                }
            }
        }

        throw new MultiWeatherError("Invalid or missing key", 401)
    }
}

// Exports...
export const server = Server.Instance
export default Server.Instance
