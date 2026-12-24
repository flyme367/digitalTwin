import type { PublishedProjectPayload } from "@/lib/publishedProjectDecoder"

export type PublishedProjectDecoder = (bytes: ArrayBuffer) => PublishedProjectPayload

let registeredDecoder: PublishedProjectDecoder | null = null

/** Registers the DTPJ decoder so DTPC wire helpers stay decoupled from the heavy scene bundle. */
export function registerPublishedProjectDecoder(decoder: PublishedProjectDecoder): void {
  registeredDecoder = decoder
}

export function getPublishedProjectDecoder(): PublishedProjectDecoder | null {
  return registeredDecoder
}
