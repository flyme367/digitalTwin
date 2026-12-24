/**
 * Publish-only realtime bundle entry (`publish/dist/realtime.js`).
 *
 * Intentionally kept separate from `publishedBoard.ts` so the editor bundle never imports
 * `realtimeWire.ts` or `realtimeClient.ts`.
 */

export {
  PublishRealtimeClient,
  type PublishRealtimeClientOptions,
  type RealtimeConnectionState,
  type RealtimeDiscoveryInfo,
  type RealtimeTransportKind,
} from "@/lib/realtimeClient"
export { DataFeedKind } from "@/lib/generated/data-feed/data_feed"
export {
  DtrtLane,
  REALTIME_WS_SUBPROTOCOL,
  applyColumnarPatch,
  columnarFrameToResolvedTable,
  decodeDtdfEnvelope,
  decodeDtrtFrame,
  internHash64,
  internNodeHash64,
} from "@/lib/realtimeWire"
export type { ResolvedTable } from "@/lib/data/tableParser"
