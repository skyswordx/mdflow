import type { PublishStatus } from "./config"
import type { ManifestEntry } from "./manifest"

export type PlanActionKind = "create" | "update" | "republish" | "withdraw" | "skip"

export interface StateDecision {
  action: PlanActionKind
  nextSourceStatus: PublishStatus
  date: string
  lastmod: string
  reason: string
  /** True if source frontmatter needs write-back (status, canonical_id, date, or lastmod) */
  shouldWriteBackSource: boolean
}

export interface StateInput {
  status: PublishStatus
  canonicalId: string
  hasCanonicalIdInSource: boolean
  sourceDate?: string
  sourceLastmod?: string
  contentHash: string
  existing?: ManifestEntry
  today: string
}

/**
 * Pure 4-state transition engine:
 *   draft     -> never published (skip)
 *   ready     -> publish (create | republish | update), lock `date`, transition source -> published
 *   published -> incremental content-hash diff; update `lastmod` only when content changed
 *   withdrawn -> remove public output if currently published, while preserving `canonical_id` & `date`
 */
export function evaluateStateTransition(input: StateInput): StateDecision {
  const {
    status,
    hasCanonicalIdInSource,
    sourceDate,
    sourceLastmod,
    contentHash,
    existing,
    today,
  } = input

  // Immutable original publish date: prefer source frontmatter, fall back to manifest history, else today.
  const lockedDate = sourceDate ?? existing?.date ?? today

  if (status === "draft") {
    return {
      action: "skip",
      nextSourceStatus: "draft",
      date: lockedDate,
      lastmod: sourceLastmod ?? existing?.lastmod ?? lockedDate,
      reason: "draft (not ready for publication)",
      shouldWriteBackSource: false,
    }
  }

  if (status === "withdrawn") {
    if (existing && existing.status === "published") {
      return {
        action: "withdraw",
        nextSourceStatus: "withdrawn",
        date: lockedDate,
        lastmod: existing.lastmod,
        reason: "withdrawn by author; removing public copy while preserving canonical_id and date",
        shouldWriteBackSource: !hasCanonicalIdInSource || !sourceDate,
      }
    }
    return {
      action: "skip",
      nextSourceStatus: "withdrawn",
      date: lockedDate,
      lastmod: sourceLastmod ?? existing?.lastmod ?? lockedDate,
      reason: "already withdrawn",
      shouldWriteBackSource: false,
    }
  }

  if (status === "ready") {
    if (!existing) {
      return {
        action: "create",
        nextSourceStatus: "published",
        date: lockedDate,
        lastmod: lockedDate,
        reason: "initial publication",
        shouldWriteBackSource: true,
      }
    }

    const contentChanged = existing.contentHash !== contentHash
    if (existing.status === "withdrawn") {
      // Edge case: edited while withdrawn -> preserve original `date`, bump `lastmod` if body changed!
      const nextLastmod = contentChanged ? today : existing.lastmod
      return {
        action: "republish",
        nextSourceStatus: "published",
        date: lockedDate,
        lastmod: nextLastmod,
        reason: contentChanged
          ? "republished after withdrawal with content edits (date preserved, lastmod updated)"
          : "republished after withdrawal without content edits (date & lastmod preserved)",
        shouldWriteBackSource: true,
      }
    }

    // Already published in manifest, re-marked ready
    const nextLastmod = contentChanged ? today : existing.lastmod
    return {
      action: contentChanged ? "update" : "skip",
      nextSourceStatus: "published",
      date: lockedDate,
      lastmod: nextLastmod,
      reason: contentChanged ? "content updated" : "already up-to-date (status normalized to published)",
      shouldWriteBackSource: true,
    }
  }

  // status === "published"
  if (!existing) {
    return {
      action: "create",
      nextSourceStatus: "published",
      date: lockedDate,
      lastmod: sourceLastmod ?? lockedDate,
      reason: "published note missing from manifest; syncing to target",
      shouldWriteBackSource: !hasCanonicalIdInSource || !sourceDate || !sourceLastmod,
    }
  }

  if (existing.status === "withdrawn") {
    const contentChanged = existing.contentHash !== contentHash
    return {
      action: "republish",
      nextSourceStatus: "published",
      date: lockedDate,
      lastmod: contentChanged ? today : existing.lastmod,
      reason: "restored from withdrawn state",
      shouldWriteBackSource: contentChanged || !hasCanonicalIdInSource || !sourceDate,
    }
  }

  const contentChanged = existing.contentHash !== contentHash
  if (contentChanged) {
    return {
      action: "update",
      nextSourceStatus: "published",
      date: lockedDate,
      lastmod: today,
      reason: "content hash changed; refreshing public copy and lastmod",
      shouldWriteBackSource: true,
    }
  }

  return {
    action: "skip",
    nextSourceStatus: "published",
    date: lockedDate,
    lastmod: existing.lastmod,
    reason: "unchanged",
    shouldWriteBackSource: !hasCanonicalIdInSource || !sourceDate || !sourceLastmod,
  }
}
