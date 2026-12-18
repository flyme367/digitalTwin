import type { WidgetConfig } from "./data/editor";
export interface SceneNode {
  id: string; name: string; type: "widget"; color: string;
  widget?: WidgetConfig; data?: Record<string, unknown>;
  boxSize?: { x: number; y: number; z: number };
  interactions?: Array<Record<string, unknown>>;
}
export interface FlatInstance {
  id: string; kind: string; locked?: boolean; pos: [number, number, number];
  size: [number, number, number]; rotY: number; rotation?: [number, number, number];
  color: [number, number, number]; modelId?: string; terrain?: unknown; water?: unknown; to?: [number, number, number];
}
