// MultiWeather: Preferred provider rules

import {BoundingBox, PreferredProviderRule} from "./types"
import {BlockList, isIP} from "node:net"
import logger from "anyhow"

/**
 * Cached block lists, keyed by the joined IP / CIDR ranges of each rule.
 */
const blockLists = new Map<string, BlockList>()

/**
 * Parse a coordinate pair, either as [lat, lon] or as a "lat,lon" string.
 * @param value The coordinates.
 */
const parsePair = (value: [number, number] | string): [number, number] => {
    const pair = typeof value == "string" ? value.split(",").map((v) => parseFloat(v)) : value
    if (!Array.isArray(pair) || pair.length != 2 || !pair.every((v) => isFinite(v))) {
        throw new Error(`Invalid coordinates: ${JSON.stringify(value)}`)
    }
    return pair as [number, number]
}

/**
 * Remove the IPv4-mapped IPv6 prefix from IPs.
 * @param ip The IP address.
 */
export const normalizeIp = (ip: string): string => (ip?.startsWith("::ffff:") && isIP(ip.substring(7)) == 4 ? ip.substring(7) : ip)

/**
 * Get the block list (IP matcher) for the specified ranges.
 * @param ranges List of IPs or CIDR ranges.
 */
const getBlockList = (ranges: string[]): BlockList => {
    const key = ranges.join(" ")
    let list = blockLists.get(key)

    if (!list) {
        list = new BlockList()
        for (const range of ranges) {
            const [address, prefix] = range.trim().split("/")
            const type = isIP(address) == 6 ? "ipv6" : "ipv4"
            if (!isIP(address)) throw new Error(`Invalid IP range: ${range}`)
            if (prefix) list.addSubnet(address, parseInt(prefix), type)
            else list.addAddress(address, type)
        }
        blockLists.set(key, list)
    }

    return list
}

/**
 * Check if the coordinates are inside the bounding box.
 * Longitudes from a higher to a lower value cross the antimeridian.
 * @param area Bounding box, from [lat, lon] to [lat, lon].
 * @param lat The latitude.
 * @param lon The longitude.
 */
export const isInArea = (area: BoundingBox, lat: number, lon: number): boolean => {
    const from = parsePair(area.from)
    const to = parsePair(area.to)
    const latOk = lat >= Math.min(from[0], to[0]) && lat <= Math.max(from[0], to[0])
    const lonOk = from[1] <= to[1] ? lon >= from[1] && lon <= to[1] : lon >= from[1] || lon <= to[1]
    return latOk && lonOk
}

/**
 * Check if the requester IP is in any of the rule's ranges.
 */
const matchIp = (rule: PreferredProviderRule, ip: string): boolean => {
    ip = normalizeIp(ip)
    const type = isIP(ip)
    if (!type) return false
    const ranges = Array.isArray(rule.ip) ? rule.ip : [rule.ip]
    return getBlockList(ranges).check(ip, type == 6 ? "ipv6" : "ipv4")
}

/**
 * Check if the current time is within the rule's time range. Ranges can cross midnight (22:00 to 02:00).
 */
const matchTime = (rule: PreferredProviderRule, date: Date): boolean => {
    const toMinutes = (hhmm: string) => {
        const [h, m] = hhmm.split(":").map((v) => parseInt(v))
        return h * 60 + (m || 0)
    }
    const parts = new Intl.DateTimeFormat("en-GB", {hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: rule.time.timezone || undefined}).formatToParts(date)
    const current = parseInt(parts.find((p) => p.type == "hour").value) * 60 + parseInt(parts.find((p) => p.type == "minute").value)
    const from = toMinutes(rule.time.from)
    const to = toMinutes(rule.time.to)
    return from <= to ? current >= from && current < to : current >= from || current < to
}

/**
 * Get the list of preferred providers matching the request, in order of preference.
 * Invalid rules are logged and ignored.
 * @param rules The preferred provider rules (from settings).
 * @param lat The latitude.
 * @param lon The longitude.
 * @param ip Optional IP of the requester.
 * @param date Optional date, defaults to now.
 */
export const getPreferredProviders = (rules: PreferredProviderRule[], lat: number, lon: number, ip?: string, date?: Date): string[] => {
    const result: string[] = []
    if (!date) date = new Date()

    for (const rule of rules || []) {
        try {
            if (!rule.location && !rule.ip && !rule.time) continue
            if (rule.location && !isInArea(rule.location, lat, lon)) continue
            if (rule.ip && (!ip || !matchIp(rule, ip))) continue
            if (rule.time && !matchTime(rule, date)) continue

            const providers = Array.isArray(rule.provider) ? rule.provider : [rule.provider]
            result.push(...providers.filter((p) => !result.includes(p)))
        } catch (ex) {
            logger.error("MultiWeather.getPreferredProviders", `Invalid rule: ${JSON.stringify(rule)}`, ex)
        }
    }

    return result
}
