export const WEB_MERCATOR_MAX_LAT_DEG = 85.0
export const ENU_ORIGIN_WARN_DISTANCE_M = 1_000.0

const WGS84_SEMI_MAJOR_M = 6_378_137.0
const WGS84_ECCENTRICITY_SQ = 6.694_379_990_141_316e-3

export function clampWebMercatorLat(lat: number): { lat: number; clamped: boolean } {
  if (!Number.isFinite(lat)) {
    return { lat: 0, clamped: true }
  }
  if (lat > WEB_MERCATOR_MAX_LAT_DEG) {
    return { lat: WEB_MERCATOR_MAX_LAT_DEG, clamped: true }
  }
  if (lat < -WEB_MERCATOR_MAX_LAT_DEG) {
    return { lat: -WEB_MERCATOR_MAX_LAT_DEG, clamped: true }
  }
  return { lat, clamped: false }
}

function geodeticToEcef(lonDeg: number, latDeg: number, altM: number): [number, number, number] {
  const clampedLat = Math.max(-90, Math.min(90, latDeg))
  const latRad = (clampedLat * Math.PI) / 180
  const lonRad = (lonDeg * Math.PI) / 180
  const sinLat = Math.sin(latRad)
  const cosLat = Math.cos(latRad)
  const sinLon = Math.sin(lonRad)
  const cosLon = Math.cos(lonRad)
  const primeVerticalRadius =
    WGS84_SEMI_MAJOR_M / Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat)
  return [
    (primeVerticalRadius + altM) * cosLat * cosLon,
    (primeVerticalRadius + altM) * cosLat * sinLon,
    (primeVerticalRadius * (1 - WGS84_ECCENTRICITY_SQ) + altM) * sinLat,
  ]
}

export function enuOriginDistanceM(
  lon: number,
  lat: number,
  alt: number,
  originLon: number,
  originLat: number,
  originAlt: number,
): number {
  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(alt) ||
    !Number.isFinite(originLon) ||
    !Number.isFinite(originLat) ||
    !Number.isFinite(originAlt)
  ) {
    return 0
  }
  const p = geodeticToEcef(lon, lat, alt)
  const o = geodeticToEcef(originLon, originLat, originAlt)
  const dx = p[0] - o[0]
  const dy = p[1] - o[1]
  const dz = p[2] - o[2]
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

export function localOriginDistanceM(pos: readonly [number, number, number]): number {
  const [x, y, z] = pos
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return 0
  }
  return Math.sqrt(x * x + y * y + z * z)
}
