import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import type { AssetStrategy } from "./config"
import type { MdflowManifest } from "./manifest"

export interface ResolvedAsset {
  sourceAbsPath: string
  targetRelPath: string
  publicUrl: string
  hash: string
}

export interface AssetProcessResult {
  body: string
  assets: ResolvedAsset[]
  warnings: string[]
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"])

function isRemoteOrAbsoluteUrl(ref: string): boolean {
  return /^(https?:\/\/|data:|\/)/i.test(ref.trim())
}

function sanitizeStem(filePath: string): string {
  const stem = path.basename(filePath, path.extname(filePath))
  const clean = stem
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  return clean || "asset"
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p)
    return stat.isFile()
  } catch {
    return false
  }
}

async function findAssetFile(
  rawRef: string,
  noteAbsDir: string,
  searchDirs: string[],
): Promise<string | undefined> {
  const decoded = decodeURIComponent(rawRef.trim())
  const candidates = [
    path.resolve(noteAbsDir, decoded),
    ...searchDirs.map((dir) => path.resolve(dir, decoded)),
  ]
  for (const c of candidates) {
    if (await fileExists(c)) return c
  }

  // Obsidian-style shortest-name search across assetSearchDirs (1 level deep + recursive fallback)
  const targetBase = path.basename(decoded).toLowerCase()
  for (const root of searchDirs) {
    const found = await searchByBasename(root, targetBase)
    if (found) return found
  }
  return undefined
}

async function searchByBasename(dir: string, targetBaseLower: string): Promise<string | undefined> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === targetBaseLower) {
      return full
    }
    if (entry.isDirectory()) {
      const nested = await searchByBasename(full, targetBaseLower)
      if (nested) return nested
    }
  }
  return undefined
}

async function hashFileShort(absPath: string): Promise<string> {
  const buf = await fs.readFile(absPath)
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8)
}

/**
 * Resolves and rewrites local image embeds (`![[img.png]]` and `![alt](img.png)`),
 * deduplicating by content SHA-256 hash.
 */
export async function processNoteAssets(params: {
  body: string
  canonicalId: string
  noteAbsDir: string
  assetSearchDirs: string[]
  assetsPublicPrefix: string
  strategy: AssetStrategy
  sourceRelPath: string
}): Promise<AssetProcessResult> {
  const {
    body,
    canonicalId,
    noteAbsDir,
    assetSearchDirs,
    assetsPublicPrefix,
    strategy,
    sourceRelPath,
  } = params

  const warnings: string[] = []
  const assetsByTarget = new Map<string, ResolvedAsset>()
  const prefix = assetsPublicPrefix.replace(/\/+$/, "")

  async function resolveAndRegister(rawRef: string): Promise<ResolvedAsset | undefined> {
    if (isRemoteOrAbsoluteUrl(rawRef)) return undefined
    const ext = path.extname(rawRef.split("?")[0].split("#")[0]).toLowerCase()
    if (!IMAGE_EXTS.has(ext)) return undefined

    const abs = await findAssetFile(rawRef, noteAbsDir, assetSearchDirs)
    if (!abs) {
      warnings.push(`${sourceRelPath}: image asset not found: ${rawRef}`)
      return undefined
    }
    const hash = await hashFileShort(abs)
    const stem = sanitizeStem(abs)
    const filename = `${stem}-${hash}${ext}`
    const targetRelPath =
      strategy === "per-post" ? path.posix.join(canonicalId, filename) : filename
    const publicUrl = `${prefix}/${targetRelPath}`

    const resolved: ResolvedAsset = {
      sourceAbsPath: abs,
      targetRelPath,
      publicUrl,
      hash,
    }
    assetsByTarget.set(targetRelPath, resolved)
    return resolved
  }

  // Split by fenced code blocks so we never rewrite code examples
  const segments = body.split(/(```[\s\S]*?```)/g)
  const outSegments: string[] = []

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (i % 2 === 1) {
      outSegments.push(seg)
      continue
    }

    // 1. Obsidian image embeds: ![[path/to/image.png|alt or size]]
    let current = await replaceAsync(seg, /!\[\[([^\]\n]+)\]\]/g, async (full, inner: string) => {
      const [rawRef, meta] = inner.split("|")
      const resolved = await resolveAndRegister(rawRef)
      if (!resolved) return full
      const alt = meta && !/^\d+(x\d+)?$/.test(meta.trim()) ? meta.trim() : ""
      return `![${alt}](${resolved.publicUrl})`
    })

    // 2. Standard Markdown images: ![alt](path/to/image.png)
    current = await replaceAsync(
      current,
      /!\[([^\]]*)\]\(([^)\n]+)\)/g,
      async (full, alt: string, rawTarget: string) => {
        const cleanRef = rawTarget.trim().replace(/^<|>$/g, "").split(/\s+/)[0]
        const resolved = await resolveAndRegister(cleanRef)
        if (!resolved) return full
        return `![${alt}](${resolved.publicUrl})`
      },
    )

    outSegments.push(current)
  }

  return {
    body: outSegments.join(""),
    assets: [...assetsByTarget.values()],
    warnings,
  }
}

async function replaceAsync(
  str: string,
  regex: RegExp,
  replacer: (...args: string[]) => Promise<string>,
): Promise<string> {
  const matches: Array<{ start: number; end: number; args: string[] }> = []
  let m: RegExpExecArray | null
  const re = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g")
  while ((m = re.exec(str)) !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length, args: [...m] })
  }
  if (matches.length === 0) return str

  const replacements = await Promise.all(matches.map((item) => replacer(...item.args)))
  let result = ""
  let cursor = 0
  for (let i = 0; i < matches.length; i++) {
    result += str.slice(cursor, matches[i].start) + replacements[i]
    cursor = matches[i].end
  }
  result += str.slice(cursor)
  return result
}

/**
 * Computes mdflow-managed assets that were previously tracked in manifest
 * but are no longer referenced by ANY currently published note.
 */
export function findOrphanAssets(
  previousManifest: MdflowManifest,
  nextManifest: MdflowManifest,
): string[] {
  const prevRefs = new Set<string>()
  for (const entry of Object.values(previousManifest.entries)) {
    for (const a of entry.assets) prevRefs.add(a)
  }
  const activeRefs = new Set<string>()
  for (const entry of Object.values(nextManifest.entries)) {
    if (entry.status !== "published") continue
    for (const a of entry.assets) activeRefs.add(a)
  }
  return [...prevRefs].filter((a) => !activeRefs.has(a)).sort()
}
