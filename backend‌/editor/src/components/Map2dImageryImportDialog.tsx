import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type {
  WhaleMap2dConfig,
  WhaleMapImageryProtocol,
  WhaleMapTiandituLayer,
} from "@/lib/whaleMap2dRuntime"

export type Map2dImageryImportDialogProps = {
  open: boolean
  initialConfig: WhaleMap2dConfig
  onOpenChange: (open: boolean) => void
  onImport: (patch: Partial<WhaleMap2dConfig>) => void
}

export function Map2dImageryImportDialog({
  open,
  initialConfig,
  onOpenChange,
  onImport,
}: Map2dImageryImportDialogProps) {
  const [protocol, setProtocol] = useState<WhaleMapImageryProtocol>(
    initialConfig.imageryProtocol === "default" ? "url-template" : initialConfig.imageryProtocol,
  )
  const [tiandituLayer, setTiandituLayer] = useState<WhaleMapTiandituLayer>(
    initialConfig.tiandituLayer,
  )
  const [tiandituKey, setTiandituKey] = useState(initialConfig.tiandituKey)
  const [mapboxToken, setMapboxToken] = useState(initialConfig.mapboxAccessToken)
  const [mapboxStyle, setMapboxStyle] = useState(initialConfig.mapboxStyleUrl)
  const [serviceUrl, setServiceUrl] = useState(initialConfig.customServiceUrl)
  const prevOpenRef = useRef(open)

  // Reset draft fields whenever a persistently mounted dialog opens for a (possibly different) layer.
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setProtocol(
        initialConfig.imageryProtocol === "default"
          ? "url-template"
          : initialConfig.imageryProtocol,
      )
      setTiandituLayer(initialConfig.tiandituLayer)
      setTiandituKey(initialConfig.tiandituKey)
      setMapboxToken(initialConfig.mapboxAccessToken)
      setMapboxStyle(initialConfig.mapboxStyleUrl)
      setServiceUrl(initialConfig.customServiceUrl)
    }
    prevOpenRef.current = open
  }, [open, initialConfig])

  const submit = () => {
    onImport({
      showImagery: true,
      imageryProtocol: protocol,
      tiandituLayer,
      tiandituKey: tiandituKey.trim(),
      mapboxAccessToken: mapboxToken.trim(),
      mapboxStyleUrl: mapboxStyle.trim() || "mapbox://styles/mapbox/dark-v11",
      customServiceUrl: serviceUrl.trim(),
    })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>导入影像服务</DialogTitle>
          <DialogDescription>
            支持 URL 模板、天地图 WMTS、Mapbox MVT、OGC WMS、ArcGIS Rest 与超图 SuperMap Rest，经后端安全代理缓存后由 Rust/WASM 渲染。
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={protocol}
          onValueChange={(val) => setProtocol(val as WhaleMapImageryProtocol)}
          className="flex flex-col gap-3"
        >
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="url-template">URL模板</TabsTrigger>
            <TabsTrigger value="tianditu-wmts">天地图 WMTS</TabsTrigger>
            <TabsTrigger value="mapbox-mvt">Mapbox</TabsTrigger>
          </TabsList>
          <div className="flex items-center gap-1.5">
            {(
              [
                ["wms", "WMS"],
                ["arcgis", "ArcGIS Rest"],
                ["supermap", "SuperMap Rest"],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                type="button"
                variant={protocol === id ? "default" : "outline"}
                size="xs"
                onClick={() => setProtocol(id)}
              >
                {label}
              </Button>
            ))}
          </div>

          <TabsContent value="url-template">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="map2d-url-template">XYZ / TMS 模板地址</FieldLabel>
                <Input
                  id="map2d-url-template"
                  value={serviceUrl}
                  onChange={(e) => setServiceUrl(e.target.value)}
                  placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FieldDescription>
                  支持占位符 `{`z`}`, `{`x`}`, `{`y`}`, `{`-y`}` (TMS), `{`token`}`。
                </FieldDescription>
              </Field>
            </FieldGroup>
          </TabsContent>

          <TabsContent value="tianditu-wmts">
            <FieldGroup>
              <Field>
                <FieldLabel>图层类型</FieldLabel>
                <Select
                  value={tiandituLayer}
                  onValueChange={(v) => setTiandituLayer(v as WhaleMapTiandituLayer)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="vec_w">矢量底图 (vec_w)</SelectItem>
                      <SelectItem value="img_w">影像底图 (img_w)</SelectItem>
                      <SelectItem value="ter_w">地形底图 (ter_w)</SelectItem>
                      <SelectItem value="cva_w">矢量注记 (cva_w)</SelectItem>
                      <SelectItem value="cia_w">影像注记 (cia_w)</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="map2d-tdt-tk">天地图 API Key (tk)</FieldLabel>
                <Input
                  id="map2d-tdt-tk"
                  value={tiandituKey}
                  onChange={(e) => setTiandituKey(e.target.value)}
                  placeholder="输入天地图开发者密钥"
                />
              </Field>
            </FieldGroup>
          </TabsContent>

          <TabsContent value="mapbox-mvt">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="map2d-mb-style">样式地址</FieldLabel>
                <Input
                  id="map2d-mb-style"
                  value={mapboxStyle}
                  onChange={(e) => setMapboxStyle(e.target.value)}
                  placeholder="mapbox://styles/mapbox/dark-v11"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="map2d-mb-token">Access Token</FieldLabel>
                <Input
                  id="map2d-mb-token"
                  value={mapboxToken}
                  onChange={(e) => setMapboxToken(e.target.value)}
                  placeholder="pk.eyJ1..."
                />
              </Field>
            </FieldGroup>
          </TabsContent>

          {(protocol === "wms" || protocol === "arcgis" || protocol === "supermap") && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="map2d-rest-url">
                  {protocol === "wms"
                    ? "WMS GetMap 地址"
                    : protocol === "arcgis"
                      ? "ArcGIS MapServer Tile 地址"
                      : "SuperMap REST Tile 地址"}
                </FieldLabel>
                <Input
                  id="map2d-rest-url"
                  value={serviceUrl}
                  onChange={(e) => setServiceUrl(e.target.value)}
                  placeholder={
                    protocol === "wms"
                      ? "https://example.com/wms?SERVICE=WMS&REQUEST=GetMap&BBOX={bbox-epsg-3857}&WIDTH={width}&HEIGHT={height}"
                      : "/api/map2d/tile/satellite/{z}/{x}/{y}"
                  }
                />
              </Field>
            </FieldGroup>
          )}
        </Tabs>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={submit}>
            应用影像服务
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
