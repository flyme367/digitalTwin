import { useId, useState, type ReactNode } from "react"
import {
  colorHex,
  type Twin3DCategoryId,
  type Twin3DPreset,
} from "@/lib/editorTypes"

/** 山海鲸 3D 资源库一级分类双色 SVG 图标（#F79845 / #ED9242 + #FFFFFF）。 */
export function Twin3DCategoryIcon({
  categoryId,
  className = "size-[18px] shrink-0",
}: {
  categoryId: Twin3DCategoryId
  className?: string
}) {
  switch (categoryId) {
    case "all":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M7.99999 2H3.00001C2.44771 2 2 2.44771 2 3.00001V7.99999C2 8.55229 2.44771 9 3.00001 9H7.99999C8.55229 9 9 8.55229 9 7.99999V3.00001C9 2.44771 8.55229 2 7.99999 2Z"
            fill="#F79845"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M13 4V7H16V4H13ZM11 3.15038C11 2.51504 11.515 2 12.1504 2H16.8496C17.4846 2 18 2.51475 18 3.15038V7.84962C18 8.48525 17.4846 9 16.8496 9H12.1504C11.515 9 11 8.48497 11 7.84962V3.15038Z"
            fill="#ffffff"
          />
          <path
            d="M7.99999 11H3.00001C2.44771 11 2 11.4477 2 12V17C2 17.5523 2.44771 18 3.00001 18H7.99999C8.55229 18 9 17.5523 9 17V12C9 11.4477 8.55229 11 7.99999 11Z"
            fill="#F79845"
          />
          <path
            d="M17 11H12C11.4477 11 11 11.4477 11 12V17C11 17.5523 11.4477 18 12 18H17C17.5523 18 18 17.5523 18 17V12C18 11.4477 17.5523 11 17 11Z"
            fill="#F79845"
          />
        </svg>
      )
    case "model":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M1.5 1.5L12.5 2.5V4L10 4.5V18.5H1.5V1.5ZM18.5 4L11 5.5V18.5H18.5V4Z"
            fill="#F79845"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M10 6.5H4V8.5H10V6.5ZM10 10.5H4V12.5H10V10.5ZM12 8.5H17V10.5H12V8.5ZM16 12.5H12V14.5H16V12.5Z"
            fill="#ffffff"
          />
        </svg>
      )
    case "gis":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="#F79845" />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M9.47222 2.01758C5.532 2.27421 2.36972 5.38346 2.03021 9.30052C2.81636 9.8302 3.94105 9.68298 4.53966 8.84491L4.69396 8.62891C5.15171 7.98805 6.02027 7.79774 6.70406 8.18847L6.80218 8.24454C7.78149 8.80415 9 8.09085 9 6.96292C9 6.38044 9.34713 5.85167 9.88251 5.62222L10.1675 5.50006C11.1404 5.08311 11.2316 3.73942 10.324 3.19484C10.1124 3.06788 9.94138 2.88321 9.83103 2.66249L9.67973 2.3599C9.61934 2.23912 9.54981 2.12479 9.47222 2.01758ZM17.9084 11.2151C17.4895 13.9652 15.6704 16.255 13.2012 17.3343C12.8457 16.377 13.0661 15.2295 13.9354 14.4844L14.0093 14.4211C14.3316 14.1448 14.5824 13.7946 14.74 13.4003L15.3239 11.9406C15.4391 11.6527 15.6312 11.402 15.8793 11.216C16.5041 10.7474 17.3301 10.7824 17.9084 11.2151Z"
            fill="#ffffff"
          />
          <path
            d="M14 9C14.5523 9 15 8.55228 15 8C15 7.44771 14.5523 7 14 7C13.4477 7 13 7.44771 13 8C13 8.55228 13.4477 9 14 9Z"
            fill="#ffffff"
          />
          <path
            d="M14 9.625C14.8975 9.625 15.625 8.89746 15.625 8C15.625 7.10253 14.8975 6.375 14 6.375C13.1025 6.375 12.375 7.10253 12.375 8C12.375 8.89746 13.1025 9.625 14 9.625Z"
            stroke="#ffffff"
            strokeOpacity="0.2"
            strokeWidth="1.25"
          />
        </svg>
      )
    case "terrain":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M1.5 11.4403L1.79342 11.2056C2.54571 10.6037 3.04933 9.74538 3.20771 8.7951C3.36078 7.87671 3.94404 7.087 4.7768 6.67062L5.26396 6.42704C6.62635 5.74584 7.60136 4.47898 7.91188 2.98927C8.49767 2.9306 9.07875 2.80708 9.64427 2.61858L10.3557 2.38142C12.0681 1.81063 13.9232 1.8357 15.6195 2.45254L18.5 3.5V18.5L15.6195 17.4525C13.9232 16.8357 12.0681 16.8106 10.3557 17.3814L9.64427 17.6186C7.9319 18.1894 6.07683 18.1643 4.38051 17.5475L1.5 16.5V11.4403ZM1.5 10.1144V1.5L4.38051 2.54746C5.18692 2.8407 6.02922 3.0002 6.875 3.02552C6.57735 4.11129 5.83151 5.02523 4.81674 5.53261L4.32959 5.77619C3.21066 6.33565 2.42698 7.39672 2.22132 8.6307C2.1285 9.18761 1.87636 9.7021 1.5 10.1144Z"
            fill="#F79845"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M18.5 11.3066V18.4992L15.6195 17.4517C15.1856 17.294 14.7414 17.1749 14.2918 17.0947C14.5555 15.9616 15.1929 14.9449 16.1081 14.2127L16.3065 14.0541C16.7634 13.6885 17.1355 13.2282 17.3972 12.7048L17.5 12.4992C17.7364 12.0264 18.0799 11.6187 18.5 11.3066Z"
            fill="#ffffff"
          />
          <path
            d="M10 5.5L12.0971 10.2935C12.7588 11.8058 11.6508 13.5 10 13.5V13.5C8.34924 13.5 7.24121 11.8058 7.90287 10.2934L10 5.5Z"
            fill="#ffffff"
          />
        </svg>
      )
    case "marker":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M10 1C14.8 1 18 4 18 7.75C18 15 10 19 10 19C10 19 2 15 2 7.75C2 4 5.2 1 10 1ZM10 12.5C12.2091 12.5 14 10.7091 14 8.5C14 6.29086 12.2091 4.5 10 4.5C7.79086 4.5 6 6.29086 6 8.5C6 10.7091 7.79086 12.5 10 12.5ZM13 8.5C13 10.1569 11.6569 11.5 10 11.5C8.34315 11.5 7 10.1569 7 8.5C7 6.84315 8.34315 5.5 10 5.5C11.6569 5.5 13 6.84315 13 8.5Z"
            fill="#F79845"
          />
          <circle cx="10" cy="8.5" r="3" fill="#ffffff" />
        </svg>
      )
    case "material":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="#F79845" />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M17.9381 9.00061C17.4869 5.38189 14.6187 2.51375 11 2.0625V9.00061H17.9381ZM9 17.9387C5.38128 17.4875 2.51314 14.6193 2.06189 11.0006H9V17.9387Z"
            fill="#ffffff"
          />
        </svg>
      )
    case "effect":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M8.59038 0.584362L6.44318 3.65178C5.83893 4.515 4.91849 5.10493 3.8818 5.29341L0.811798 5.8516C0.442322 5.91877 0.276008 6.35407 0.506563 6.6505L2.55058 9.27852C3.16149 10.064 3.45771 11.0489 3.38139 12.0411L3.06259 16.1854C3.03395 16.5577 3.40873 16.8289 3.75343 16.6853L7.46153 15.1402C8.44615 14.73 9.55384 14.73 10.5385 15.1402L14.2466 16.6853C14.5913 16.8289 14.966 16.5577 14.9374 16.1854L14.6186 12.0411C14.5423 11.0489 14.8385 10.064 15.4494 9.27852L17.4934 6.6505C17.724 6.35407 17.5577 5.91877 17.1882 5.8516L14.1182 5.29341C13.0815 5.10493 12.1611 4.515 11.5568 3.65178L9.40961 0.584363C9.21056 0.300005 8.78943 0.300004 8.59038 0.584362ZM17.7071 10.2921C17.3166 9.90156 16.6834 9.90156 16.2929 10.2921C15.9024 10.6826 15.9024 11.3158 16.2929 11.7063L18.2929 13.7063C18.6834 14.0968 19.3166 14.0968 19.7071 13.7063C20.0976 13.3158 20.0976 12.6826 19.7071 12.2921L17.7071 10.2921ZM16.7071 17.2921C16.3166 16.9016 15.6834 16.9016 15.2929 17.2921C14.9024 17.6826 14.9024 18.3158 15.2929 18.7063L16.2929 19.7063C16.6834 20.0968 17.3166 20.0968 17.7071 19.7063C18.0976 19.3158 18.0976 18.6826 17.7071 18.2921L16.7071 17.2921ZM7.29289 16.2921C7.68341 15.9016 8.31658 15.9016 8.7071 16.2921L10.7071 18.2921C11.0976 18.6826 11.0976 19.3158 10.7071 19.7063C10.3166 20.0968 9.68341 20.0968 9.29289 19.7063L7.29289 17.7063C6.90236 17.3158 6.90236 16.6826 7.29289 16.2921Z"
            fill="#F79845"
          />
          <path
            d="M8.55163 4.90849C8.73504 4.53687 9.26496 4.53687 9.44837 4.90849L10.3531 6.74174C10.426 6.88931 10.5667 6.99159 10.7296 7.01526L12.7527 7.30923C13.1628 7.36882 13.3266 7.87281 13.0298 8.16208L11.5659 9.58906C11.448 9.70393 11.3943 9.86943 11.4221 10.0316L11.7677 12.0466C11.8377 12.455 11.409 12.7665 11.0422 12.5736L9.23267 11.6223C9.08701 11.5457 8.91299 11.5457 8.76733 11.6223L6.95781 12.5736C6.591 12.7665 6.16228 12.455 6.23234 12.0466L6.57792 10.0316C6.60574 9.86943 6.55197 9.70393 6.43412 9.58906L4.97019 8.16208C4.67343 7.87281 4.83719 7.36882 5.2473 7.30923L7.2704 7.01526C7.43326 6.99159 7.57404 6.88931 7.64687 6.74174L8.55163 4.90849Z"
            fill="#ffffff"
          />
        </svg>
      )
    case "scene":
    default:
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M18.75 4V16L10 19.5L1.25 16V4L10 0.5L18.75 4ZM10 3.5C6.41015 3.5 3.5 6.41015 3.5 10C3.5 13.5899 6.41015 16.5 10 16.5C13.5899 16.5 16.5 13.5899 16.5 10C16.5 6.41015 13.5899 3.5 10 3.5Z"
            fill="#ED9242"
          />
          <path
            d="M15.5 10C15.5 13.0376 13.0376 15.5 10 15.5C6.96243 15.5 4.5 13.0376 4.5 10C4.5 6.96243 6.96243 4.5 10 4.5C13.0376 4.5 15.5 6.96243 15.5 10Z"
            fill="#ffffff"
          />
          <path
            d="M13.5225 7.20312C13.7811 7.52826 13.9967 7.889 14.1582 8.27832L10.625 10.3574V14.4561C10.4207 14.4845 10.2122 14.501 10 14.501C9.78783 14.501 9.57935 14.4845 9.375 14.4561V10.3574L5.8418 8.27832C6.00318 7.88919 6.21814 7.52814 6.47656 7.20312L10 9.27441L13.5225 7.20312Z"
            fill="#ED9242"
          />
        </svg>
      )
  }
}

/** 二级分类分组头图标（对应山海鲸 modelGroup.svg，10×10 viewBox）。 */
export function Twin3DModelGroupIcon({
  className = "size-[10px] shrink-0",
}: {
  className?: string
}) {
  return (
    <svg viewBox="0 0 10 10" fill="none" className={className} aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" rx="0.8" stroke="#8B8B8B" strokeWidth="1" />
      <path d="M5 3V7M3 5H7" stroke="#8B8B8B" strokeWidth="1" strokeLinecap="round" />
    </svg>
  )
}

/** GIS 分类顶部横幅（纯本地矢量绘制，零外部图片请求）。 */
export function Twin3DGisBanner() {
  return (
    <div className="gis-banner relative mx-[10px] mt-2 h-[104px] shrink-0 overflow-hidden rounded-[4px] border border-[#22344c] bg-gradient-to-r from-[#0e1b2e] via-[#132945] to-[#0d2238] select-none">
      <svg
        viewBox="0 0 496 104"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 size-full"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="gis-banner-glow" cx="78%" cy="52%" r="44%">
            <stop offset="0%" stopColor="#0089ff" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#0e1b2e" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="496" height="104" fill="url(#gis-banner-glow)" />
        <g stroke="#29527a" strokeWidth="0.7" strokeOpacity="0.45" fill="none">
          <path d="M260 12 L488 12 M245 34 L488 34 M230 56 L488 56 M215 78 L488 78" />
          <path d="M295 4 L265 98 M340 4 L315 98 M385 4 L365 98 M430 4 L415 98 M475 4 L465 98" />
        </g>
        <circle cx="408" cy="54" r="44" fill="#0f2c4c" fillOpacity="0.75" stroke="#3b82f6" strokeOpacity="0.45" strokeWidth="1.2" />
        <ellipse cx="408" cy="54" rx="44" ry="15" fill="none" stroke="#60a5fa" strokeOpacity="0.4" strokeWidth="0.9" />
        <ellipse cx="408" cy="54" rx="18" ry="44" fill="none" stroke="#60a5fa" strokeOpacity="0.4" strokeWidth="0.9" />
        <polygon points="348,64 366,54 384,64 366,74" fill="#1d4ed8" fillOpacity="0.75" stroke="#93c5fd" strokeWidth="0.8" />
        <polygon points="348,64 366,74 366,88 348,78" fill="#1e3a8a" fillOpacity="0.85" />
        <polygon points="384,64 366,74 366,88 384,78" fill="#2563eb" fillOpacity="0.7" />
        <circle cx="408" cy="36" r="3" fill="#f79845" />
      </svg>
      <div className="relative z-10 flex h-full flex-col justify-center px-4">
        <div className="flex items-center gap-2">
          <span className="rounded-[2px] bg-[#0089ff] px-1.5 py-0.5 text-[10px] font-medium text-white">
            GIS 底座
          </span>
          <span className="text-[13px] font-medium text-white">
            影像 · 地形 · 3D Tiles · 矢量数据
          </span>
        </div>
        <p className="mt-1.5 text-[11px] text-[#b9cde2]">
          支持 WMTS / ArcGIS / 超图 / Cesium 影像地形及本地 3D Tiles 倾斜摄影接入
        </p>
      </div>
    </div>
  )
}

/** 山海鲸企业版/VIP 组件右上角皇冠角标（对应 `2e402660/city-builder/static/icon/business-icon.svg`）。 */
export function Twin3DBusinessBadgeOverlay() {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  return (
    <span
      aria-label="VIP"
      className="minPlan pointer-events-none absolute top-0 right-0 flex h-[30px] w-[36px] items-center justify-center"
    >
      <svg viewBox="0 0 40 40" fill="none" className="size-full" aria-hidden="true">
        <rect x="8" y="8" width="24" height="24" rx="12" fill="#996C31" fillOpacity="0.9" />
        <path
          d="M30 20C30 14.4772 25.5228 10 20 10C14.4772 10 10 14.4772 10 20C10 25.5228 14.4772 30 20 30C25.5228 30 30 25.5228 30 20Z"
          fill={`url(#biz-grad-${gradId})`}
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M20 10C14.4772 10 10 14.4772 10 20C10 25.5228 14.4772 30 20 30C25.5228 30 30 25.5228 30 20C30 14.4772 25.5228 10 20 10ZM13.3333 17.5L15.4167 25.8333H24.5833L26.6667 17.5L23.3333 19.5833L20 14.1667L16.6667 19.5833L13.3333 17.5Z"
          fill="#0D0D0D"
        />
        <path
          d="M17.5 21.6667L20 24.1667L22.5 21.6667"
          stroke="#FCFCFC"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <defs>
          <linearGradient
            id={`biz-grad-${gradId}`}
            x1="10"
            y1="8.95833"
            x2="30"
            y2="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0.289832" stopColor="#FFBE5C" />
            <stop offset="0.480508" stopColor="#C48D39" />
            <stop offset="0.737437" stopColor="#FFBA68" />
          </linearGradient>
        </defs>
      </svg>
    </span>
  )
}

/** 3D 资源库卡片缩略图：优先展示高清预置图（如动效 4x 超清 webp、全景天空 webp）并叠加 VIP 角标，否则渲染 90×90 矢量缩略图。 */
export function Twin3DCardThumb({ preset }: { preset: Twin3DPreset }) {
  const [failedThumb, setFailedThumb] = useState<string | null>(null)
  if (preset.thumbnailUrl && failedThumb !== preset.thumbnailUrl) {
    const isPlotting = preset.twinCategory === "marker"
    const isMap3d = preset.subCategory === "3D地图" || preset.nodeProps?.isMap3d === true
    return (
      <div
        className={
          isPlotting
            ? "relative size-full bg-[#22252b]"
            : isMap3d
              ? "relative size-full bg-[linear-gradient(180deg,#192b40_0%,#111e2d_58%,#0b131d_100%)]"
              : "relative size-full"
        }
      >
        <img
          src={preset.thumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedThumb(preset.thumbnailUrl ?? null)}
          className={
            isPlotting
              ? "size-full object-contain select-none"
              : isMap3d
                ? "size-full object-fill select-none"
                : "size-full object-cover select-none"
          }
        />
        {preset.nodeProps?.vipBadge === true && <Twin3DBusinessBadgeOverlay />}
      </div>
    )
  }
  return <Twin3DResourceThumbSvg preset={preset} />
}

/** 3D 编辑态资源库 90×90 方形缩略图（适配山海鲸实机深色方格卡片）。 */
export function Twin3DResourceThumbSvg({ preset }: { preset: Twin3DPreset }) {
  const uid = preset.id.replace(/[^a-zA-Z0-9_-]/g, "-")
  const accent = preset.accentColor ?? colorHex(preset.defaultColor)
  const shape = typeof preset.nodeProps?.shape === "string" ? preset.nodeProps.shape : ""
  const sub = preset.subCategory ?? ""

  if (preset.itemKind === "sky") {
    const isNight =
      preset.id.includes("4e8a3") || preset.id.includes("dc1fa") || preset.id.includes("2fc7d")
    const isSunset = preset.id.includes("3f8c9") || preset.id.includes("bb041")
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={`sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              stopColor={isNight ? "#0b1426" : isSunset ? "#3b3a5c" : "#2e65b8"}
            />
            <stop
              offset="62%"
              stopColor={isNight ? "#1c2d4a" : isSunset ? "#d97a54" : "#95c2ed"}
            />
            <stop
              offset="100%"
              stopColor={isNight ? "#242c3c" : isSunset ? "#454a5c" : "#d9e9f8"}
            />
          </linearGradient>
        </defs>
        <rect width="90" height="90" fill={`url(#sky-${uid})`} />
        {!isNight && (
          <circle
            cx={isSunset ? 45 : 54}
            cy={isSunset ? 54 : 30}
            r={isSunset ? 8 : 11}
            fill="#ffffff"
            fillOpacity={isSunset ? 0.65 : 0.88}
          />
        )}
        {isNight ? (
          <g fill="#ffffff" fillOpacity="0.8">
            <circle cx="18" cy="20" r="1" />
            <circle cx="36" cy="14" r="1.2" />
            <circle cx="62" cy="24" r="1" />
            <circle cx="74" cy="16" r="0.9" />
            <circle cx="28" cy="36" r="0.8" />
          </g>
        ) : (
          <g fill="#ffffff" fillOpacity="0.45">
            <ellipse cx="32" cy="40" rx="18" ry="6" />
            <ellipse cx="62" cy="48" rx="16" ry="5" />
          </g>
        )}
        <rect y="66" width="90" height="24" fill="#1b222c" fillOpacity="0.55" />
      </svg>
    )
  }

  if (preset.nodeKind === "panorama") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={`pano-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3570c4" />
            <stop offset="65%" stopColor="#a7cdf2" />
            <stop offset="100%" stopColor="#38414e" />
          </linearGradient>
        </defs>
        <rect width="90" height="90" fill={`url(#pano-${uid})`} />
        <circle cx="52" cy="28" r="10" fill="#ffffff" fillOpacity="0.85" />
        <path d="M0 64 Q45 58 90 64 L90 90 L0 90 Z" fill="#232934" fillOpacity="0.72" />
      </svg>
    )
  }

  if (preset.itemKind === "material") {
    const showVip = preset.nodeProps?.vipBadge === true
    if (preset.materialPreset?.kind === "aoRegion") {
      return (
        <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
          <defs>
            <radialGradient id={`ao-${uid}`} cx="50%" cy="50%" r="48%">
              <stop offset="0%" stopColor="#c7b59a" stopOpacity="0.85" />
              <stop offset="72%" stopColor="#6c5f4c" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#1c1d20" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="90" height="90" fill="#151619" />
          <circle cx="45" cy="45" r="34" fill={`url(#ao-${uid})`} stroke="#b8a58b" strokeOpacity="0.45" strokeWidth="1" />
          <rect
            x="29"
            y="30"
            width="32"
            height="30"
            fill="#d9cbb7"
            fillOpacity="0.35"
            stroke="#f5ede0"
            strokeDasharray="3 2"
            strokeWidth="1.2"
          />
          <rect x="37" y="38" width="16" height="14" fill="#d9cbb7" fillOpacity="0.75" />
          {showVip && <VipCrownBadgeSvg />}
        </svg>
      )
    }

    const isMetal = sub === "金属"
    const isGlass = sub === "玻璃"
    const isWaterMat = sub === "水" || preset.materialPreset?.kind === "water"
    const isDecal = sub === "贴花"
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`mat-${uid}`} cx="36%" cy="32%" r="64%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={isMetal ? 0.9 : 0.45} />
            <stop offset="42%" stopColor={accent} stopOpacity={isGlass ? 0.45 : 0.95} />
            <stop offset="100%" stopColor="#0f1216" stopOpacity="0.95" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#17191d" />
        {isDecal ? (
          <>
            <rect x="20" y="20" width="50" height="50" rx="4" fill="#25282e" stroke="#3b3f47" />
            <path d="M26 56 L40 32 L54 48 L64 36" fill="none" stroke={accent} strokeWidth="4" strokeLinecap="round" />
            <circle cx="34" cy="34" r="4" fill={accent} />
          </>
        ) : (
          <>
            <circle
              cx="45"
              cy="45"
              r="28"
              fill={`url(#mat-${uid})`}
              stroke="#ffffff"
              strokeOpacity={isGlass ? 0.45 : 0.18}
              strokeWidth="1.2"
            />
            {isWaterMat && (
              <path
                d="M23 47 Q34 41 45 47 T67 47"
                fill="none"
                stroke="#e0f2fe"
                strokeOpacity="0.65"
                strokeWidth="1.6"
              />
            )}
            {sub === "石材" && (
              <path
                d="M24 38 H66 M22 50 H68 M44 26 V38 M35 38 V50 M54 50 V63"
                stroke="#000000"
                strokeOpacity="0.22"
                strokeWidth="1.2"
              />
            )}
            {sub === "木材" && (
              <path
                d="M25 35 Q45 31 65 35 M22 45 Q45 49 68 45 M25 55 Q45 51 65 55"
                fill="none"
                stroke="#2c1b0e"
                strokeOpacity="0.35"
                strokeWidth="1.4"
              />
            )}
            <ellipse
              cx="36"
              cy="33"
              rx={isMetal ? 10 : 7}
              ry={isMetal ? 5 : 4}
              transform="rotate(-24 36 33)"
              fill="#ffffff"
              fillOpacity={isMetal ? 0.65 : 0.35}
            />
          </>
        )}
        {showVip && <VipCrownBadgeSvg />}
      </svg>
    )
  }

  if (preset.twinCategory === "effect") {
    return <Twin3DEffectThumbSvg preset={preset} uid={uid} />
  }

  if (preset.twinCategory === "scene") {
    return <Twin3DSceneThumbSvg preset={preset} uid={uid} />
  }

  if (preset.nodeKind === "particleSystem") {
    const isSmoke = preset.tertiaryTag === "烟雾"
    const isFire = preset.tertiaryTag === "火"
    const isWaterFx = preset.name.includes("喷泉") || preset.name.includes("水花")
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`fx-${uid}`} cx="50%" cy="54%" r="42%">
            <stop
              offset="0%"
              stopColor={isFire ? "#fef08a" : isWaterFx ? "#e0f2fe" : isSmoke ? "#f1f5f9" : accent}
              stopOpacity="0.95"
            />
            <stop
              offset="45%"
              stopColor={isFire ? "#f97316" : isWaterFx ? "#38bdf8" : isSmoke ? "#94a3b8" : accent}
              stopOpacity="0.6"
            />
            <stop offset="100%" stopColor="#18191c" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#18191c" />
        <ellipse cx="45" cy="50" rx="22" ry="26" fill={`url(#fx-${uid})`} />
        <circle cx="45" cy="40" r="10" fill={isFire ? "#fb923c" : accent} fillOpacity="0.35" />
        <circle cx="40" cy="30" r="4" fill="#ffffff" fillOpacity="0.35" />
        <circle cx="51" cy="26" r="2.5" fill="#ffffff" fillOpacity="0.45" />
      </svg>
    )
  }

  if (preset.itemKind === "camera") {
    const isThirdPerson = preset.cameraPreset?.kind === "thirdPerson"
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#17191d" />
        {isThirdPerson ? (
          <>
            <circle cx="45" cy="30" r="9" fill={accent} fillOpacity="0.85" />
            <path d="M29 66 C29 50 61 50 61 66 Z" fill={accent} fillOpacity="0.5" stroke={accent} strokeWidth="1.4" />
            <ellipse cx="45" cy="70" rx="22" ry="5" fill="none" stroke={accent} strokeOpacity="0.45" strokeDasharray="3 2" />
          </>
        ) : (
          <>
            <rect x="20" y="31" width="32" height="26" rx="4" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.6" />
            <polygon points="52,38 70,29 70,59 52,50" fill={accent} fillOpacity="0.48" stroke={accent} strokeWidth="1.4" />
            <circle cx="33" cy="44" r="5" fill={accent} />
          </>
        )}
      </svg>
    )
  }

  if (preset.nodeKind === "pointLight" || preset.nodeKind === "spotLight") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`lit-${uid}`} cx="50%" cy="38%" r="45%">
            <stop offset="0%" stopColor="#fff7d6" stopOpacity="0.95" />
            <stop offset="55%" stopColor={accent} stopOpacity="0.4" />
            <stop offset="100%" stopColor="#17191d" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#17191d" />
        <circle cx="45" cy="34" r="28" fill={`url(#lit-${uid})`} />
        {preset.nodeKind === "spotLight" && (
          <polygon points="39,34 51,34 68,72 22,72" fill={accent} fillOpacity="0.24" />
        )}
        <circle cx="45" cy="34" r="7" fill="#fff3c4" stroke={accent} strokeWidth="1.6" />
      </svg>
    )
  }

  if (preset.nodeKind === "parametricLine") {
    const dashed = preset.nodeProps?.lineType === "dashed"
    const segments = preset.nodeProps?.lineType === "segments"
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#17191d" />
        {segments ? (
          <g stroke={accent} strokeWidth="2.6" strokeLinecap="round">
            <line x1="16" y1="62" x2="38" y2="34" />
            <line x1="42" y1="54" x2="72" y2="28" />
          </g>
        ) : (
          <polyline
            points="16,62 38,32 54,54 74,26"
            fill="none"
            stroke={accent}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dashed ? "5 4" : undefined}
          />
        )}
        <circle cx="16" cy="62" r="3" fill="#ffffff" />
        <circle cx="74" cy="26" r="3" fill="#ffffff" />
      </svg>
    )
  }

  if (shape === "sphere") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#17191d" />
        <circle cx="45" cy="45" r="24" fill={accent} fillOpacity="0.34" stroke={accent} strokeWidth="1.6" />
        <ellipse cx="45" cy="45" rx="24" ry="8" fill="none" stroke={accent} strokeWidth="1.1" strokeDasharray="3 2" />
      </svg>
    )
  }

  if (shape === "plane" || shape === "polygonPlane" || shape === "curvedPatch") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#17191d" />
        <polygon points="45,24 76,45 45,66 14,45" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.5" />
        <line x1="29.5" y1="34.5" x2="60.5" y2="55.5" stroke={accent} strokeOpacity="0.55" strokeWidth="1" />
        <line x1="60.5" y1="34.5" x2="29.5" y2="55.5" stroke={accent} strokeOpacity="0.55" strokeWidth="1" />
      </svg>
    )
  }

  if (shape === "cylinder" || shape === "cone") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#17191d" />
        {shape === "cone" ? (
          <polygon points="45,18 68,66 22,66" fill={accent} fillOpacity="0.34" stroke={accent} strokeWidth="1.5" />
        ) : (
          <>
            <ellipse cx="45" cy="24" rx="20" ry="7" fill={accent} fillOpacity="0.4" stroke={accent} strokeWidth="1.4" />
            <path d="M25 24 V63 A20 7 0 0 0 65 63 V24" fill={accent} fillOpacity="0.24" stroke={accent} strokeWidth="1.4" />
          </>
        )}
      </svg>
    )
  }

  if (
    preset.nodeKind === "gisImagery" ||
    preset.nodeKind === "gisTerrain" ||
    preset.nodeKind === "tiles3d" ||
    preset.nodeKind === "gisVector"
  ) {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#131c28" />
        <polygon points="45,22 76,40 45,58 14,40" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.3" />
        <path d="M22 46 L40 34 L54 44 L68 38" fill="none" stroke="#93c5fd" strokeWidth="1.6" />
        <circle cx="45" cy="36" r="4" fill="#f79845" />
      </svg>
    )
  }

  if (preset.twinCategory === "terrain") {
    return <Twin3DSurfaceThumbSvg preset={preset} uid={uid} />
  }

  if (preset.twinCategory === "marker") {
    const showVip = preset.nodeProps?.vipBadge === true
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#22252b" />
        {sub === "飞线" && (
          <>
            <path d="M18 62 Q45 18 72 58" fill="none" stroke="#38bdf8" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="18" cy="62" r="4" fill="#38bdf8" />
            <circle cx="72" cy="58" r="4" fill="#f79845" />
          </>
        )}
        {sub === "电子围栏" && (
          <>
            <polygon points="45,20 72,34 64,66 26,66 18,34" fill={accent} fillOpacity="0.22" stroke="#38bdf8" strokeWidth="1.6" />
            <polygon points="45,32 62,40 57,58 33,58 28,40" fill="none" stroke="#7dd3fc" strokeWidth="1.1" strokeDasharray="3 2" />
          </>
        )}
        {sub === "管道" && (
          <>
            <path d="M16 58 L38 58 L52 34 L74 34" fill="none" stroke={accent} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M16 58 L38 58 L52 34 L74 34" fill="none" stroke="#e2e8f0" strokeOpacity="0.5" strokeWidth="1.5" />
          </>
        )}
        {sub === "流光" && (
          <>
            <path d="M16 56 Q38 22 52 50 T74 30" fill="none" stroke="#38bdf8" strokeWidth="4" strokeLinecap="round" />
            <path d="M38 35 Q50 38 64 38" fill="none" stroke="#f8fafc" strokeWidth="2" strokeLinecap="round" />
          </>
        )}
        {sub === "多边形" && (
          <polygon points="45,20 71,36 62,67 28,67 19,36" fill={accent} fillOpacity="0.4" stroke="#bae6fd" strokeWidth="1.8" />
        )}
        {sub === "热力图" && (
          <>
            <circle cx="38" cy="48" r="22" fill="#ef4444" fillOpacity="0.35" />
            <circle cx="48" cy="42" r="14" fill="#f59e0b" fillOpacity="0.45" />
            <circle cx="48" cy="42" r="7" fill="#fef08a" fillOpacity="0.7" />
          </>
        )}
        {sub === "视频融合" && (
          <>
            <polygon points="24,36 66,22 66,68 24,54" fill="#38bdf8" fillOpacity="0.32" stroke="#7dd3fc" strokeWidth="1.5" />
            <circle cx="24" cy="45" r="5" fill="#f79845" />
          </>
        )}
        {sub === "军事标绘" && (
          <path d="M18 64 Q36 52 56 34 L50 28 L72 22 L66 44 L60 38 Q42 58 24 68 Z" fill="#ef4444" fillOpacity="0.55" stroke="#ef4444" strokeWidth="1.6" />
        )}
        {(sub === "标记" ||
          (sub !== "飞线" &&
            sub !== "电子围栏" &&
            sub !== "管道" &&
            sub !== "流光" &&
            sub !== "多边形" &&
            sub !== "热力图" &&
            sub !== "视频融合" &&
            sub !== "军事标绘")) && (
          <>
            <path d="M45 18 C34 18 27 26 27 36 C27 49 45 68 45 68 C45 68 63 49 63 36 C63 26 56 18 45 18 Z" fill="#38bdf8" fillOpacity="0.45" stroke="#7dd3fc" strokeWidth="1.6" />
            <circle cx="45" cy="36" r="6" fill="#f8fafc" />
          </>
        )}
        {showVip && <VipCrownBadgeSvg />}
      </svg>
    )
  }

  if (
    preset.nodeKind === "water" ||
    preset.nodeKind === "shallowWater" ||
    preset.nodeKind === "terrain" ||
    preset.nodeKind === "vegetationBrush" ||
    preset.nodeKind === "materialBrush"
  ) {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#151b22" />
        <polygon points="45,26 76,45 45,64 14,45" fill={accent} fillOpacity="0.36" stroke={accent} strokeWidth="1.4" />
        <path d="M24 46 Q35 39 46 46 T66 46" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1.5" />
      </svg>
    )
  }

  if (
    preset.nodeKind === "marker" ||
    preset.nodeKind === "flyline" ||
    preset.nodeKind === "fence" ||
    preset.nodeKind === "pipeline" ||
    preset.nodeKind === "streamer" ||
    preset.nodeKind === "polygon" ||
    preset.nodeKind === "heatmap" ||
    preset.nodeKind === "videoFusion" ||
    preset.nodeKind === "militaryPlot"
  ) {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#151820" />
        {preset.nodeKind === "marker" && (
          <>
            <path
              d="M45 20 C35 20 27 28 27 38 C27 52 45 69 45 69 C45 69 63 52 63 38 C63 28 55 20 45 20 Z"
              fill={accent}
              fillOpacity="0.82"
            />
            <circle cx="45" cy="37" r="7" fill="#ffffff" />
          </>
        )}
        {preset.nodeKind === "flyline" && (
          <>
            <path d="M18 62 Q45 18 72 62" fill="none" stroke={accent} strokeWidth="3" strokeLinecap="round" />
            <circle cx="18" cy="62" r="4" fill="#ffffff" />
            <circle cx="72" cy="62" r="4" fill={accent} />
          </>
        )}
        {preset.nodeKind === "fence" && (
          <>
            <polygon points="22,60 22,34 45,24 68,34 68,60 45,70" fill={accent} fillOpacity="0.22" stroke={accent} strokeWidth="1.8" />
            <line x1="45" y1="24" x2="45" y2="70" stroke={accent} strokeOpacity="0.6" />
          </>
        )}
        {(preset.nodeKind === "pipeline" || preset.nodeKind === "streamer") && (
          <path d="M16 58 H40 V34 H74" fill="none" stroke={accent} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {(preset.nodeKind === "polygon" || preset.nodeKind === "militaryPlot") && (
          <polygon points="20,58 36,26 70,36 58,66" fill={accent} fillOpacity="0.34" stroke={accent} strokeWidth="2" />
        )}
        {preset.nodeKind === "heatmap" && (
          <>
            <circle cx="45" cy="46" r="24" fill={accent} fillOpacity="0.28" />
            <circle cx="45" cy="46" r="14" fill="#facc15" fillOpacity="0.5" />
            <circle cx="45" cy="46" r="6" fill="#ef4444" fillOpacity="0.85" />
          </>
        )}
        {preset.nodeKind === "videoFusion" && (
          <>
            <rect x="20" y="28" width="50" height="34" rx="3" fill={accent} fillOpacity="0.25" stroke={accent} strokeWidth="1.6" />
            <polygon points="40,37 54,45 40,53" fill="#ffffff" />
          </>
        )}
      </svg>
    )
  }

  if (sub === "3D地图" || preset.nodeProps?.isMap3d === true) {
    const isTech = preset.tertiaryTag === "科技风" || preset.nodeProps?.map3dStyle === "tech"
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={`map3d-bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#192b40" />
            <stop offset="58%" stopColor="#111e2d" />
            <stop offset="100%" stopColor="#0b131d" />
          </linearGradient>
        </defs>
        <rect width="90" height="90" fill={`url(#map3d-bg-${uid})`} />
        <polygon
          points="20,50 32,32 52,27 72,38 66,57 44,65 24,58"
          fill={isTech ? "#293d5c" : "#3a5038"}
        />
        <polygon
          points="20,46 32,28 52,23 72,34 66,53 44,61 24,54"
          fill={isTech ? "#49638d" : "#5a7c50"}
          stroke={isTech ? "#8bb4f8" : "#95b583"}
          strokeWidth="0.9"
        />
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
      <rect width="90" height="90" fill="#17191d" />
      <polygon points="45,18 70,31 45,44 20,31" fill={accent} fillOpacity="0.5" stroke={accent} strokeWidth="1.3" />
      <polygon points="20,31 45,44 45,70 20,57" fill={accent} fillOpacity="0.32" stroke={accent} strokeWidth="1.3" />
      <polygon points="70,31 45,44 45,70 70,57" fill={accent} fillOpacity="0.2" stroke={accent} strokeWidth="1.3" />
      {preset.nodeProps?.vipBadge === true && <VipCrownBadgeSvg />}
    </svg>
  )
}

/** 山海鲸 地表 VIP 企业组件右上角金色皇冠角标。 */
export function VipCrownBadgeSvg() {
  return (
    <g aria-label="VIP">
      <circle cx="77" cy="13" r="8" fill="#1d1914" stroke="#d99226" strokeWidth="1.1" />
      <path
        d="M72.4 15.8 L73.2 10.6 L75.3 12.9 L77 9.8 L78.7 12.9 L80.8 10.6 L81.6 15.8 Z"
        fill="#f5a623"
      />
    </g>
  )
}

function SurfaceDiscFrame({
  uid,
  children,
}: {
  uid: string
  children: ReactNode
}) {
  return (
    <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
      <defs>
        <clipPath id={`surface-clip-${uid}`}>
          <circle cx="45" cy="46" r="32" />
        </clipPath>
      </defs>
      <rect width="90" height="90" fill="#161b22" />
      <g clipPath={`url(#surface-clip-${uid})`}>{children}</g>
      <circle
        cx="45"
        cy="46"
        r="32"
        fill="none"
        stroke="#cdd8e4"
        strokeOpacity="0.72"
        strokeWidth="1.2"
      />
      <VipCrownBadgeSvg />
    </svg>
  )
}

/** 山海鲸 3D「地表」分类 7 项组件 1:1 缩略图 + VIP 皇冠徽章。 */
export function Twin3DSurfaceThumbSvg({
  preset,
  uid,
}: {
  preset: Twin3DPreset
  uid: string
}) {
  if (preset.id === "3d-procedural-terrain") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <defs>
          <linearGradient id={`terrain-grad-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#6ea04c" />
            <stop offset="55%" stopColor="#46723e" />
            <stop offset="100%" stopColor="#5e4733" />
          </linearGradient>
        </defs>
        <rect x="10" y="12" width="70" height="70" fill="#1e2a38" />
        <path
          d="M12 62 L26 42 L38 48 L48 28 L61 40 L78 56 L78 82 L12 82 Z"
          fill={`url(#terrain-grad-${uid})`}
          stroke="#9cc47a"
          strokeOpacity="0.65"
          strokeWidth="1.2"
        />
        <path
          d="M18 58 Q33 48 47 52 T74 58"
          fill="none"
          stroke="#d9f2b8"
          strokeOpacity="0.55"
          strokeWidth="1"
        />
        <path
          d="M24 65 Q41 56 57 61 T68 66"
          fill="none"
          stroke="#c8b08a"
          strokeOpacity="0.6"
          strokeWidth="1"
        />
      </SurfaceDiscFrame>
    )
  }

  if (preset.id === "3d-water-ocean") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <rect x="10" y="12" width="70" height="70" fill="#0b3556" />
        <rect x="10" y="12" width="70" height="24" fill="#145882" fillOpacity="0.7" />
        <ellipse cx="56" cy="28" rx="14" ry="5" fill="#bae6fd" fillOpacity="0.38" />
        <path d="M12 42 Q28 36 44 42 T78 42" fill="none" stroke="#67e8f9" strokeOpacity="0.7" strokeWidth="1.5" />
        <path d="M12 52 Q30 46 48 52 T78 52" fill="none" stroke="#38bdf8" strokeOpacity="0.8" strokeWidth="1.6" />
        <path d="M12 62 Q28 57 46 62 T78 62" fill="none" stroke="#e0f2fe" strokeOpacity="0.55" strokeWidth="1.3" />
      </SurfaceDiscFrame>
    )
  }

  if (preset.id === "3d-water-lake") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <rect x="10" y="12" width="70" height="70" fill="#174c63" />
        <path d="M12 16 Q32 32 16 54 L10 54 L10 16 Z" fill="#3f5d42" />
        <path d="M62 18 Q76 34 72 52 L80 52 L80 18 Z" fill="#4b6848" />
        <ellipse cx="46" cy="50" rx="22" ry="12" fill="#2297b8" fillOpacity="0.55" />
        <path d="M24 50 Q38 45 52 50 T68 50" fill="none" stroke="#bae6fd" strokeOpacity="0.75" strokeWidth="1.3" />
        <path d="M28 58 Q43 54 60 58" fill="none" stroke="#e0f2fe" strokeOpacity="0.55" strokeWidth="1.1" />
      </SurfaceDiscFrame>
    )
  }

  if (preset.id === "3d-water-pool") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <rect x="10" y="12" width="70" height="70" fill="#0891b2" />
        <rect x="20" y="24" width="50" height="44" rx="4" fill="#22d3ee" fillOpacity="0.45" stroke="#cffafe" strokeWidth="1.6" />
        <line x1="20" y1="36" x2="70" y2="36" stroke="#a5f3fc" strokeOpacity="0.4" strokeWidth="0.9" />
        <line x1="20" y1="48" x2="70" y2="48" stroke="#a5f3fc" strokeOpacity="0.4" strokeWidth="0.9" />
        <line x1="20" y1="60" x2="70" y2="60" stroke="#a5f3fc" strokeOpacity="0.4" strokeWidth="0.9" />
        <line x1="36" y1="24" x2="36" y2="68" stroke="#a5f3fc" strokeOpacity="0.4" strokeWidth="0.9" />
        <line x1="54" y1="24" x2="54" y2="68" stroke="#a5f3fc" strokeOpacity="0.4" strokeWidth="0.9" />
        <path d="M26 42 Q38 37 50 42 T64 42" fill="none" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="1.4" />
      </SurfaceDiscFrame>
    )
  }

  if (preset.id === "3d-water-river") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <rect x="10" y="12" width="70" height="70" fill="#2e3f32" />
        <path
          d="M22 14 C16 32, 66 42, 60 78"
          fill="none"
          stroke="#94a3b8"
          strokeOpacity="0.5"
          strokeWidth="22"
          strokeLinecap="round"
        />
        <path
          d="M22 14 C16 32, 66 42, 60 78"
          fill="none"
          stroke="#1d8db8"
          strokeWidth="17"
          strokeLinecap="round"
        />
        <path
          d="M22 18 C17 34, 65 44, 60 74"
          fill="none"
          stroke="#e0f2fe"
          strokeOpacity="0.7"
          strokeWidth="1.5"
          strokeDasharray="4 4"
        />
      </SurfaceDiscFrame>
    )
  }

  if (preset.id === "3d-shallow-water") {
    return (
      <SurfaceDiscFrame uid={uid}>
        <rect x="10" y="12" width="70" height="70" fill="#0d3b52" />
        <circle cx="45" cy="48" r="24" fill="#0ea5e9" fillOpacity="0.22" stroke="#38bdf8" strokeWidth="1.2" />
        <circle cx="45" cy="48" r="16" fill="#06b6d4" fillOpacity="0.28" stroke="#67e8f9" strokeWidth="1.3" />
        <circle cx="45" cy="48" r="8" fill="#22d3ee" fillOpacity="0.48" stroke="#ecfeff" strokeWidth="1.2" />
        <path d="M45 27 C49 33, 50 37, 45 40 C40 37, 41 33, 45 27 Z" fill="#f59e0b" stroke="#fef3c7" strokeWidth="0.9" />
      </SurfaceDiscFrame>
    )
  }

  return (
    <SurfaceDiscFrame uid={uid}>
      <rect x="10" y="12" width="70" height="36" fill="#4f7c3c" />
      <rect x="10" y="44" width="70" height="36" fill="#176a8c" />
      <path d="M12 45 Q30 39 46 46 T78 44 L78 52 L12 52 Z" fill="#93c5fd" fillOpacity="0.35" />
      <path d="M31 58 L54 32 L59 37 L36 63 Z" fill="#f59e0b" stroke="#fff7ed" strokeWidth="0.9" />
      <path d="M26 63 C28 57, 32 57, 36 62 C32 66, 28 66, 26 63 Z" fill="#38bdf8" />
    </SurfaceDiscFrame>
  )
}

/** 山海鲸 3D「动效」分类 27 项组件 1:1 缩略图（动画 4 + 粒子 18 + 约束 5 VIP）。 */
export function Twin3DEffectThumbSvg({
  preset,
  uid,
}: {
  preset: Twin3DPreset
  uid: string
}) {
  const showVip = preset.nodeProps?.vipBadge === true

  // ── 动画 (4) ──
  if (preset.id === "3d-fx-path-animation") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#141b24" />
        <path d="M14 64 L32 32 L58 58 L74 24" fill="none" stroke="#334155" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M14 64 L32 32 L46 46" fill="none" stroke="#22c55e" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M46 46 L58 58 L74 24" fill="none" stroke="#38bdf8" strokeWidth="3" strokeDasharray="4 3" strokeLinecap="round" />
        <circle cx="14" cy="64" r="3.5" fill="#86efac" />
        <circle cx="32" cy="32" r="3.5" fill="#86efac" />
        <circle cx="58" cy="58" r="3.5" fill="#7dd3fc" />
        <circle cx="74" cy="24" r="3.5" fill="#7dd3fc" />
        <polygon points="46,38 53,48 46,45 39,48" fill="#fbbf24" stroke="#fffbeb" strokeWidth="0.9" />
      </svg>
    )
  }

  if (preset.id === "3d-fx-layer-animation") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#151b24" />
        <polygon points="45,54 70,63 45,73 20,63" fill="#1e3a5f" stroke="#60a5fa" strokeWidth="1.2" />
        <polygon points="45,38 70,47 45,57 20,47" fill="#2563eb" fillOpacity="0.55" stroke="#93c5fd" strokeWidth="1.2" />
        <polygon points="51,20 76,29 51,39 26,29" fill="#38bdf8" fillOpacity="0.6" stroke="#e0f2fe" strokeWidth="1.3" />
        <path d="M14 50 V26 M11 30 L14 25 L17 30" fill="none" stroke="#f79845" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }

  if (preset.id === "3d-fx-explode-animation") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#19161b" />
        <polygon points="45,36 55,42 45,48 35,42" fill="#f97316" fillOpacity="0.8" />
        <polygon points="22,22 33,26 29,36 18,32" fill="#fb923c" fillOpacity="0.7" stroke="#fed7aa" strokeWidth="1" />
        <polygon points="64,20 75,26 68,36 58,28" fill="#fbbf24" fillOpacity="0.7" stroke="#fef3c7" strokeWidth="1" />
        <polygon points="18,60 30,56 32,68 20,72" fill="#f59e0b" fillOpacity="0.65" stroke="#fde68a" strokeWidth="1" />
        <polygon points="60,56 72,62 66,73 56,66" fill="#ea580c" fillOpacity="0.7" stroke="#fdba74" strokeWidth="1" />
        <g stroke="#fbbf24" strokeOpacity="0.65" strokeWidth="1.2" strokeDasharray="2 2">
          <line x1="40" y1="40" x2="29" y2="30" />
          <line x1="50" y1="40" x2="62" y2="29" />
          <line x1="40" y1="47" x2="28" y2="60" />
          <line x1="50" y1="47" x2="61" y2="60" />
        </g>
      </svg>
    )
  }

  if (preset.id === "3d-fx-carousel-animation") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#161622" />
        <ellipse cx="45" cy="52" rx="28" ry="12" fill="none" stroke="#6366f1" strokeOpacity="0.55" strokeDasharray="4 3" strokeWidth="1.4" />
        <rect x="16" y="42" width="14" height="16" rx="2" fill="#4f46e5" fillOpacity="0.45" stroke="#818cf8" strokeWidth="1" />
        <rect x="60" y="42" width="14" height="16" rx="2" fill="#4f46e5" fillOpacity="0.45" stroke="#818cf8" strokeWidth="1" />
        <rect x="36" y="25" width="18" height="22" rx="2.5" fill="#8b5cf6" fillOpacity="0.78" stroke="#e9d5ff" strokeWidth="1.3" />
        <path d="M35 68 A14 8 0 0 0 55 68" fill="none" stroke="#f79845" strokeWidth="1.6" strokeLinecap="round" />
        <polygon points="56,66 59,70 53,70" fill="#f79845" />
      </svg>
    )
  }

  // ── 粒子 (18 distinct visuals) ──
  if (preset.nodeKind === "particleSystem") {
    const startHex = typeof preset.nodeProps?.colorStart === "string" ? preset.nodeProps.colorStart : "#fbbf24"
    const endHex = typeof preset.nodeProps?.colorEnd === "string" ? preset.nodeProps.colorEnd : "#ef4444"
    const idKey = preset.id
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`p-glow-${uid}`} cx="50%" cy="54%" r="44%">
            <stop offset="0%" stopColor={startHex} stopOpacity="0.95" />
            <stop offset="52%" stopColor={endHex} stopOpacity="0.62" />
            <stop offset="100%" stopColor="#14161a" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#14161a" />
        {idKey === "3d-fx-particle-dust-wake" && (
          <>
            <path d="M18 68 Q34 56 48 48 T74 30" fill="none" stroke="#d6b496" strokeOpacity="0.4" strokeWidth="16" strokeLinecap="round" />
            <circle cx="24" cy="64" r="10" fill="#d6b496" fillOpacity="0.45" />
            <circle cx="42" cy="52" r="12" fill="#bfa084" fillOpacity="0.38" />
            <circle cx="62" cy="39" r="9" fill="#926c4c" fillOpacity="0.3" />
          </>
        )}
        {idKey === "3d-fx-particle-launch-wake" && (
          <>
            <polygon points="34,74 56,74 48,22 42,22" fill={`url(#p-glow-${uid})`} />
            <ellipse cx="45" cy="70" rx="24" ry="8" fill="#e2e8f0" fillOpacity="0.52" />
            <line x1="45" y1="18" x2="45" y2="66" stroke="#ffffff" strokeWidth="2.5" strokeDasharray="5 3" />
          </>
        )}
        {idKey === "3d-fx-particle-spread-flame" && (
          <>
            <ellipse cx="45" cy="56" rx="28" ry="20" fill={`url(#p-glow-${uid})`} />
            <path d="M26 64 C28 40 40 34 45 20 C52 34 64 42 64 64 Z" fill="#f97316" fillOpacity="0.72" />
            <path d="M34 64 C36 48 42 40 45 30 C50 40 54 48 56 64 Z" fill="#fef08a" fillOpacity="0.88" />
          </>
        )}
        {idKey === "3d-fx-particle-chem-blast" && (
          <>
            <circle cx="45" cy="48" r="30" fill={`url(#p-glow-${uid})`} />
            <polygon points="45,16 52,36 74,34 57,49 69,68 48,57 34,72 35,52 16,45 35,38" fill="#fb923c" fillOpacity="0.8" />
            <circle cx="45" cy="47" r="10" fill="#fef9c3" />
          </>
        )}
        {idKey === "3d-fx-particle-burn-smoke" && (
          <>
            <circle cx="45" cy="58" r="14" fill="#4b5563" fillOpacity="0.8" />
            <circle cx="38" cy="42" r="15" fill="#374151" fillOpacity="0.75" />
            <circle cx="52" cy="30" r="13" fill="#6b7280" fillOpacity="0.65" />
            <path d="M39 70 C41 60 44 58 46 50 C49 58 51 62 52 70 Z" fill="#f97316" fillOpacity="0.85" />
          </>
        )}
        {idKey === "3d-fx-particle-incandescent" && (
          <>
            <circle cx="45" cy="46" r="24" fill={`url(#p-glow-${uid})`} />
            <circle cx="45" cy="46" r="9" fill="#ffffff" />
            <g stroke="#fed7aa" strokeWidth="1.6" strokeLinecap="round">
              <line x1="45" y1="22" x2="45" y2="31" />
              <line x1="45" y1="61" x2="45" y2="70" />
              <line x1="21" y1="46" x2="30" y2="46" />
              <line x1="60" y1="46" x2="69" y2="46" />
              <line x1="28" y1="29" x2="34" y2="35" />
              <line x1="56" y1="57" x2="62" y2="63" />
            </g>
          </>
        )}
        {idKey === "3d-fx-particle-flame" && (
          <>
            <ellipse cx="45" cy="52" rx="22" ry="26" fill={`url(#p-glow-${uid})`} />
            <path d="M45 18 C57 34 62 48 56 64 C52 70 38 70 34 64 C28 48 34 34 45 18 Z" fill="#ef4444" fillOpacity="0.86" />
            <path d="M45 30 C52 42 54 52 50 63 C47 67 43 67 40 63 C36 52 39 42 45 30 Z" fill="#fde047" />
          </>
        )}
        {idKey === "3d-fx-particle-smoke" && (
          <>
            <circle cx="34" cy="58" r="13" fill="#94a3b8" fillOpacity="0.55" />
            <circle cx="52" cy="55" r="15" fill="#cbd5e1" fillOpacity="0.52" />
            <circle cx="44" cy="39" r="16" fill="#e2e8f0" fillOpacity="0.45" />
            <circle cx="37" cy="25" r="11" fill="#94a3b8" fillOpacity="0.32" />
          </>
        )}
        {idKey === "3d-fx-particle-fireworks" && (
          <>
            <circle cx="45" cy="40" r="26" fill={`url(#p-glow-${uid})`} />
            <g stroke="#fde047" strokeWidth="1.6" strokeLinecap="round">
              <line x1="45" y1="40" x2="45" y2="16" />
              <line x1="45" y1="40" x2="66" y2="26" />
              <line x1="45" y1="40" x2="70" y2="48" />
              <line x1="45" y1="40" x2="58" y2="66" />
              <line x1="45" y1="40" x2="31" y2="66" />
              <line x1="45" y1="40" x2="20" y2="48" />
              <line x1="45" y1="40" x2="24" y2="26" />
            </g>
            <circle cx="45" cy="16" r="2.2" fill="#f43f5e" />
            <circle cx="66" cy="26" r="2.2" fill="#f43f5e" />
            <circle cx="24" cy="26" r="2.2" fill="#38bdf8" />
            <circle cx="58" cy="66" r="2.2" fill="#a855f7" />
          </>
        )}
        {idKey === "3d-fx-particle-fireworks-perf" && (
          <>
            <circle cx="45" cy="42" r="22" fill={`url(#p-glow-${uid})`} />
            <g fill="#38bdf8">
              <circle cx="45" cy="20" r="2.5" />
              <circle cx="63" cy="30" r="2.2" />
              <circle cx="65" cy="50" r="2.2" />
              <circle cx="45" cy="64" r="2.5" />
              <circle cx="25" cy="50" r="2.2" />
              <circle cx="27" cy="30" r="2.2" />
            </g>
            <circle cx="45" cy="42" r="5" fill="#f472b6" />
          </>
        )}
        {idKey === "3d-fx-particle-white-smoke" && (
          <>
            <ellipse cx="45" cy="58" rx="18" ry="11" fill="#f8fafc" fillOpacity="0.65" />
            <ellipse cx="42" cy="43" rx="15" ry="12" fill="#f1f5f9" fillOpacity="0.58" />
            <ellipse cx="50" cy="28" rx="12" ry="10" fill="#e2e8f0" fillOpacity="0.45" />
          </>
        )}
        {idKey === "3d-fx-particle-forest-smoke" && (
          <>
            <path d="M16 68 L28 42 L38 68 Z M54 68 L64 46 L74 68 Z" fill="#2d4a36" />
            <ellipse cx="45" cy="52" rx="30" ry="10" fill="#cbd5e1" fillOpacity="0.45" />
            <ellipse cx="45" cy="40" rx="22" ry="8" fill="#e2e8f0" fillOpacity="0.35" />
          </>
        )}
        {idKey === "3d-fx-particle-jet-flame" && (
          <>
            <polygon points="36,72 54,72 47,16 43,16" fill={`url(#p-glow-${uid})`} />
            <polygon points="40,70 50,70 46,24 44,24" fill="#fb923c" fillOpacity="0.9" />
            <polygon points="43,70 47,70 45.5,38 44.5,38" fill="#e0f2fe" />
          </>
        )}
        {idKey === "3d-fx-particle-fountain" && (
          <>
            <ellipse cx="45" cy="70" rx="26" ry="6" fill="#0284c7" fillOpacity="0.45" stroke="#7dd3fc" strokeWidth="1" />
            <path d="M45 68 Q34 26 20 66 M45 68 Q45 20 45 64 M45 68 Q56 26 70 66" fill="none" stroke="#bae6fd" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="45" cy="24" r="3" fill="#ffffff" />
          </>
        )}
        {idKey === "3d-fx-particle-volcano" && (
          <>
            <polygon points="16,74 36,44 54,44 74,74" fill="#451a03" stroke="#78350f" strokeWidth="1.2" />
            <path d="M45 44 C35 28 24 26 18 36 M45 44 C45 22 45 18 45 14 M45 44 C55 28 66 26 72 36" fill="none" stroke="#f97316" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="45" cy="36" r="10" fill="#fbbf24" fillOpacity="0.7" />
          </>
        )}
        {idKey === "3d-fx-particle-splash" && (
          <>
            <path d="M16 64 Q45 58 74 64" fill="none" stroke="#38bdf8" strokeWidth="2.4" />
            <path d="M45 60 L28 36 M45 60 L45 26 M45 60 L62 36 M45 60 L20 48 M45 60 L70 48" fill="none" stroke="#bae6fd" strokeWidth="2" strokeLinecap="round" />
            <circle cx="28" cy="35" r="2.2" fill="#ffffff" />
            <circle cx="45" cy="25" r="2.5" fill="#ffffff" />
            <circle cx="62" cy="35" r="2.2" fill="#ffffff" />
          </>
        )}
        {idKey === "3d-fx-particle-sonic-boom" && (
          <>
            <circle cx="45" cy="45" r="26" fill="none" stroke="#60a5fa" strokeOpacity="0.55" strokeWidth="2.4" />
            <circle cx="45" cy="45" r="17" fill="none" stroke="#93c5fd" strokeOpacity="0.8" strokeWidth="2" strokeDasharray="6 3" />
            <circle cx="45" cy="45" r="7" fill="#e0f2fe" />
          </>
        )}
        {idKey === "3d-fx-particle-launchpad" && (
          <>
            <rect x="22" y="64" width="46" height="8" rx="1.5" fill="#374151" stroke="#6b7280" strokeWidth="1" />
            <ellipse cx="45" cy="58" rx="28" ry="12" fill="#cbd5e1" fillOpacity="0.55" />
            <polygon points="41,56 49,56 47,20 43,20" fill="#fde68a" fillOpacity="0.9" />
            <circle cx="24" cy="58" r="8" fill="#9ca3af" fillOpacity="0.55" />
            <circle cx="66" cy="58" r="8" fill="#9ca3af" fillOpacity="0.55" />
          </>
        )}
      </svg>
    )
  }

  // ── 约束 (5 VIP) ──
  const cType = typeof preset.nodeProps?.constraintType === "string" ? preset.nodeProps.constraintType : "hinge"
  return (
    <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
      <rect width="90" height="90" fill="#141821" />
      {cType === "hinge" && (
        <>
          <rect x="20" y="24" width="22" height="42" rx="3" fill="#2563eb" fillOpacity="0.45" stroke="#60a5fa" strokeWidth="1.5" />
          <rect x="48" y="24" width="22" height="42" rx="3" fill="#0284c7" fillOpacity="0.35" stroke="#7dd3fc" strokeWidth="1.5" />
          <rect x="41" y="18" width="8" height="54" rx="4" fill="#f59e0b" stroke="#fef3c7" strokeWidth="1.1" />
          <path d="M55 20 A16 16 0 0 1 68 33" fill="none" stroke="#fbbf24" strokeWidth="1.5" strokeDasharray="3 2" />
        </>
      )}
      {cType === "ballAndSocket" && (
        <>
          <path d="M22 46 A23 23 0 0 1 68 46" fill="none" stroke="#60a5fa" strokeWidth="4" strokeLinecap="round" />
          <circle cx="45" cy="46" r="13" fill="#f59e0b" fillOpacity="0.8" stroke="#fef3c7" strokeWidth="1.4" />
          <line x1="45" y1="59" x2="45" y2="75" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" />
        </>
      )}
      {cType === "distance" && (
        <>
          <circle cx="24" cy="58" r="9" fill="#38bdf8" fillOpacity="0.6" stroke="#bae6fd" strokeWidth="1.4" />
          <circle cx="66" cy="32" r="9" fill="#38bdf8" fillOpacity="0.6" stroke="#bae6fd" strokeWidth="1.4" />
          <line x1="31" y1="53" x2="59" y2="37" stroke="#f59e0b" strokeWidth="2.2" strokeDasharray="4 3" />
          <line x1="34" y1="36" x2="40" y2="44" stroke="#fbbf24" strokeWidth="1.3" />
          <line x1="50" y1="26" x2="56" y2="34" stroke="#fbbf24" strokeWidth="1.3" />
        </>
      )}
      {cType === "prismatic" && (
        <>
          <rect x="18" y="39" width="54" height="12" rx="2" fill="#1e3a5f" stroke="#60a5fa" strokeWidth="1.4" />
          <polygon points="45,24 58,45 45,66 32,45" fill="#f59e0b" fillOpacity="0.78" stroke="#fef3c7" strokeWidth="1.3" />
          <path d="M20 28 H32 M58 28 H70" stroke="#93c5fd" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {cType === "slider" && (
        <>
          <line x1="16" y1="45" x2="74" y2="45" stroke="#64748b" strokeWidth="5" strokeLinecap="round" />
          <rect x="33" y="31" width="24" height="28" rx="4" fill="#38bdf8" fillOpacity="0.55" stroke="#e0f2fe" strokeWidth="1.5" />
          <path d="M20 62 H70 M64 58 L70 62 L64 66" fill="none" stroke="#f59e0b" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {showVip && <VipCrownBadgeSvg />}
    </svg>
  )
}

/** 山海鲸 3D「场景」分类 12 项组件 1:1 缩略图（相机 9 + 灯光 2 + 功能区域 1 VIP）。 */
export function Twin3DSceneThumbSvg({
  preset,
  uid,
}: {
  preset: Twin3DPreset
  uid: string
}) {
  const accent = colorHex(preset.defaultColor)
  const showVip = preset.nodeProps?.vipBadge === true

  if (preset.id === "3d-scene-ao-region" || preset.nodeProps?.kitPieceType === "ao-region") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`ao-scene-${uid}`} cx="50%" cy="50%" r="48%">
            <stop offset="0%" stopColor="#c7b59a" stopOpacity="0.88" />
            <stop offset="72%" stopColor="#6c5f4c" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#16181d" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#16181d" />
        <circle cx="45" cy="46" r="33" fill={`url(#ao-scene-${uid})`} stroke="#b8a58b" strokeOpacity="0.45" strokeWidth="1" />
        <rect x="28" y="30" width="34" height="30" fill="#d9cbb7" fillOpacity="0.32" stroke="#f5ede0" strokeDasharray="3 2" strokeWidth="1.3" />
        <rect x="37" y="38" width="16" height="14" fill="#d9cbb7" fillOpacity="0.78" />
        {showVip && <VipCrownBadgeSvg />}
      </svg>
    )
  }

  if (preset.nodeKind === "spotLight") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`spot-${uid}`} cx="50%" cy="28%" r="55%">
            <stop offset="0%" stopColor="#fffbeb" stopOpacity="0.95" />
            <stop offset="45%" stopColor="#fbbf24" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#15181e" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#15181e" />
        <polygon points="39,28 51,28 70,74 20,74" fill="#fde68a" fillOpacity="0.28" />
        <polygon points="41,28 49,28 60,74 30,74" fill="#fef3c7" fillOpacity="0.24" />
        <ellipse cx="45" cy="74" rx="25" ry="6" fill="#fde047" fillOpacity="0.35" />
        <rect x="38" y="16" width="14" height="12" rx="2" fill="#475569" stroke="#cbd5e1" strokeWidth="1.2" />
        <circle cx="45" cy="28" r="6" fill={`url(#spot-${uid})`} />
      </svg>
    )
  }

  if (preset.nodeKind === "pointLight") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <defs>
          <radialGradient id={`pt-${uid}`} cx="50%" cy="46%" r="44%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
            <stop offset="35%" stopColor="#fcd34d" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#15181e" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="90" height="90" fill="#15181e" />
        <circle cx="45" cy="44" r="32" fill={`url(#pt-${uid})`} />
        <circle cx="45" cy="44" r="19" fill="none" stroke="#fbbf24" strokeOpacity="0.42" strokeDasharray="3 3" />
        <circle cx="45" cy="44" r="8" fill="#fef9c3" stroke="#f59e0b" strokeWidth="1.5" />
      </svg>
    )
  }

  const camKind = preset.cameraPreset?.kind ?? "arcRotate"
  const avatar = preset.cameraPreset?.presetAvatar ?? ""

  if (camKind === "thirdPerson") {
    return (
      <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
        <rect width="90" height="90" fill="#151921" />
        <ellipse cx="45" cy="73" rx="24" ry="5" fill="#1e293b" stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="1" />
        {avatar === "robot" && (
          <>
            <line x1="45" y1="16" x2="45" y2="23" stroke="#7dd3fc" strokeWidth="2" />
            <circle cx="45" cy="15" r="2.2" fill="#f79845" />
            <rect x="33" y="23" width="24" height="16" rx="4" fill="#38bdf8" fillOpacity="0.72" stroke="#bae6fd" strokeWidth="1.2" />
            <circle cx="40" cy="31" r="2.5" fill="#0f172a" />
            <circle cx="50" cy="31" r="2.5" fill="#0f172a" />
            <rect x="31" y="41" width="28" height="22" rx="3" fill="#0284c7" fillOpacity="0.65" stroke="#7dd3fc" strokeWidth="1.2" />
            <line x1="39" y1="63" x2="39" y2="72" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" />
            <line x1="51" y1="63" x2="51" y2="72" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" />
          </>
        )}
        {avatar === "ambulance" && (
          <>
            <rect x="18" y="34" width="44" height="28" rx="3" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="1.2" />
            <path d="M62 42 H72 L75 50 V62 H62 Z" fill="#e2e8f0" stroke="#cbd5e1" strokeWidth="1.2" />
            <rect x="44" y="29" width="8" height="5" rx="1" fill="#3b82f6" />
            <path d="M36 42 H44 M40 38 V46" stroke="#ef4444" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="29" cy="64" r="6" fill="#1e293b" stroke="#94a3b8" strokeWidth="1.5" />
            <circle cx="64" cy="64" r="6" fill="#1e293b" stroke="#94a3b8" strokeWidth="1.5" />
          </>
        )}
        {avatar === "sedan-black" && (
          <>
            <path d="M22 50 L32 36 H58 L69 50 H75 V61 H16 V50 Z" fill="#1e293b" stroke="#94a3b8" strokeWidth="1.4" />
            <polygon points="34,39 55,39 62,49 27,49" fill="#38bdf8" fillOpacity="0.35" />
            <circle cx="28" cy="62" r="6" fill="#0f172a" stroke="#cbd5e1" strokeWidth="1.5" />
            <circle cx="63" cy="62" r="6" fill="#0f172a" stroke="#cbd5e1" strokeWidth="1.5" />
          </>
        )}
        {avatar === "balloon" && (
          <>
            <ellipse cx="45" cy="35" rx="20" ry="22" fill="#f97316" fillOpacity="0.82" stroke="#fed7aa" strokeWidth="1.3" />
            <path d="M45 13 V57 M33 17 Q37 35 37 54 M57 17 Q53 35 53 54" fill="none" stroke="#fef08a" strokeWidth="1.3" />
            <line x1="39" y1="56" x2="41" y2="63" stroke="#cbd5e1" strokeWidth="1.2" />
            <line x1="51" y1="56" x2="49" y2="63" stroke="#cbd5e1" strokeWidth="1.2" />
            <rect x="39" y="63" width="12" height="8" rx="1" fill="#92400e" stroke="#fde68a" strokeWidth="1" />
          </>
        )}
        {avatar === "staff" && (
          <>
            <path d="M36 27 A9 9 0 0 1 54 27 Z" fill="#f59e0b" stroke="#fef3c7" strokeWidth="1.1" />
            <circle cx="45" cy="31" r="7" fill="#fed7aa" />
            <path d="M31 66 C31 46 59 46 59 66 Z" fill="#2563eb" stroke="#93c5fd" strokeWidth="1.3" />
            <rect x="39" y="45" width="12" height="17" fill="#f97316" fillOpacity="0.85" />
          </>
        )}
        {showVip && <VipCrownBadgeSvg />}
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 90 90" className="size-full" aria-hidden="true">
      <rect width="90" height="90" fill="#151921" />
      {camKind === "arcRotate" && (
        <>
          <ellipse cx="45" cy="54" rx="28" ry="12" fill="none" stroke="#38bdf8" strokeOpacity="0.65" strokeDasharray="4 3" strokeWidth="1.4" />
          <polygon points="45,45 55,51 45,57 35,51" fill="#f79845" fillOpacity="0.85" />
          <rect x="52" y="24" width="18" height="13" rx="2.5" fill={accent} fillOpacity="0.45" stroke="#bae6fd" strokeWidth="1.3" />
          <polygon points="52,28 43,24 43,36 52,33" fill="#7dd3fc" fillOpacity="0.65" />
        </>
      )}
      {camKind === "follow" && (
        <>
          <rect x="18" y="34" width="22" height="16" rx="3" fill={accent} fillOpacity="0.55" stroke="#bae6fd" strokeWidth="1.4" />
          <polygon points="40,39 48,35 48,49 40,45" fill="#7dd3fc" />
          <path d="M49 42 H60" stroke="#f59e0b" strokeWidth="1.8" strokeDasharray="3 2" />
          <polygon points="68,36 76,42 68,48 60,42" fill="#f59e0b" fillOpacity="0.85" stroke="#fef3c7" strokeWidth="1.1" />
        </>
      )}
      {camKind === "walk" && (
        <>
          <path d="M16 66 Q38 40 52 54 T74 26" fill="none" stroke="#2dd4bf" strokeWidth="2.2" strokeDasharray="4 3" />
          <circle cx="16" cy="66" r="3" fill="#99f6e4" />
          <circle cx="74" cy="26" r="3" fill="#99f6e4" />
          <rect x="34" y="34" width="18" height="13" rx="2.5" fill={accent} fillOpacity="0.6" stroke="#ccfbf1" strokeWidth="1.3" />
          <polygon points="52,37 61,32 61,48 52,44" fill="#5eead4" fillOpacity="0.7" />
        </>
      )}
      {camKind === "fps" && (
        <>
          <circle cx="45" cy="45" r="24" fill="none" stroke="#34d399" strokeOpacity="0.6" strokeWidth="1.5" />
          <circle cx="45" cy="45" r="4" fill="#6ee7b7" />
          <g stroke="#a7f3d0" strokeWidth="1.6" strokeLinecap="round">
            <line x1="45" y1="15" x2="45" y2="27" />
            <line x1="45" y1="63" x2="45" y2="75" />
            <line x1="15" y1="45" x2="27" y2="45" />
            <line x1="63" y1="45" x2="75" y2="45" />
          </g>
        </>
      )}
    </svg>
  )
}
