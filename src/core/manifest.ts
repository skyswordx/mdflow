import fs from "node:fs/promises"
import path from "node:path"
import type { PublishStatus } from "./config"

export interface ManifestEntry {
  canonicalId: string
  sourceRelPath: string
  publishedRelPath: string
  status: Extract<PublishStatus, "published" | "withdrawn">
  date: string
  lastmod: string
  contentHash: string
  assets: string[]
  updatedAt: string
}

export interface MdflowManifest {
  version: 1
  entries: Record<string, ManifestEntry>
}

export function createEmptyManifest(): MdflowManifest {
  return { version: 1, entries: {} }
}

export async function loadManifest(stateFile: string): Promise<MdflowManifest> {
  try {
    const raw = await fs.readFile(stateFile, "utf8")
    const parsed = JSON.parse(raw) as MdflowManifest
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
      return parsed
    }
    return createEmptyManifest()
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return createEmptyManifest()
    }
    throw err
  }
}

export async function saveManifest(stateFile: string, manifest: MdflowManifest): Promise<void> {
  await fs.mkdir(path.dirname(stateFile), { recursive: true })
  const sortedEntries: Record<string, ManifestEntry> = {}
  for (const key of Object.keys(manifest.entries).sort()) {
    sortedEntries[key] = manifest.entries[key]
  }
  const out: MdflowManifest = { version: 1, entries: sortedEntries }
  await fs.writeFile(stateFile, JSON.stringify(out, null, 2) + "\n", "utf8")
}
