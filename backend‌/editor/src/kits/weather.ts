/** Pure weather formatting helpers for imported kit weather widgets (zero React/JSON imports). */

export const KIT_WEATHER_TYPE = "widget.basic.weather-v2" as const

export interface KitWeatherConditionSpec {
  key: string
  label: string
  iconKey: string
  glyph: string
}

export const kitWeatherConditions: readonly KitWeatherConditionSpec[] = [
  { key: "sunny", label: "晴", iconKey: "sunny", glyph: "☀" },
  { key: "cloudy", label: "多云", iconKey: "cloudy", glyph: "⛅" },
  { key: "overcast", label: "阴", iconKey: "overcast", glyph: "☁" },
  { key: "shower", label: "阵雨", iconKey: "rain", glyph: "🌦" },
  { key: "thundershower", label: "雷阵雨", iconKey: "thunder", glyph: "⛈" },
  { key: "light-rain", label: "小雨", iconKey: "rain", glyph: "🌧" },
  { key: "moderate-rain", label: "中雨", iconKey: "rain", glyph: "🌧" },
  { key: "heavy-rain", label: "大雨", iconKey: "rain", glyph: "🌧" },
  { key: "storm", label: "暴雨", iconKey: "storm", glyph: "⛈" },
  { key: "sleet", label: "雨夹雪", iconKey: "snow", glyph: "🌨" },
  { key: "light-snow", label: "小雪", iconKey: "snow", glyph: "❄" },
  { key: "moderate-snow", label: "中雪", iconKey: "snow", glyph: "❄" },
  { key: "heavy-snow", label: "大雪", iconKey: "snow", glyph: "❄" },
  { key: "fog", label: "雾", iconKey: "fog", glyph: "🌫" },
  { key: "haze", label: "霾", iconKey: "haze", glyph: "🌫" },
  { key: "windy", label: "大风", iconKey: "wind", glyph: "🌬" },
  { key: "sandstorm", label: "沙尘暴", iconKey: "sand", glyph: "🌪" },
]

export interface KitWeatherSample {
  cityCode: number
  city: string
  condition: string
  conditionKey: string
  iconKey: string
  glyph: string
  temperature: string
  tempLow?: number
  tempHigh?: number
  wind: string
  windDirection: string
  windPower: string
  humidity?: number
}

const DEFAULT_CITY_NAMES: Record<number, string> = {
  110000: "北京市",
  120000: "天津市",
  310000: "上海市",
  320100: "南京市",
  330100: "杭州市",
  330200: "宁波市",
  420100: "武汉市",
  440100: "广州市",
  440300: "深圳市",
  500000: "重庆市",
  510100: "成都市",
  610100: "西安市",
}

const CITY_WEATHER_DEFAULTS: Record<
  number,
  { condition: string; low: number; high: number; windDir: string; windPower: string; humidity: number }
> = {
  110000: { condition: "晴", low: 12, high: 23, windDir: "北风", windPower: "3级", humidity: 42 },
  120000: { condition: "多云", low: 13, high: 22, windDir: "东北风", windPower: "3级", humidity: 48 },
  310000: { condition: "多云", low: 16, high: 24, windDir: "东南风", windPower: "3级", humidity: 58 },
  320100: { condition: "晴", low: 15, high: 24, windDir: "东风", windPower: "2级", humidity: 54 },
  330100: { condition: "晴", low: 16, high: 25, windDir: "东风", windPower: "2级", humidity: 56 },
  420100: { condition: "多云", low: 17, high: 26, windDir: "南风", windPower: "2级", humidity: 60 },
  440100: { condition: "多云", low: 22, high: 29, windDir: "南风", windPower: "3级", humidity: 68 },
  440300: { condition: "阵雨", low: 23, high: 28, windDir: "东南风", windPower: "3级", humidity: 74 },
  500000: { condition: "阴", low: 18, high: 24, windDir: "微风", windPower: "2级", humidity: 66 },
  510100: { condition: "多云", low: 16, high: 23, windDir: "微风", windPower: "2级", humidity: 65 },
  610100: { condition: "晴", low: 14, high: 24, windDir: "西南风", windPower: "2级", humidity: 45 },
}

function asCityCode(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value)
  if (typeof value === "string") {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
  }
  return 110000
}

/** Resolve display city name from a kit `data-city` value or options record. */
export function kitWeatherCity(
  input?: number | string | Record<string, unknown>,
  cityNames?: ReadonlyMap<number, string> | Record<number, string>,
): string {
  const raw =
    input && typeof input === "object" ? (input["data-city"] ?? input.city) : input
  if (typeof raw === "string" && raw.trim() && !/^\d+$/.test(raw.trim())) {
    return raw.trim()
  }
  const code = asCityCode(raw)
  if (cityNames instanceof Map || (cityNames && typeof (cityNames as ReadonlyMap<number, string>).get === "function")) {
    const found = (cityNames as ReadonlyMap<number, string>).get(code)
    if (found) return found
  } else if (cityNames && typeof cityNames === "object") {
    const found = (cityNames as Record<number, string>)[code]
    if (found) return found
  }
  return DEFAULT_CITY_NAMES[code] ?? DEFAULT_CITY_NAMES[Math.floor(code / 10000) * 10000] ?? "北京市"
}

/** Normalize a Chinese or English weather label to its canonical condition key. */
export function kitWeatherConditionKey(condition?: string): string {
  const raw = (condition ?? "").trim().toLowerCase()
  if (!raw) return "sunny"
  for (const spec of kitWeatherConditions) {
    if (spec.key === raw || spec.label === condition?.trim()) return spec.key
  }
  if (raw.includes("雷")) return "thundershower"
  if (raw.includes("暴雨") || raw.includes("storm")) return "storm"
  if (raw.includes("雨夹雪") || raw.includes("sleet")) return "sleet"
  if (raw.includes("阵雨") || raw.includes("shower")) return "shower"
  if (raw.includes("雨") || raw.includes("rain")) return "moderate-rain"
  if (raw.includes("雪") || raw.includes("snow")) return "moderate-snow"
  if (raw.includes("雾") || raw.includes("fog")) return "fog"
  if (raw.includes("霾") || raw.includes("haze")) return "haze"
  if (raw.includes("沙") || raw.includes("sand") || raw.includes("dust")) return "sandstorm"
  if (raw.includes("风") || raw.includes("wind")) return "windy"
  if (raw.includes("阴") || raw.includes("overcast")) return "overcast"
  if (raw.includes("云") || raw.includes("cloud")) return "cloudy"
  return "sunny"
}

/** Resolve icon key and glyph for a condition name or weather-v2 options object. */
export function kitWeatherIconKey(conditionOrOptions?: string | Record<string, unknown>): string {
  const text =
    typeof conditionOrOptions === "string"
      ? conditionOrOptions
      : typeof conditionOrOptions?.condition === "string"
        ? conditionOrOptions.condition
        : typeof conditionOrOptions?.["weather-name"] === "string"
          ? conditionOrOptions["weather-name"]
          : "晴"
  const key = kitWeatherConditionKey(text)
  return kitWeatherConditions.find((item) => item.key === key)?.iconKey ?? "sunny"
}

/** Build a deterministic offline weather sample for `widget.basic.weather-v2`. */
export function defaultKitWeatherSample(
  options?: Record<string, unknown>,
  cityNames?: ReadonlyMap<number, string> | Record<number, string>,
): KitWeatherSample {
  const cityCode = asCityCode(options?.["data-city"] ?? options?.city)
  const city = kitWeatherCity(options ?? cityCode, cityNames)
  const dayOffset = typeof options?.["weather-day"] === "number" ? options["weather-day"] : 0
  const base = CITY_WEATHER_DEFAULTS[cityCode] ?? CITY_WEATHER_DEFAULTS[110000]
  const low = base.low + (dayOffset === 999 ? 0 : (dayOffset % 3))
  const high = base.high + (dayOffset === 999 ? 0 : (dayOffset % 2))
  const connector = typeof options?.connector === "string" && options.connector ? options.connector : "~"
  const suffix = typeof options?.suffix === "string" && options.suffix ? options.suffix : "℃"
  const liveTemp = Math.round((low + high) / 2)
  const temperature =
    dayOffset === 999 ? `${liveTemp}${suffix}` : `${low}${connector}${high}${suffix}`
  const windType = typeof options?.["wind-type"] === "string" ? options["wind-type"] : "all"
  const wind =
    windType === "direction"
      ? base.windDir
      : windType === "power"
        ? base.windPower
        : `${base.windDir} ${base.windPower}`
  const conditionKey = kitWeatherConditionKey(base.condition)
  const spec = kitWeatherConditions.find((item) => item.key === conditionKey) ?? kitWeatherConditions[0]
  return {
    cityCode,
    city,
    condition: base.condition,
    conditionKey,
    iconKey: spec.iconKey,
    glyph: spec.glyph,
    temperature,
    tempLow: low,
    tempHigh: high,
    wind,
    windDirection: base.windDir,
    windPower: base.windPower,
    humidity: base.humidity,
  }
}
