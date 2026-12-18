import { useRef, useState } from "react"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleX,
  Copy,
  Eraser,
  LayoutGrid,
  LayoutList,
  Plus,
  Trash2,
  Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ColorPickerRow,
  FieldGroup,
  InspectorSection,
  PropertyRow,
  SectionCaret,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { TwinSelectedTarget } from "@/lib/editorTypes"
import { projectsApi } from "@/lib/projects"
import {
  TWIN_PANORAMA_CUBE_FACES,
  resolvePanoramaPresetTextureUrl,
  type TwinCameraDef,
  type TwinPanoramaCubeFace,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

const CUBE_PROP_BY_FACE: Record<TwinPanoramaCubeFace, string> = {
  px: "cubePx",
  py: "cubePy",
  pz: "cubePz",
  nx: "cubeNx",
  ny: "cubeNy",
  nz: "cubeNz",
}

const IMAGE_PANORAMA_ACCEPT = ".dds,.jpg,.png,.hdr,.jpeg,.webp,image/*"
const CUBE_FACE_ACCEPT = ".jpg,.png,.gif,.jpeg,.bmp,.svg,.webp,.hdr,.dds,image/*"
const VIDEO_PANORAMA_ACCEPT = ".mp4,.webm,.mov,video/mp4,video/webm,video/quicktime"

async function uploadSkyMediaAsset(file: File): Promise<string> {
  try {
    const uploaded = await projectsApi.uploadAsset(file, file.name)
    if (uploaded?.url) return uploaded.url
  } catch (err) {
    // Only fall back to an object URL when offline / fetch is unavailable; surface real
    // server validation errors (e.g. invalid format 400 or size limit 413) so bad uploads
    // never inject unpersistable blob: URLs into scene state.
    if (!(err instanceof TypeError)) {
      throw err
    }
  }
  return URL.createObjectURL(file)
}

function notifySkyMediaUploadError(err: unknown): void {
  const msg = err instanceof Error ? err.message : "贴图上传失败"
  window.dispatchEvent(new CustomEvent("dt:editor-toast", { detail: { message: msg } }))
}

function readFaceUrlFromProps(
  props: Record<string, unknown> | undefined,
  face: TwinPanoramaCubeFace,
): string {
  const rec = props ?? {}
  const direct = rec[CUBE_PROP_BY_FACE[face]] ?? rec[face]
  if (typeof direct === "string") return direct
  const cluster = rec["panorama-textures-cluster"]
  if (cluster && typeof cluster === "object" && !Array.isArray(cluster)) {
    const entry = (cluster as Record<string, unknown>)[face]
    if (typeof entry === "string") return entry
    if (entry && typeof entry === "object") {
      const url = (entry as Record<string, unknown>)["panorama-texture-multi"]
      if (typeof url === "string") return url
    }
  }
  return ""
}

function buildClusterFromProps(
  props: Record<string, unknown> | undefined,
  override?: Partial<Record<TwinPanoramaCubeFace, string>>,
): Record<string, { "panorama-texture-multi": string }> {
  const out: Record<string, { "panorama-texture-multi": string }> = {}
  for (const face of TWIN_PANORAMA_CUBE_FACES) {
    const url =
      override && face in override ? (override[face] ?? "") : readFaceUrlFromProps(props, face)
    out[face] = { "panorama-texture-multi": url }
  }
  return out
}

/** 山海鲸 `.file_item` 1:1 文件选择/网络链接控件（前缀 `⊗` 清除 + 主区域点击上传/显示资源路径 + 后缀 `⌄` 输入网络链接）。 */
function PanoramaFileItem({
  id,
  ariaName,
  value,
  disabled = false,
  uploading = false,
  onPickLocalFile,
  onChangeUrl,
  onClear,
}: {
  id: string
  ariaName: string
  value: string
  disabled?: boolean
  uploading?: boolean
  onPickLocalFile: () => void
  onChangeUrl: (nextUrl: string) => void
  onClear: () => void
}) {
  const [urlMode, setUrlMode] = useState(false)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const hasValue = value.trim().length > 0

  return (
    <div
      className={cn(
        "file_item flex h-6 min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-input bg-background px-1.5 transition-colors hover:border-ring",
        disabled && "cursor-not-allowed opacity-50",
      )}
      title={hasValue ? value : "点击选择文件"}
    >
      {hasValue && (
        <button
          type="button"
          disabled={disabled}
          aria-label={`清除${ariaName}`}
          title="清除"
          onClick={(e) => {
            e.stopPropagation()
            onClear()
          }}
          className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none"
        >
          <CircleX className="size-3.5" aria-hidden="true" />
        </button>
      )}

      {urlMode ? (
        <input
          ref={urlInputRef}
          id={id}
          type="text"
          value={value}
          disabled={disabled}
          placeholder="请输入网络链接"
          aria-label={ariaName}
          onChange={(e) => onChangeUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Enter") {
              e.preventDefault()
              setUrlMode(false)
            }
          }}
          onBlur={() => setUrlMode(false)}
          className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
      ) : (
        <button
          id={id}
          type="button"
          disabled={disabled || uploading}
          aria-label={`上传${ariaName}`}
          onClick={onPickLocalFile}
          className={cn(
            "h-full min-w-0 flex-1 truncate text-left text-xs outline-none",
            hasValue ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {hasValue ? value : "点击选择文件"}
        </button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={`${ariaName}输入方式`}
            className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none"
          >
            <ChevronDown className="size-3" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              setUrlMode(true)
              setTimeout(() => urlInputRef.current?.focus(), 0)
            }}
          >
            输入网络链接
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setUrlMode(false)
              onPickLocalFile()
            }}
          >
            选择本地文件
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export interface PanoramaSkyInspectorProps {
  node: TwinSceneNode
  cameras: TwinCameraDef[]
  mainCameraId?: string
  activeStateId?: string
  disabled?: boolean
  defaultOtherOpen?: boolean
  defaultClusterOpen?: boolean
  onPatchNode: (updater: (node: TwinSceneNode) => TwinSceneNode) => void
  onDelete?: (target: TwinSelectedTarget) => void
}

/** 山海鲸「全景天空 / 摄影半球 | v4.7.14」右侧样式属性面板（1:1 复刻）。 */
export function PanoramaSkyInspector({
  node,
  cameras,
  mainCameraId,
  activeStateId = "default",
  disabled = false,
  defaultOtherOpen = false,
  defaultClusterOpen = false,
  onPatchNode,
}: PanoramaSkyInspectorProps) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    basic: true,
    dome: true,
    other: defaultOtherOpen,
  })
  const [sectionLocked, setSectionLocked] = useState<Record<string, boolean>>({})
  const [clusterOpen, setClusterOpen] = useState<boolean>(defaultClusterOpen)
  const [clusterLayout, setClusterLayout] = useState<"tabs" | "list">("tabs")
  const [activeCubeFace, setActiveCubeFace] = useState<TwinPanoramaCubeFace>("px")
  const [openCubeFaces, setOpenCubeFaces] = useState<Record<TwinPanoramaCubeFace, boolean>>({
    px: false,
    py: false,
    pz: false,
    nx: false,
    ny: false,
    nz: false,
  })
  const [uploadingField, setUploadingField] = useState<string | null>(null)

  const imageInputRef = useRef<HTMLInputElement>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)
  const cubeInputRef = useRef<HTMLInputElement>(null)
  const pendingCubeFaceRef = useRef<TwinPanoramaCubeFace>("px")

  const props = node.props ?? {}
  const isNodeLocked = props.locked === true
  const isNonDefaultState = Boolean(activeStateId && activeStateId !== "default")
  const panelDisabled = disabled || isNodeLocked

  const readOpt = <T,>(key: string, fallback: T): T => {
    if (isNonDefaultState) {
      const stKey = `state:${activeStateId}:${key}`
      if (props[stKey] !== undefined) return props[stKey] as T
    }
    return props[key] !== undefined ? (props[key] as T) : fallback
  }

  const presetId =
    typeof props.presetId === "string" && props.presetId.trim()
      ? props.presetId.trim()
      : typeof props.preset === "string" && props.preset.trim()
        ? props.preset.trim()
        : "clear"

  const rawEnable = readOpt<unknown>("enable", props.enabled ?? true)
  const enabled = rawEnable !== false

  const rawTextureMode = readOpt<string>(
    "panorama-texture-type",
    typeof props.textureMode === "string" ? props.textureMode : "single",
  )
  const textureMode: "single" | "multi" =
    rawTextureMode === "multi" || rawTextureMode === "cube" ? "multi" : "single"

  const rawMediaType = readOpt<unknown>(
    "panorama-type-video",
    typeof props.mediaType === "string" ? props.mediaType : "image",
  )
  const mediaType: "image" | "video" =
    rawMediaType === "video" || rawMediaType === true ? "video" : "image"

  const rawTextureUrl = readOpt<unknown>(
    "panorama-texture",
    props.textureUrl !== undefined ? props.textureUrl : undefined,
  )
  const explicitlyCleared = rawTextureUrl === ""
  const displayImageUrl =
    typeof rawTextureUrl === "string" && rawTextureUrl.trim()
      ? rawTextureUrl.trim()
      : explicitlyCleared
        ? ""
        : resolvePanoramaPresetTextureUrl(presetId)

  const rawVideoUrl = readOpt<unknown>(
    "panorama-texture-video",
    typeof props.videoUrl === "string" ? props.videoUrl : "",
  )
  const videoUrl = typeof rawVideoUrl === "string" ? rawVideoUrl : ""

  const panoramaColor =
    String(readOpt<unknown>("panorama-color", props.panoramaColor ?? "#FFFFFFFF") || "#FFFFFFFF")
  const skyboxColor =
    String(readOpt<unknown>("skybox-color", props.skyboxColor ?? "#000000") || "#000000")

  const rawIntensity = Number(
    readOpt<unknown>("panorama-texture-intensity", props.intensity ?? 1),
  )
  const intensity = Number.isFinite(rawIntensity) ? Math.min(100, Math.max(0, rawIntensity)) : 1

  const effectiveCameras: TwinCameraDef[] =
    cameras.length > 0
      ? cameras
      : [
          {
            id: mainCameraId || "cam-main",
            name: "鸟瞰相机",
            kind: "arcRotate",
            pose: { position: [12, 10, 14], target: [0, 0, 0] },
          },
        ]
  const defaultCamId =
    (mainCameraId && effectiveCameras.some((c) => c.id === mainCameraId)
      ? mainCameraId
      : effectiveCameras[0]?.id) || "cam-main"
  const rawFollowCamera = readOpt<unknown>(
    "follow-camera",
    typeof props.followCameraId === "string" && props.followCameraId
      ? props.followCameraId
      : defaultCamId,
  )
  const followCameraId =
    typeof rawFollowCamera === "string" &&
    rawFollowCamera.trim() &&
    rawFollowCamera !== "@current" &&
    effectiveCameras.some((c) => c.id === rawFollowCamera.trim())
      ? rawFollowCamera.trim()
      : defaultCamId

  const rawAllowPick = readOpt<unknown>("allow-pick", props.allowPick ?? true)
  const allowPick = rawAllowPick !== false

  const patchProps = (patch: Record<string, unknown>) => {
    onPatchNode((cur) => {
      const nextProps: Record<string, unknown> = { ...cur.props }
      if (isNonDefaultState) {
        for (const [k, v] of Object.entries(patch)) {
          nextProps[`state:${activeStateId}:${k}`] = v
        }
        return { ...cur, props: nextProps }
      }
      Object.assign(nextProps, patch)
      return { ...cur, props: nextProps }
    })
  }

  const patchCubeFace = (face: TwinPanoramaCubeFace, url: string) => {
    const facePropKey = CUBE_PROP_BY_FACE[face]
    onPatchNode((cur) => {
      const baseProps = cur.props ?? {}
      const nextCluster = buildClusterFromProps(baseProps, { [face]: url })
      const nextProps: Record<string, unknown> = {
        ...baseProps,
        [facePropKey]: url,
        "panorama-textures-cluster": nextCluster,
      }
      if (isNonDefaultState) {
        nextProps[`state:${activeStateId}:panorama-textures-cluster`] = nextCluster
      }
      return { ...cur, props: nextProps }
    })
  }

  const clearAllCubeFaces = () => {
    onPatchNode((cur) => {
      const emptyCluster = buildClusterFromProps(cur.props, {
        px: "",
        py: "",
        pz: "",
        nx: "",
        ny: "",
        nz: "",
      })
      const nextProps: Record<string, unknown> = {
        ...cur.props,
        cubePx: "",
        cubePy: "",
        cubePz: "",
        cubeNx: "",
        cubeNy: "",
        cubeNz: "",
        "panorama-textures-cluster": emptyCluster,
      }
      return { ...cur, props: nextProps }
    })
  }

  const basicLocked = Boolean(sectionLocked.basic)
  const domeLocked = Boolean(sectionLocked.dome)
  const otherLocked = Boolean(sectionLocked.other)
  const basicDisabled = panelDisabled || basicLocked
  const domeDisabled = panelDisabled || domeLocked
  const otherDisabled = panelDisabled || otherLocked

  const stepCubeFace = (delta: -1 | 1) => {
    const idx = TWIN_PANORAMA_CUBE_FACES.indexOf(activeCubeFace)
    const nextIdx =
      (idx + delta + TWIN_PANORAMA_CUBE_FACES.length) % TWIN_PANORAMA_CUBE_FACES.length
    setActiveCubeFace(TWIN_PANORAMA_CUBE_FACES[nextIdx] ?? "px")
  }

  const renderCubeFaceTextureRow = (face: TwinPanoramaCubeFace) => {
    const faceUrl = readFaceUrlFromProps(props, face)
    return (
      <PropertyRow
        key={`pano-face-${face}`}
        label="贴图"
        htmlFor={`pano-${node.id}-face-${face}`}
        disabled={basicDisabled}
        roleDescriptor={{
          optionKey: `panorama-textures-cluster.${face}.panorama-texture-multi`,
          optionPaths: ["panorama-textures-cluster", face, "panorama-texture-multi"],
          valueKind: "string",
          currentValue: faceUrl,
          defaultValue: "",
          onApplyValue: (val) => patchCubeFace(face, typeof val === "string" ? val : ""),
        }}
        onReset={() => patchCubeFace(face, "")}
      >
        <PanoramaFileItem
          id={`pano-${node.id}-face-${face}`}
          ariaName={`${face} 贴图`}
          value={faceUrl}
          disabled={basicDisabled}
          uploading={uploadingField === face}
          onPickLocalFile={() => {
            pendingCubeFaceRef.current = face
            cubeInputRef.current?.click()
          }}
          onChangeUrl={(url) => patchCubeFace(face, url)}
          onClear={() => patchCubeFace(face, "")}
        />
      </PropertyRow>
    )
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {/* 山海鲸 `.element-info` 标题头：无额外图标、无删除按钮、无查看教程 */}
      <div className="element-info flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <div className="truncate text-xs font-medium text-foreground" title={node.name || "晴空"}>
          {node.name || "晴空"}
        </div>
        <div className="truncate text-[10px] text-muted-foreground">
          摄影半球 | v4.7.14
        </div>
      </div>

      {/* Hidden file inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_PANORAMA_ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          setUploadingField("panorama-texture")
          try {
            const url = await uploadSkyMediaAsset(file)
            patchProps({ "panorama-texture": url, textureUrl: url })
          } catch (err) {
            notifySkyMediaUploadError(err)
          } finally {
            setUploadingField(null)
            e.target.value = ""
          }
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept={VIDEO_PANORAMA_ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          setUploadingField("panorama-texture-video")
          try {
            const url = await uploadSkyMediaAsset(file)
            patchProps({ "panorama-texture-video": url, videoUrl: url })
          } catch (err) {
            notifySkyMediaUploadError(err)
          } finally {
            setUploadingField(null)
            e.target.value = ""
          }
        }}
      />
      <input
        ref={cubeInputRef}
        type="file"
        accept={CUBE_FACE_ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          const face = pendingCubeFaceRef.current
          if (!file) return
          setUploadingField(face)
          try {
            const url = await uploadSkyMediaAsset(file)
            patchCubeFace(face, url)
          } catch (err) {
            notifySkyMediaUploadError(err)
          } finally {
            setUploadingField(null)
            e.target.value = ""
          }
        }}
      />

      {/* Section 1: 基础设置 (默认展开) */}
      <InspectorSection
        title="基础设置"
        open={openSections.basic ?? true}
        onOpenChange={(o) => setOpenSections((prev) => ({ ...prev, basic: o }))}
        locked={basicLocked}
        onToggleLock={() => setSectionLocked((prev) => ({ ...prev, basic: !prev.basic }))}
        onReset={() => {
          const fallbackUrl = resolvePanoramaPresetTextureUrl(presetId)
          clearAllCubeFaces()
          patchProps({
            enable: true,
            enabled: true,
            "panorama-texture-type": "single",
            textureMode: "single",
            "panorama-type-video": "image",
            mediaType: "image",
            "panorama-texture": fallbackUrl,
            textureUrl: fallbackUrl,
            "panorama-texture-video": "",
            videoUrl: "",
            "panorama-color": "#FFFFFFFF",
            panoramaColor: "#FFFFFFFF",
            "skybox-color": "#000000",
            skyboxColor: "#000000",
            "panorama-texture-intensity": 1,
            intensity: 1,
          })
        }}
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow
            label="是否显示"
            htmlFor={`pano-${node.id}-enable`}
            disabled={basicDisabled}
            roleDescriptor={{
              optionKey: "enable",
              optionPaths: ["enable"],
              valueKind: "boolean",
              currentValue: enabled,
              defaultValue: true,
              onApplyValue: (val) => patchProps({ enable: Boolean(val), enabled: Boolean(val) }),
            }}
            onReset={() => patchProps({ enable: true, enabled: true })}
          >
            <Switch
              id={`pano-${node.id}-enable`}
              size="sm"
              checked={enabled}
              disabled={basicDisabled}
              aria-label="是否显示"
              onCheckedChange={(checked) => patchProps({ enable: checked, enabled: checked })}
            />
          </PropertyRow>

          <PropertyRow
            label="环境贴图类型"
            disabled={basicDisabled}
            roleDescriptor={{
              optionKey: "panorama-texture-type",
              optionPaths: ["panorama-texture-type"],
              valueKind: "select",
              currentValue: textureMode,
              defaultValue: "single",
              selectOptions: [
                { value: "single", label: "单张贴图" },
                { value: "multi", label: "立方体贴图" },
              ],
              onApplyValue: (val) => {
                if (val === "single" || val === "multi") {
                  patchProps({ "panorama-texture-type": val, textureMode: val })
                }
              },
            }}
            onReset={() => patchProps({ "panorama-texture-type": "single", textureMode: "single" })}
          >
            <ToggleGroup
              type="single"
              value={textureMode}
              disabled={basicDisabled}
              aria-label="环境贴图类型"
              className="grid min-w-0 flex-1 grid-cols-2 rounded-[2px] border border-border bg-secondary/40 p-0.5"
              onValueChange={(next) => {
                if (next !== "single" && next !== "multi") return
                patchProps({ "panorama-texture-type": next, textureMode: next })
              }}
            >
              <ToggleGroupItem
                value="single"
                className="h-6 rounded-[2px] px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                单张贴图
              </ToggleGroupItem>
              <ToggleGroupItem
                value="multi"
                className="h-6 rounded-[2px] px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                立方体贴图
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>

          {textureMode === "single" ? (
            <>
              <PropertyRow
                label="贴图类型"
                disabled={basicDisabled}
                roleDescriptor={{
                  optionKey: "panorama-type-video",
                  optionPaths: ["panorama-type-video"],
                  valueKind: "select",
                  currentValue: mediaType,
                  defaultValue: "image",
                  selectOptions: [
                    { value: "image", label: "图片" },
                    { value: "video", label: "视频" },
                  ],
                  onApplyValue: (val) => {
                    if (val === "image" || val === "video") {
                      patchProps({ "panorama-type-video": val, mediaType: val })
                    }
                  },
                }}
                onReset={() => patchProps({ "panorama-type-video": "image", mediaType: "image" })}
              >
                <ToggleGroup
                  type="single"
                  value={mediaType}
                  disabled={basicDisabled}
                  aria-label="贴图类型"
                  className="grid min-w-0 flex-1 grid-cols-2 rounded-[2px] border border-border bg-secondary/40 p-0.5"
                  onValueChange={(next) => {
                    if (next !== "image" && next !== "video") return
                    patchProps({ "panorama-type-video": next, mediaType: next })
                  }}
                >
                  <ToggleGroupItem
                    value="image"
                    className="h-6 rounded-[2px] px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    图片
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="video"
                    className="h-6 rounded-[2px] px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    视频
                  </ToggleGroupItem>
                </ToggleGroup>
              </PropertyRow>

              {mediaType === "image" ? (
                <PropertyRow
                  label="环境贴图"
                  htmlFor={`pano-${node.id}-texture`}
                  disabled={basicDisabled}
                  roleDescriptor={{
                    optionKey: "panorama-texture",
                    optionPaths: ["panorama-texture"],
                    valueKind: "string",
                    currentValue: displayImageUrl,
                    defaultValue: resolvePanoramaPresetTextureUrl(presetId),
                    onApplyValue: (val) => {
                      const url = typeof val === "string" ? val : ""
                      patchProps({ "panorama-texture": url, textureUrl: url })
                    },
                  }}
                  onReset={() => {
                    const fallbackUrl = resolvePanoramaPresetTextureUrl(presetId)
                    patchProps({ "panorama-texture": fallbackUrl, textureUrl: fallbackUrl })
                  }}
                >
                  <PanoramaFileItem
                    id={`pano-${node.id}-texture`}
                    ariaName="环境贴图"
                    value={displayImageUrl}
                    disabled={basicDisabled}
                    uploading={uploadingField === "panorama-texture"}
                    onPickLocalFile={() => imageInputRef.current?.click()}
                    onChangeUrl={(url) =>
                      patchProps({
                        "panorama-texture": url,
                        textureUrl: url,
                      })
                    }
                    onClear={() => patchProps({ "panorama-texture": "", textureUrl: "" })}
                  />
                </PropertyRow>
              ) : (
                <PropertyRow
                  label="视频贴图"
                  htmlFor={`pano-${node.id}-video`}
                  disabled={basicDisabled}
                  roleDescriptor={{
                    optionKey: "panorama-texture-video",
                    optionPaths: ["panorama-texture-video"],
                    valueKind: "string",
                    currentValue: videoUrl,
                    defaultValue: "",
                    onApplyValue: (val) => {
                      const url = typeof val === "string" ? val : ""
                      patchProps({ "panorama-texture-video": url, videoUrl: url })
                    },
                  }}
                  onReset={() => patchProps({ "panorama-texture-video": "", videoUrl: "" })}
                >
                  <PanoramaFileItem
                    id={`pano-${node.id}-video`}
                    ariaName="视频贴图"
                    value={videoUrl}
                    disabled={basicDisabled}
                    uploading={uploadingField === "panorama-texture-video"}
                    onPickLocalFile={() => videoInputRef.current?.click()}
                    onChangeUrl={(url) =>
                      patchProps({
                        "panorama-texture-video": url,
                        videoUrl: url,
                      })
                    }
                    onClear={() => patchProps({ "panorama-texture-video": "", videoUrl: "" })}
                  />
                </PropertyRow>
              )}

              <ColorPickerRow
                id={`pano-${node.id}-color`}
                label="环境颜色"
                value={panoramaColor}
                fallbackHex="#FFFFFF"
                disabled={basicDisabled}
                canReset={
                  panoramaColor.toUpperCase() !== "#FFFFFFFF" &&
                  panoramaColor.toUpperCase() !== "#FFFFFF"
                }
                onChange={(hex) => patchProps({ "panorama-color": hex, panoramaColor: hex })}
                onReset={() =>
                  patchProps({ "panorama-color": "#FFFFFFFF", panoramaColor: "#FFFFFFFF" })
                }
                roleDescriptor={{
                  optionKey: "panorama-color",
                  optionPaths: ["panorama-color"],
                  valueKind: "color",
                  currentValue: panoramaColor,
                  defaultValue: "#FFFFFFFF",
                }}
              />
            </>
          ) : (
            <>
              {/* 山海鲸 `panorama-textures-cluster` 折叠组（默认收起） */}
              <div className="flex flex-col rounded-[2px] border border-border bg-secondary/20">
                <div className="flex h-7 items-center justify-between gap-1 px-2">
                  <button
                    type="button"
                    aria-expanded={clusterOpen}
                    onClick={() => setClusterOpen((prev) => !prev)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-medium text-foreground outline-none"
                  >
                    <SectionCaret open={clusterOpen} />
                    <span className="truncate">环境贴图</span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant={clusterLayout === "tabs" ? "secondary" : "ghost"}
                      size="icon-xs"
                      aria-label="选项卡布局"
                      title="选项卡布局"
                      onClick={() => {
                        setClusterLayout("tabs")
                        setClusterOpen(true)
                      }}
                    >
                      <LayoutGrid className="size-3" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant={clusterLayout === "list" ? "secondary" : "ghost"}
                      size="icon-xs"
                      aria-label="列表布局"
                      title="列表布局"
                      onClick={() => {
                        setClusterLayout("list")
                        setClusterOpen(true)
                      }}
                    >
                      <LayoutList className="size-3" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={basicDisabled}
                      aria-label="清理"
                      title="清理"
                      onClick={clearAllCubeFaces}
                    >
                      <Eraser className="size-3" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={basicDisabled}
                      aria-label="添加"
                      title="添加"
                      onClick={() => setClusterOpen(true)}
                    >
                      <Plus className="size-3" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={basicDisabled}
                      aria-label="复制"
                      title="复制"
                      onClick={() => {
                        const url = readFaceUrlFromProps(props, activeCubeFace)
                        if (url && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(url).catch(() => {})
                        }
                      }}
                    >
                      <Copy className="size-3" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled
                      aria-label="当前项不可删除"
                      title="当前项不可删除"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {clusterOpen && (
                  <div className="flex flex-col gap-1.5 border-t border-border px-2 py-2">
                    {clusterLayout === "tabs" ? (
                      <>
                        <div className="flex items-center gap-0.5 rounded-[2px] bg-background p-0.5">
                          <button
                            type="button"
                            aria-label="上一贴图面"
                            onClick={() => stepCubeFace(-1)}
                            className="inline-flex size-5 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                          >
                            <ChevronLeft className="size-3" aria-hidden="true" />
                          </button>
                          <div className="grid min-w-0 flex-1 grid-cols-6 gap-0.5">
                            {TWIN_PANORAMA_CUBE_FACES.map((face) => (
                              <button
                                key={face}
                                type="button"
                                onClick={() => setActiveCubeFace(face)}
                                className={cn(
                                  "h-6 rounded-[2px] font-mono text-[11px] transition-colors",
                                  activeCubeFace === face
                                    ? "bg-primary text-primary-foreground"
                                    : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                                )}
                              >
                                {face}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            aria-label="下一贴图面"
                            onClick={() => stepCubeFace(1)}
                            className="inline-flex size-5 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                          >
                            <ChevronRight className="size-3" aria-hidden="true" />
                          </button>
                        </div>
                        {renderCubeFaceTextureRow(activeCubeFace)}
                      </>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {TWIN_PANORAMA_CUBE_FACES.map((face) => {
                          const isFaceOpen = Boolean(openCubeFaces[face])
                          return (
                            <div
                              key={face}
                              className="flex flex-col rounded-[2px] border border-border bg-background/70"
                            >
                              <button
                                type="button"
                                aria-expanded={isFaceOpen}
                                aria-label={`${face} 分组`}
                                onClick={() =>
                                  setOpenCubeFaces((prev) => ({
                                    ...prev,
                                    [face]: !prev[face],
                                  }))
                                }
                                className="flex h-6 items-center gap-1.5 px-2 text-left font-mono text-[11px] text-foreground hover:bg-secondary/50"
                              >
                                <SectionCaret open={isFaceOpen} />
                                <span>{face}</span>
                              </button>
                              {isFaceOpen && (
                                <div className="border-t border-border px-2 py-1.5">
                                  {renderCubeFaceTextureRow(face)}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <ColorPickerRow
                id={`pano-${node.id}-skybox-color`}
                label="环境颜色"
                value={skyboxColor}
                fallbackHex="#000000"
                disabled={basicDisabled}
                canReset={skyboxColor.toUpperCase() !== "#000000"}
                onChange={(hex) => patchProps({ "skybox-color": hex, skyboxColor: hex })}
                onReset={() => patchProps({ "skybox-color": "#000000", skyboxColor: "#000000" })}
                roleDescriptor={{
                  optionKey: "skybox-color",
                  optionPaths: ["skybox-color"],
                  valueKind: "color",
                  currentValue: skyboxColor,
                  defaultValue: "#000000",
                }}
              />
            </>
          )}

          <PropertyRow
            label="环境贴图强度"
            htmlFor={`pano-${node.id}-intensity`}
            disabled={basicDisabled}
            roleDescriptor={{
              optionKey: "panorama-texture-intensity",
              optionPaths: ["panorama-texture-intensity"],
              valueKind: "number",
              currentValue: Number(intensity.toFixed(2)),
              defaultValue: 1,
              onApplyValue: (val) => {
                const next = Number(val)
                if (Number.isFinite(next)) {
                  patchProps({ "panorama-texture-intensity": next, intensity: next })
                }
              },
            }}
            onReset={() => patchProps({ "panorama-texture-intensity": 1, intensity: 1 })}
          >
            <Slider
              value={[Math.min(1, Math.max(0, intensity))]}
              min={0}
              max={1}
              step={0.1}
              disabled={basicDisabled}
              aria-label="环境贴图强度滑块"
              className="min-w-0 flex-1"
              onValueChange={(vals) => {
                const next = Number((vals[0] ?? 1).toFixed(2))
                patchProps({ "panorama-texture-intensity": next, intensity: next })
              }}
            />
            <div className="w-16 shrink-0">
              <ValidatedNumberInput
                id={`pano-${node.id}-intensity`}
                value={Number(intensity.toFixed(2))}
                min={0}
                max={100}
                step={0.1}
                disabled={basicDisabled}
                ariaLabel="环境贴图强度"
                onCommit={(next) =>
                  patchProps({ "panorama-texture-intensity": next, intensity: next })
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* Section 2: 摄影半球 (默认展开) */}
      <InspectorSection
        title="摄影半球"
        open={openSections.dome ?? true}
        onOpenChange={(o) => setOpenSections((prev) => ({ ...prev, dome: o }))}
        locked={domeLocked}
        onToggleLock={() => setSectionLocked((prev) => ({ ...prev, dome: !prev.dome }))}
        onReset={() =>
          patchProps({ "follow-camera": defaultCamId, followCameraId: defaultCamId })
        }
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow
            label="跟随相机"
            disabled={domeDisabled}
            roleDescriptor={{
              optionKey: "follow-camera",
              optionPaths: ["follow-camera"],
              valueKind: "select",
              currentValue: followCameraId,
              defaultValue: defaultCamId,
              onApplyValue: (val) => {
                if (typeof val === "string") {
                  patchProps({ "follow-camera": val, followCameraId: val })
                }
              },
            }}
            onReset={() =>
              patchProps({ "follow-camera": defaultCamId, followCameraId: defaultCamId })
            }
          >
            <Select
              value={followCameraId}
              disabled={domeDisabled}
              onValueChange={(camId) =>
                patchProps({ "follow-camera": camId, followCameraId: camId })
              }
            >
              <SelectTrigger
                aria-label="跟随相机"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {effectiveCameras.map((cam) => {
                    const camLabel =
                      cam.kind === "arcRotate" && (!cam.name || cam.name === "主相机")
                        ? "鸟瞰相机"
                        : cam.name || "鸟瞰相机"
                    return (
                      <SelectItem key={cam.id} value={cam.id} className="text-xs">
                        {camLabel}
                      </SelectItem>
                    )
                  })}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* Section 3: 其他 (山海鲸默认收起) */}
      <InspectorSection
        title="其他"
        open={openSections.other ?? false}
        onOpenChange={(o) => setOpenSections((prev) => ({ ...prev, other: o }))}
        locked={otherLocked}
        onToggleLock={() => setSectionLocked((prev) => ({ ...prev, other: !prev.other }))}
        onReset={() => patchProps({ "allow-pick": true, allowPick: true })}
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow
            label="允许点击"
            htmlFor={`pano-${node.id}-allow-pick`}
            disabled={otherDisabled}
            roleDescriptor={{
              optionKey: "allow-pick",
              optionPaths: ["allow-pick"],
              valueKind: "boolean",
              currentValue: allowPick,
              defaultValue: true,
              onApplyValue: (val) => patchProps({ "allow-pick": Boolean(val), allowPick: Boolean(val) }),
            }}
            onReset={() => patchProps({ "allow-pick": true, allowPick: true })}
          >
            <Switch
              id={`pano-${node.id}-allow-pick`}
              size="sm"
              checked={allowPick}
              disabled={otherDisabled}
              aria-label="允许点击"
              onCheckedChange={(checked) =>
                patchProps({ "allow-pick": checked, allowPick: checked })
              }
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

/** Built-in `场景 > 天空` `静态天空 > 立方体贴图` (`sky-textures-cluster`) 6 面编辑器。 */
export function StaticSkyCubeCluster({
  faces,
  disabled = false,
  onChangeFaces,
}: {
  faces: readonly string[]
  disabled?: boolean
  onChangeFaces: (next: string[]) => void
}) {
  const [layout, setLayout] = useState<"tabs" | "list">("tabs")
  const [activeFace, setActiveFace] = useState<TwinPanoramaCubeFace>("px")
  const [uploading, setUploading] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pendingFaceIdxRef = useRef<number>(0)

  const normalized = TWIN_PANORAMA_CUBE_FACES.map((_, idx) => faces[idx] ?? "")

  const updateFace = (idx: number, url: string) => {
    const next = [...normalized]
    next[idx] = url
    onChangeFaces(next)
  }

  const renderFaceRow = (face: TwinPanoramaCubeFace, idx: number) => (
    <PropertyRow
      key={`sky-cube-${face}`}
      label={face.toUpperCase()}
      htmlFor={`sky-cube-face-${face}`}
      disabled={disabled}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <Input
          id={`sky-cube-face-${face}`}
          value={normalized[idx] ?? ""}
          disabled={disabled}
          placeholder={`${face} 天空贴图 URL`}
          aria-label={`天空 ${face} 贴图`}
          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
          onChange={(e) => updateFace(idx, e.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          disabled={disabled || uploading === face}
          aria-label={`上传天空 ${face} 贴图`}
          onClick={() => {
            pendingFaceIdxRef.current = idx
            fileRef.current?.click()
          }}
        >
          <Upload className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </PropertyRow>
  )

  return (
    <div className="mx-2 my-1 flex flex-col gap-1.5 rounded-[2px] border border-border bg-secondary/20 p-2">
      <input
        ref={fileRef}
        type="file"
        accept={IMAGE_PANORAMA_ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          const idx = pendingFaceIdxRef.current
          setUploading(TWIN_PANORAMA_CUBE_FACES[idx] ?? "px")
          try {
            const url = await uploadSkyMediaAsset(file)
            updateFace(idx, url)
          } catch (err) {
            notifySkyMediaUploadError(err)
          } finally {
            setUploading(null)
            e.target.value = ""
          }
        }}
      />
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-foreground">立方体贴图</span>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant={layout === "tabs" ? "secondary" : "ghost"}
            size="icon-xs"
            aria-label="天空贴图选项卡布局"
            onClick={() => setLayout("tabs")}
          >
            <LayoutGrid className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant={layout === "list" ? "secondary" : "ghost"}
            size="icon-xs"
            aria-label="天空贴图列表布局"
            onClick={() => setLayout("list")}
          >
            <LayoutList className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label="清理天空贴图"
            onClick={() => onChangeFaces(["", "", "", "", "", ""])}
          >
            <Eraser className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {layout === "tabs" ? (
        <>
          <div className="grid grid-cols-6 gap-0.5 rounded-[2px] bg-background p-0.5">
            {TWIN_PANORAMA_CUBE_FACES.map((face) => (
              <button
                key={face}
                type="button"
                onClick={() => setActiveFace(face)}
                className={cn(
                  "h-6 rounded-[2px] text-[11px] font-mono transition-colors",
                  activeFace === face
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                {face}
              </button>
            ))}
          </div>
          {renderFaceRow(activeFace, TWIN_PANORAMA_CUBE_FACES.indexOf(activeFace))}
        </>
      ) : (
        <div className="flex flex-col gap-1.5">
          {TWIN_PANORAMA_CUBE_FACES.map((face, idx) => renderFaceRow(face, idx))}
        </div>
      )}
    </div>
  )
}
