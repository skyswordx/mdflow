import path from "node:path"
import type { PrivateLinkPolicy } from "./config"

export interface PublicNoteIndexEntry {
  canonicalId: string
  relPath: string
  stem: string
  title?: string
}

export interface LinkTransformResult {
  body: string
  warnings: string[]
  errors: string[]
}

/**
 * Transforms Obsidian wikilinks `[[target#heading|alias]]` outside fenced code blocks:
 * - Public target -> rewrites to `[[canonicalId#heading|alias]]`
 * - Private/missing target -> applies `privateLinkPolicy` ("strip" | "warn" | "error")
 * Note: Embeds `![[...]]` are untouched here (handled by assets.ts).
 */
export function transformWikilinks(
  body: string,
  publicIndex: PublicNoteIndexEntry[],
  policy: PrivateLinkPolicy,
  sourceRelPath: string,
): LinkTransformResult {
  const warnings: string[] = []
  const errors: string[] = []

  const lookup = new Map<string, PublicNoteIndexEntry>()
  for (const entry of publicIndex) {
    const noExt = entry.relPath.replace(/\.md$/i, "").replace(/\\/g, "/")
    lookup.set(entry.canonicalId.toLowerCase(), entry)
    lookup.set(entry.stem.toLowerCase(), entry)
    lookup.set(noExt.toLowerCase(), entry)
    if (entry.title) {
      lookup.set(entry.title.trim().toLowerCase(), entry)
    }
  }

  // Split by fenced code blocks so we never rewrite links inside ```...```
  const segments = body.split(/(```[\s\S]*?```)/g)
  const wikilinkRe = /(!)?\[\[([^\]\n]+)\]\]/g

  const transformed = segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg // inside fenced code block
      return seg.replace(wikilinkRe, (full, bang: string | undefined, inner: string) => {
        if (bang === "!") return full // embed (image/transclusion), handled elsewhere

        const [rawTargetPart, aliasPart] = inner.split("|")
        const [rawTarget, heading] = rawTargetPart.split("#")
        const targetTrimmed = rawTarget.trim()
        if (!targetTrimmed) return full // same-page anchor [[#Heading]]

        const normalizedKey = targetTrimmed
          .replace(/\.md$/i, "")
          .replace(/\\/g, "/")
          .toLowerCase()
        const baseKey = path.basename(normalizedKey)
        const matched = lookup.get(normalizedKey) ?? lookup.get(baseKey)

        if (matched) {
          const hashPart = heading ? `#${heading.trim()}` : ""
          const display = aliasPart?.trim()
          return display
            ? `[[${matched.canonicalId}${hashPart}|${display}]]`
            : `[[${matched.canonicalId}${hashPart}]]`
        }

        const label = aliasPart?.trim() || path.basename(targetTrimmed)
        const msg = `${sourceRelPath}: wikilink [[${inner}]] points to an unpublished/private note`
        if (policy === "error") {
          errors.push(msg)
          return full
        }
        if (policy === "warn") {
          warnings.push(`${msg} (kept as-is)`)
          return full
        }
        // policy === "strip"
        warnings.push(`${msg} (stripped to plain text "${label}")`)
        return label
      })
    })
    .join("")

  return { body: transformed, warnings, errors }
}
