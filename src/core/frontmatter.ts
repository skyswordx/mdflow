import crypto from "node:crypto"
import path from "node:path"
import { parseDocument, stringify } from "yaml"

export interface ParsedNote {
  hasFrontmatter: boolean
  data: Record<string, unknown>
  body: string
  rawFrontmatter: string
  eol: "\r\n" | "\n"
}

const FRONTMATTER_RE = /^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function parseNote(content: string): ParsedNote {
  const eol: "\r\n" | "\n" = content.includes("\r\n") ? "\r\n" : "\n"
  const match = content.match(FRONTMATTER_RE)
  if (!match) {
    return {
      hasFrontmatter: false,
      data: {},
      body: content,
      rawFrontmatter: "",
      eol,
    }
  }
  const rawFrontmatter = match[2]
  const doc = parseDocument(rawFrontmatter)
  const jsVal = doc.toJS()
  const data =
    jsVal && typeof jsVal === "object" && !Array.isArray(jsVal)
      ? (jsVal as Record<string, unknown>)
      : {}
  const body = content.slice(match[0].length)
  return {
    hasFrontmatter: true,
    data,
    body,
    rawFrontmatter,
    eol,
  }
}

/**
 * Losslessly updates specified frontmatter keys in a source note while preserving
 * existing YAML comments, formatting, and untouched key ordering.
 */
export function updateSourceFrontmatter(
  rawContent: string,
  updates: Record<string, unknown>,
): string {
  const parsed = parseNote(rawContent)
  const eol = parsed.eol

  if (!parsed.hasFrontmatter) {
    const yamlBlock = stringify(updates).trimEnd().replace(/\n/g, eol)
    return `---${eol}${yamlBlock}${eol}---${eol}${parsed.body}`
  }

  const doc = parseDocument(parsed.rawFrontmatter)
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) continue
    doc.set(key, value)
  }
  const updatedYaml = doc.toString().trimEnd().replace(/\r?\n/g, eol)
  return `---${eol}${updatedYaml}${eol}---${eol}${parsed.body}`
}

/**
 * Serializes a clean public Markdown file with private fields stripped.
 */
export function serializePublicNote(
  data: Record<string, unknown>,
  body: string,
  privateFields: string[],
): string {
  const publicData: Record<string, unknown> = {}
  const hidden = new Set(privateFields)
  for (const [k, v] of Object.entries(data)) {
    if (!hidden.has(k) && v !== undefined) {
      publicData[k] = v
    }
  }
  const yamlBlock = stringify(publicData).trimEnd()
  return `---\n${yamlBlock}\n---\n${body}`
}

/**
 * Deterministic SHA-256 content hash of normalized note body + public metadata
 * (title, tags, description) so whitespace/EOL jitter never causes false lastmod bumps.
 */
export function computeContentHash(body: string, data: Record<string, unknown>): string {
  const normalizedBody = body.replace(/\r\n/g, "\n").trim()
  const stableMeta = {
    title: data.title ?? "",
    tags: Array.isArray(data.tags) ? data.tags : [],
    description: data.description ?? "",
  }
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stableMeta))
    .update("\n---\n")
    .update(normalizedBody)
    .digest("hex")
    .slice(0, 16)
}

/**
 * Generates a stable, URL-safe canonical_id from filename/title when not yet set.
 */
export function generateCanonicalId(relPath: string, title?: string): string {
  const base = (title && title.trim()) || path.basename(relPath, path.extname(relPath))
  const slug = base
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  if (slug.length > 0) return slug
  const shortHash = crypto.createHash("sha256").update(relPath).digest("hex").slice(0, 8)
  return `note-${shortHash}`
}

export function formatIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function normalizeDateValue(value: unknown): string | undefined {
  if (!value) return undefined
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatIsoDate(value)
  }
  const str = String(value).trim()
  return str.length > 0 ? str : undefined
}
