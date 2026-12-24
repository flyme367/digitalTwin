import { useId } from "react"
import {
  LOADER_TEXT,
  formatAssetProgressBytes,
  viewerLoaderLocale,
  type LoaderLocale,
  type LoaderStage,
} from "@/lib/loaderLocale"
import type { TwinAssetProgress } from "@/lib/twinRenderer"
import { cn } from "@/lib/utils"

/**
 * Original 180°-symmetric Twin-Crescent Oblique Black-Hole Singularity (-34° relativistic jet axis):
 * - Bold circular photon-sphere crescents (r = 65..90) with parallel oblique horizon chisels
 * - Unbroken pitch-black central Schwarzschild event horizon (no "G" crossbar or third-party trademark geometry)
 * - Needle-sharp tangential relativistic jet tails centered at (128, 128) in 256×256 space.
 */
export const TWIN_CRESCENT_BLACK_HOLE_PATH =
  "M 10.24 200.19 C 33.41 177.33, 42.25 164.49, 38.88 140.53 A 90 90 0 0 1 186.65 59.73 L 164.84 74.44 A 65 65 0 0 0 68.24 153.57 C 54.15 165.15, 35.54 180.48, 10.24 200.19 Z M 245.76 55.81 C 222.59 78.67, 213.75 91.51, 217.12 115.47 A 90 90 0 0 1 69.35 196.27 L 91.16 181.56 A 65 65 0 0 0 187.76 102.43 C 201.85 90.85, 220.46 75.52, 245.76 55.81 Z"

/** Plain-language captions for each real loading milestone. */
export type CanvasLoadingStage = LoaderStage

export type CanvasLoadingOverlayProps = {
  /** Whether initialization is paused waiting for the user's Light-3D mode selection. */
  deferBootForPrompt?: boolean
  /** Whether the active canvas is in 2D board mode or 3D spatial scene mode. */
  isBoard?: boolean
  /** Detected or active graphics backend hint ("webgpu" | "webgl2"). */
  backendHint?: "webgpu" | "webgl2" | null
  /** Compact variant for embedded / smaller preview containers. */
  compact?: boolean
  /** Optional custom accessible label override. */
  ariaLabel?: string
  /** Current real loading milestone, shown as a plain-language caption under the icon. */
  stage?: CanvasLoadingStage
  /** Caption language; defaults to the viewer's time zone (Chinese in CN/HK/MO/TW, English elsewhere). */
  locale?: LoaderLocale
  /** Optional real fetch + engine decode progress for the active binary asset batch. */
  assetProgress?: TwinAssetProgress | null
  className?: string
}

export function CanvasLoadingOverlay({
  deferBootForPrompt = false,
  compact = false,
  ariaLabel,
  stage,
  locale,
  assetProgress,
  className,
}: CanvasLoadingOverlayProps) {
  const uid = useId().replace(/:/g, "")
  const wellId = `cp-bh-well-${uid}`
  const clipId = `cp-bh-clip-${uid}`
  const occludeId = `cp-bh-occlude-${uid}`
  const blurId = `cp-bh-blur-${uid}`
  const bloomId = `cp-bh-bloom-${uid}`
  const text = LOADER_TEXT[locale ?? viewerLoaderLocale()]
  const caption = deferBootForPrompt ? text.paused : stage ? text.stages[stage] : text.idle
  const label =
    ariaLabel ??
    (deferBootForPrompt ? text.ariaPaused : stage === "opening" ? text.ariaProject : text.ariaCanvas)
  const hasAssetProgress = Boolean(assetProgress && assetProgress.total > 0)

  return (
    <output
      data-testid="canvas-loading-overlay"
      aria-live="polite"
      aria-label={label}
      className={cn(
        "cp-icon-loader pointer-events-none absolute inset-0 z-25 flex items-center justify-center bg-transparent",
        compact && "cp-icon-loader--compact",
        deferBootForPrompt && "cp-icon-loader--paused",
        className,
      )}
    >
      <div className="cp-icon-loader__stack">
        <div className="cp-icon-loader__glyph" aria-hidden="true">
          <svg
            viewBox="-24 -24 304 304"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="size-full overflow-visible"
          >
            <defs>
              <radialGradient id={wellId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="var(--cp-void)" stopOpacity="1" />
                <stop offset="52%" stopColor="var(--cp-void)" stopOpacity="0.96" />
                <stop offset="76%" stopColor="var(--cp-void)" stopOpacity="0.72" />
                <stop offset="100%" stopColor="var(--cp-void)" stopOpacity="0" />
              </radialGradient>
              <clipPath id={clipId}>
                <path d={TWIN_CRESCENT_BLACK_HOLE_PATH} />
              </clipPath>
              <mask id={occludeId}>
                <rect x="-32" y="-32" width="320" height="320" fill="#ffffff" />
                <g transform="rotate(-34 128 128)">
                  <rect x="-40" y="106" width="336" height="44" fill="#000000" />
                </g>
              </mask>
              <filter id={blurId} x="-60%" y="-60%" width="220%" height="220%">
                <feGaussianBlur stdDeviation="16" />
              </filter>
              <filter id={bloomId} x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="2" result="b1" />
                <feGaussianBlur stdDeviation="6" result="b2" />
                <feMerge>
                  <feMergeNode in="b2" />
                  <feMergeNode in="b1" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <g className="cp-icon-loader__blackhole">
              {/* 1. Crushing Gravitational Darkness Field */}
              <circle
                cx="128"
                cy="128"
                r="126"
                fill={`url(#${wellId})`}
                className="cp-icon-loader__gravity-well"
              />

              {/* 2. Twin-Crescent Minimalist Black-Hole Silhouette + High-Speed Blazing Doppler Core */}
              <path
                d={TWIN_CRESCENT_BLACK_HOLE_PATH}
                fill="var(--cp-primary)"
                fillOpacity="0.24"
              />
              <g clipPath={`url(#${clipId})`} filter={`url(#${bloomId})`}>
                <g filter={`url(#${blurId})`}>
                  <circle
                    cx="128"
                    cy="128"
                    r="96"
                    pathLength={360}
                    stroke="var(--cp-bright)"
                    strokeWidth="102"
                    strokeLinecap="round"
                    strokeDasharray="172 188"
                    className="cp-icon-loader__doppler"
                  />
                  <circle
                    cx="128"
                    cy="128"
                    r="96"
                    pathLength={360}
                    stroke="var(--cp-bright)"
                    strokeWidth="84"
                    strokeLinecap="round"
                    strokeDasharray="78 282"
                    className="cp-icon-loader__doppler-core"
                  />
                </g>
              </g>

              {/* 3. Unbroken Pitch-Black Event Horizon Abyss */}
              <circle
                cx="128"
                cy="128"
                r="61"
                fill="var(--cp-void)"
                className="cp-icon-loader__horizon"
              />

              {/* 4. High-Speed Inner Event-Horizon Grazing Photon Knife-Edge */}
              <g mask={`url(#${occludeId})`}>
                <circle
                  cx="128"
                  cy="128"
                  r="59.5"
                  pathLength={360}
                  stroke="var(--cp-knife)"
                  strokeOpacity="0.88"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeDasharray="76 104 42 138"
                  className="cp-icon-loader__photon-ring"
                />
              </g>
            </g>
          </svg>
        </div>
        <div className="cp-icon-loader__caption" aria-hidden="true">
          <div className="cp-icon-loader__track">
            {hasAssetProgress && assetProgress ? (
              <span
                className="cp-icon-loader__bar"
                style={{ width: `${Math.max(0, Math.min(100, assetProgress.percent))}%` }}
              />
            ) : (
              <span className="cp-icon-loader__sweep" />
            )}
          </div>
          {!compact && (
            <span key={caption} className="cp-icon-loader__stage">
              {caption}
            </span>
          )}
          {!compact && hasAssetProgress && assetProgress && (
            <span className="cp-icon-loader__progress">
              {assetProgress.percent}% ({assetProgress.settled}/{assetProgress.total})
              {formatAssetProgressBytes(assetProgress.bytesLoaded, assetProgress.bytesTotal)}
            </span>
          )}
        </div>
      </div>
    </output>
  )
}
