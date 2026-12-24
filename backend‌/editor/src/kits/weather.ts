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
  130100: "石家庄市",
  140100: "太原市",
  210100: "沈阳市",
  210200: "大连市",
  220100: "长春市",
  230100: "哈尔滨市",
  310000: "上海市",
  320100: "南京市",
  320500: "苏州市",
  330100: "杭州市",
  330200: "宁波市",
  340100: "合肥市",
  350100: "福州市",
  350200: "厦门市",
  360100: "南昌市",
  370100: "济南市",
  370200: "青岛市",
  410100: "郑州市",
  420100: "武汉市",
  430100: "长沙市",
  440100: "广州市",
  440300: "深圳市",
  450100: "南宁市",
  460100: "海口市",
  500000: "重庆市",
  510100: "成都市",
  520100: "贵阳市",
  530100: "昆明市",
  610100: "西安市",
  620100: "兰州市",
  650100: "乌鲁木齐市",
}

const CITY_WEATHER_DEFAULTS: Record<
  number,
  {
    condition: string
    forecast?: readonly [string, string, string]
    low: number
    high: number
    windDir: string
    windPower: string
    humidity: number
  }
> = {
  110000: { condition: "晴", forecast: ["晴", "多云", "晴"], low: 12, high: 23, windDir: "北风", windPower: "3级", humidity: 42 },
  120000: { condition: "多云", forecast: ["多云", "晴", "阴"], low: 13, high: 22, windDir: "东北风", windPower: "3级", humidity: 48 },
  130100: { condition: "晴", forecast: ["晴", "多云", "晴"], low: 11, high: 24, windDir: "西北风", windPower: "2级", humidity: 40 },
  140100: { condition: "晴", forecast: ["晴", "晴", "多云"], low: 9, high: 22, windDir: "北风", windPower: "2级", humidity: 38 },
  210100: { condition: "多云", forecast: ["多云", "晴", "阵雨"], low: 8, high: 19, windDir: "西南风", windPower: "3级", humidity: 46 },
  210200: { condition: "晴", forecast: ["晴", "多云", "晴"], low: 12, high: 20, windDir: "南风", windPower: "4级", humidity: 58 },
  220100: { condition: "多云", forecast: ["多云", "阴", "小雨"], low: 6, high: 18, windDir: "西南风", windPower: "3级", humidity: 47 },
  230100: { condition: "多云", forecast: ["多云", "晴", "多云"], low: 4, high: 16, windDir: "西风", windPower: "3级", humidity: 45 },
  310000: { condition: "多云", forecast: ["多云", "小雨", "晴"], low: 16, high: 24, windDir: "东南风", windPower: "3级", humidity: 58 },
  320100: { condition: "晴", forecast: ["晴", "多云", "小雨"], low: 15, high: 24, windDir: "东风", windPower: "2级", humidity: 54 },
  320500: { condition: "多云", forecast: ["多云", "晴", "阴"], low: 16, high: 25, windDir: "东南风", windPower: "2级", humidity: 60 },
  330100: { condition: "晴", forecast: ["晴", "多云", "阵雨"], low: 16, high: 25, windDir: "东风", windPower: "2级", humidity: 56 },
  330200: { condition: "多云", forecast: ["多云", "阵雨", "晴"], low: 17, high: 25, windDir: "东南风", windPower: "3级", humidity: 64 },
  340100: { condition: "晴", forecast: ["晴", "多云", "晴"], low: 14, high: 24, windDir: "东风", windPower: "2级", humidity: 52 },
  350100: { condition: "多云", forecast: ["多云", "阵雨", "多云"], low: 20, high: 28, windDir: "东南风", windPower: "3级", humidity: 66 },
  350200: { condition: "晴", forecast: ["晴", "多云", "阵雨"], low: 21, high: 28, windDir: "东风", windPower: "3级", humidity: 68 },
  360100: { condition: "多云", forecast: ["多云", "小雨", "多云"], low: 17, high: 26, windDir: "北风", windPower: "2级", humidity: 62 },
  370100: { condition: "晴", forecast: ["晴", "晴", "多云"], low: 14, high: 25, windDir: "南风", windPower: "3级", humidity: 44 },
  370200: { condition: "多云", forecast: ["多云", "晴", "多云"], low: 14, high: 21, windDir: "东南风", windPower: "4级", humidity: 63 },
  410100: { condition: "晴", forecast: ["晴", "多云", "阴"], low: 13, high: 25, windDir: "南风", windPower: "2级", humidity: 46 },
  420100: { condition: "多云", forecast: ["多云", "小雨", "晴"], low: 17, high: 26, windDir: "南风", windPower: "2级", humidity: 60 },
  430100: { condition: "小雨", forecast: ["小雨", "阴", "多云"], low: 17, high: 24, windDir: "北风", windPower: "2级", humidity: 70 },
  440100: { condition: "多云", forecast: ["多云", "阵雨", "晴"], low: 22, high: 29, windDir: "南风", windPower: "3级", humidity: 68 },
  440300: { condition: "阵雨", forecast: ["阵雨", "多云", "雷阵雨"], low: 23, high: 28, windDir: "东南风", windPower: "3级", humidity: 74 },
  450100: { condition: "阴", forecast: ["阴", "阵雨", "多云"], low: 21, high: 28, windDir: "东南风", windPower: "2级", humidity: 72 },
  460100: { condition: "雷阵雨", forecast: ["雷阵雨", "多云", "晴"], low: 25, high: 32, windDir: "东南风", windPower: "3级", humidity: 78 },
  500000: { condition: "阴", forecast: ["阴", "小雨", "多云"], low: 18, high: 24, windDir: "微风", windPower: "2级", humidity: 66 },
  510100: { condition: "多云", forecast: ["多云", "阴", "小雨"], low: 16, high: 23, windDir: "微风", windPower: "2级", humidity: 65 },
  520100: { condition: "小雨", forecast: ["小雨", "多云", "阴"], low: 14, high: 20, windDir: "东北风", windPower: "2级", humidity: 73 },
  530100: { condition: "晴", forecast: ["晴", "多云", "晴"], low: 13, high: 24, windDir: "西南风", windPower: "2级", humidity: 50 },
  610100: { condition: "晴", forecast: ["晴", "多云", "小雨"], low: 14, high: 24, windDir: "西南风", windPower: "2级", humidity: 45 },
  620100: { condition: "晴", forecast: ["晴", "晴", "多云"], low: 9, high: 22, windDir: "东风", windPower: "2级", humidity: 36 },
  650100: { condition: "晴", forecast: ["晴", "多云", "大风"], low: 10, high: 21, windDir: "西北风", windPower: "4级", humidity: 34 },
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

/** Build a deterministic offline/data-bound weather sample for `widget.basic.weather-v2`. */
export function defaultKitWeatherSample(
  options?: Record<string, unknown>,
  cityNames?: ReadonlyMap<number, string> | Record<number, string>,
  boundRow?: Record<string, unknown>,
): KitWeatherSample {
  const cityCode = asCityCode(options?.["data-city"] ?? options?.city)
  const rawCity =
    boundRow &&
    (boundRow.city ?? boundRow.cityName ?? boundRow["城市"] ?? boundRow.region ?? boundRow.name)
  const city =
    typeof rawCity === "string" && rawCity.trim()
      ? rawCity.trim()
      : kitWeatherCity(options ?? cityCode, cityNames)
  const dayOffsetRaw =
    typeof options?.["weather-day"] === "number"
      ? options["weather-day"]
      : typeof options?.["weather-day"] === "string"
        ? Number(options["weather-day"])
        : 0
  const dayOffset = Number.isFinite(dayOffsetRaw) ? dayOffsetRaw : 0
  const base =
    CITY_WEATHER_DEFAULTS[cityCode] ??
    CITY_WEATHER_DEFAULTS[Math.floor(cityCode / 10000) * 10000] ??
    CITY_WEATHER_DEFAULTS[110000]
  const daySlot = dayOffset === 999 ? 0 : Math.abs(Math.trunc(dayOffset)) % 3
  const defaultCondition = base.forecast?.[daySlot] ?? base.condition
  const rawBoundCond =
    boundRow &&
    (boundRow.condition ?? boundRow.weather ?? boundRow["天气"] ?? boundRow.status ?? boundRow.text)
  const condition =
    typeof rawBoundCond === "string" && rawBoundCond.trim()
      ? rawBoundCond.trim()
      : defaultCondition
  const lowShift = daySlot === 0 ? 0 : daySlot === 1 ? 1 : -1
  const highShift = daySlot === 0 ? 0 : daySlot === 1 ? 2 : -1
  const low = base.low + (dayOffset === 999 ? 0 : lowShift)
  const high = base.high + (dayOffset === 999 ? 0 : highShift)
  const connector = typeof options?.connector === "string" && options.connector ? options.connector : "~"
  const suffix = typeof options?.suffix === "string" && options.suffix ? options.suffix : "℃"
  const liveTemp = Math.round((low + high) / 2)
  const rawBoundTemp =
    boundRow &&
    (boundRow.temperature ?? boundRow.temp ?? boundRow["温度"] ?? boundRow.value)
  const temperature =
    rawBoundTemp !== undefined && rawBoundTemp !== null && String(rawBoundTemp).trim() !== ""
      ? String(rawBoundTemp).trim().endsWith(suffix) || /[℃°CF]/.test(String(rawBoundTemp))
        ? String(rawBoundTemp).trim()
        : `${String(rawBoundTemp).trim()}${suffix}`
      : dayOffset === 999
        ? `${liveTemp}${suffix}`
        : `${low}${connector}${high}${suffix}`
  const windType = typeof options?.["wind-type"] === "string" ? options["wind-type"] : "all"
  const rawBoundWind = boundRow && (boundRow.wind ?? boundRow["风力"] ?? boundRow["风向"])
  const wind =
    typeof rawBoundWind === "string" && rawBoundWind.trim()
      ? rawBoundWind.trim()
      : windType === "direction"
        ? base.windDir
        : windType === "power"
          ? base.windPower
          : `${base.windDir} ${base.windPower}`
  const conditionKey = kitWeatherConditionKey(condition)
  const spec = kitWeatherConditions.find((item) => item.key === conditionKey) ?? kitWeatherConditions[0]
  return {
    cityCode,
    city,
    condition,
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
