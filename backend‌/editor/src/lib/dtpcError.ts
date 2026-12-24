import { ByteBuffer } from "flatbuffers"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
} from "@/lib/generated/project-catalog/project_catalog"

export const DTPC_CONTENT_TYPE = "application/x-flatbuffers"

/** Decodes a DTPC `Error` envelope message without pulling scene/DTPJ decoders into light bundles. */
export function decodeDtpcErrorMessage(bytes: ArrayBuffer): string | null {
  if (bytes.byteLength < 8) return null
  try {
    const bb = new ByteBuffer(new Uint8Array(bytes))
    if (!ProjectCatalogEnvelope.bufferHasIdentifier(bb)) return null
    const env = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb)
    if (env.kind() === CatalogMessageKind.Error) {
      return env.errorMessage() ?? null
    }
    return null
  } catch {
    return null
  }
}
