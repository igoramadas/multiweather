// MultiWeather: HTTP server

import multiweather from "./index"
import {MultiWeatherError, parseCoordinates, ratePeriods} from "./utils"
import {normalizeIp} from "./rules"
import logger from "anyhow"
import setmeup from "setmeup"
import {loadFile} from "setmeup/lib/utils"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import {AddressInfo, isIP} from "node:net"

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
 * Get the key used to count rate limit usage for the IP. IPv6 addresses are grouped by /64,
 * as a single client usually controls the whole prefix and could otherwise rotate addresses freely.
 * @param ip The client IP.
 */
export const getRateLimitKey = (ip: string): string => {
    if (isIP(ip) != 6) return ip

    let addr = ip.split("%")[0].toLowerCase()
    const lastColon = addr.lastIndexOf(":")
    if (addr.includes(".")) {
        const octets = addr.substring(lastColon + 1).split(".").map((v) => parseInt(v))
        const hex = (a: number, b: number) => ((a << 8) | b).toString(16)
        addr = `${addr.substring(0, lastColon + 1)}${hex(octets[0], octets[1])}:${hex(octets[2], octets[3])}`
    }

    const [head, tail] = addr.split("::")
    const headGroups = head ? head.split(":") : []
    const tailGroups = tail ? tail.split(":") : []
    const groups = tail === undefined ? headGroups : [...headGroups, ...new Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill("0"), ...tailGroups]

    return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`
}

/** Default maximum number of IPs tracked for rate limiting. */
const defaultMaxRateLimitIps = 100000

/** Self-hosted Umami analytics origin and tracking script snippet (injected into homepage when server.analytics is enabled). */
const umamiOrigin = "https://todeolho.ramadas.net"
const umamiBeforeSend = `<script>
    window.umamiBeforeSend = (type, payload) => {
        if (!payload || typeof payload.url !== "string") return payload

        try {
            const url = new URL(payload.url, window.location.origin)
            const hostname = window.location.hostname.replace(/^www\\./, "")
            const site = hostname == "ramadas.net" ? "home" : hostname.split(".")[0]
            const prefix = "/" + site

            if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) {
                url.pathname = prefix + url.pathname
            }

            const absolute = /^[a-z][a-z\\d+.-]*:/i.test(payload.url)
            return {...payload, url: absolute ? url.href : url.pathname + url.search + url.hash}
        } catch {
            return payload
        }
    }
</script>`
const umamiScript = `${umamiBeforeSend}\n<script defer src="${umamiOrigin}/script.js" data-website-id="e424cece-f0e5-4bcc-95f7-39e8a1693fff" data-before-send="umamiBeforeSend"></script>`

/**
 * Standalone HTTP server, exposing the /now and /forecast endpoints, plus a homepage at /
 * (weather at the browser's location, fetched by the browser directly from Open-Meteo).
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

    /** Per-IP rate limit usage, grouped by period. */
    private requestUsage = new Map<string, {[period: string]: {window: number; count: number}}>()

    /** Timer that prunes the rate limit usage. */
    private pruneTimer: NodeJS.Timeout = null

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

        this.pruneTimer = setInterval(this.pruneRequestUsage, 60000)
        this.pruneTimer.unref()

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

        clearInterval(this.pruneTimer)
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

            // Homepage, served before the browser checks so it can't be blocked by blockBrowsers.
            if (url.pathname == "/" && this.settings.showHomepage) {
                return this.sendHomepage(res, req)
            }

            this.checkReferer(req)
            this.checkUserAgent(req)
            this.checkBrowser(req)

            if (url.pathname != "/now" && url.pathname != "/forecast") {
                throw new MultiWeatherError("Not found", 404)
            }

            this.checkRateLimit(ip)
            clientId = this.authenticate(req, url)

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

    /** Cached homepage HTML buffers (without and with analytics), read once from disk. */
    private homepage: {plain: Buffer; analytics: Buffer} = null

    /**
     * Send the homepage HTML. Reads the file lazily and caches both variants in memory. Errors are thrown
     * inside the handle() try block, so they become a regular 500 response. Umami is included when
     * server.analytics is enabled, or when the request hostname is weather.ramadas.net.
     */
    private sendHomepage = (res: http.ServerResponse, req: http.IncomingMessage): void => {
        if (res.headersSent) return
        if (!this.homepage) {
            const html = fs.readFileSync(path.join(__dirname, "..", "homepage.html"), "utf8")
            this.homepage = {
                plain: Buffer.from(html),
                analytics: Buffer.from(html.replace("</head>", `${umamiScript}\n</head>`))
            }
        }
        // The default weather.ramadas.net deployment always includes Umami, even when server.analytics is left disabled.
        const analytics = Boolean(this.settings.analytics) || this.getHostname(req).toLowerCase() == "weather.ramadas.net"
        const body = analytics ? this.homepage.analytics : this.homepage.plain
        const scriptSrc = analytics ? `'unsafe-inline' ${umamiOrigin}` : "'unsafe-inline'"
        const connectSrc = analytics ? `https://api.open-meteo.com ${umamiOrigin}` : "https://api.open-meteo.com"
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": body.length,
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Permissions-Policy": "geolocation=(self)",
            "Content-Security-Policy": `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; connect-src ${connectSrc}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
        })
        res.end(req.method == "HEAD" ? undefined : body)
    }

    /**
     * Get the client IP. If trustProxy is enabled, it comes from the CF-Connecting-IP header (Cloudflare),
     * or from the X-Forwarded-For header, counting "proxyHops" entries
     * from the right, as that is the value appended by the nearest trusted proxy. Entries further to the
     * left can be set by the client, so they are never used. Invalid values fall back to the socket address.
     */
    getClientIp = (req: http.IncomingMessage): string => {
        if (this.settings.trustProxy) {
            const header = (name: string): string => {
                const value = req.headers[name]
                return (Array.isArray(value) ? value.join(",") : value) || ""
            }

            const cfIp = header("cf-connecting-ip").trim()
            if (isIP(cfIp)) return normalizeIp(cfIp)

            const entries = header("x-forwarded-for").split(",").map((v) => v.trim())
            const hops = Math.max(1, Math.floor(Number(this.settings.proxyHops)) || 1)
            const ip = entries.length >= hops ? entries[entries.length - hops] : null
            if (ip && isIP(ip)) return normalizeIp(ip)
        }
        return normalizeIp(req.socket.remoteAddress)
    }

    /**
     * Get the request hostname. If trustProxy is enabled, X-Forwarded-Host is preferred.
     */
    private getHostname = (req: http.IncomingMessage): string => {
        const forwardedHost = this.settings.trustProxy ? req.headers["x-forwarded-host"] : null
        const host = ((Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(",")[0] || req.headers.host || "").trim()
        return host.startsWith("[") ? host.substring(0, host.indexOf("]") + 1) : host.split(":")[0]
    }

    /**
     * Make sure the request was made to an allowed hostname.
     */
    private checkHost = (req: http.IncomingMessage): void => {
        const allowedHosts = toList(this.settings.allowedHosts)
        if (!allowedHosts.length) return

        if (!matchHostname(this.getHostname(req), allowedHosts)) {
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
     * Make sure the request is not coming from a browser, when blockBrowsers is enabled. Browsers always send
     * the Sec-Fetch-Site, Sec-Fetch-Dest or Origin headers. Sec-Fetch-Mode is not checked, as Node's built-in
     * fetch (undici) sends it on every request, so it can't be used to tell browsers and server clients apart.
     */
    private checkBrowser = (req: http.IncomingMessage): void => {
        if (!this.settings.blockBrowsers) return
        if (req.headers["sec-fetch-site"] || req.headers["sec-fetch-dest"] || req.headers.origin) {
            throw new MultiWeatherError("Browser requests not allowed", 403)
        }
    }

    /**
     * Check and update the per-IP rate limit usage. Throws a 429 without counting the request
     * if any configured limit was hit, otherwise increments the counters of the configured periods.
     * The number of tracked IPs is capped by "rateLimit.maxIps", evicting the least recently used.
     * @param ip The client IP.
     */
    private checkRateLimit = (ip: string): void => {
        const limits = this.settings.rateLimit || {}
        const now = Date.now()
        const key = getRateLimitKey(ip)
        const usage = this.requestUsage.get(key) || {}
        const periods: [string, number][] = []

        for (const [period, ms] of ratePeriods) {
            const limit = Number(limits[period])
            if (!limit) continue
            periods.push([period, ms])
            const current = usage[period]
            const count = current?.window == Math.floor(now / ms) ? current.count : 0
            if (count >= limit) {
                throw new MultiWeatherError("Too many requests", 429)
            }
        }
        if (!periods.length) return

        for (const [period, ms] of periods) {
            const window = Math.floor(now / ms)
            const current = usage[period]
            if (current?.window == window) current.count++
            else usage[period] = {window, count: 1}
        }

        // Re-inserting keeps the map ordered by last use, so the oldest entry is always the first.
        this.requestUsage.delete(key)
        const maxIps = Math.floor(Number(limits.maxIps)) || defaultMaxRateLimitIps
        while (this.requestUsage.size >= maxIps) {
            this.requestUsage.delete(this.requestUsage.keys().next().value)
        }
        this.requestUsage.set(key, usage)
    }

    /**
     * Delete IPs whose stored rate limit windows are all older than the current windows.
     */
    private pruneRequestUsage = (): void => {
        const now = Date.now()

        for (const [ip, usage] of this.requestUsage) {
            const expired = Object.entries(usage).every(([key, current]) => {
                const ms = ratePeriods.find(([period]) => period == key)?.[1]
                return !ms || current.window < Math.floor(now / ms)
            })
            if (expired) this.requestUsage.delete(ip)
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
     * Authenticate the request, via the signature or the client token, and return the client ID.
     * Signed requests never send the token itself: the signature is a HMAC-SHA256 of the timestamp,
     * method and URL, using the client token as the key. Throws a 401 if invalid.
     * @param req The request.
     * @param url The parsed request URL.
     */
    private authenticate = (req: http.IncomingMessage, url: URL): string => {
        const auth = setmeup.settings.multiweather.auth || {}
        const signing = this.settings.signing || {}
        const signature = req.headers["x-signature"]

        if (typeof signature == "string") {
            const invalid = (): never => {
                throw new MultiWeatherError("Invalid signature", 401)
            }
            const clientIdHeader = req.headers["x-client-id"]
            const timestampHeader = req.headers["x-timestamp"]
            const clientId = Array.isArray(clientIdHeader) ? clientIdHeader[0] : clientIdHeader
            const timestamp = Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader

            if (!clientId || !Object.hasOwn(auth, clientId)) invalid()
            const token = auth[clientId]
            if (typeof token != "string" || !token.length) invalid()
            if (!timestamp || !/^\d{1,12}$/.test(timestamp)) invalid()
            if (Math.abs(Math.floor(Date.now() / 1000) - parseInt(timestamp)) > (signing.maxAgeSeconds || 60)) invalid()

            const payload = `${timestamp}\n${req.method.toUpperCase()}\n${req.url}`
            const expected = crypto.createHmac("sha256", token).update(payload).digest("hex")
            if (!safeEqual(signature, expected)) invalid()
            return clientId
        }

        if (signing.required) {
            throw new MultiWeatherError("Signature required", 401)
        }

        const key = this.getToken(req) || (this.settings.allowQueryKey === false ? null : url.searchParams.get("key"))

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
