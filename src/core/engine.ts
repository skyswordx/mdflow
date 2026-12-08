import fs from "node:fs/promises"
import path from "node:path"
import { PublishStatusSchema, type PublishStatus, type ResolvedMdflowConfig } from "./config"
import {
  computeContentHash,
  formatIsoDate,
  generateCanonicalId,
  normalizeDateValue,
  parseNote,
  serializePublicNote,
  updateSourceFrontmatter,
} from "./frontmatter"
import { loadManifest, saveManifest, type ManifestEntry, type MdflowManifest } from "./manifest"
import { evaluateStateTransition, type PlanActionKind } from "./state-machine"
import { transformWikilinks, type PublicNoteIndexEntry } from "./links"
import { findOrphanAssets, processNoteAssets, type ResolvedAsset } from "./assets"
import type { TargetAdapter } from "../adapters/base"
import { runHookCommands } from "../hooks/runner"

export interface ScannedNote {
  absPath: string
  relPath: string
  rawContent: string
  status: PublishStatus
  canonicalId: string
  hasCanonicalIdInSource: boolean
  title?: string
  sourceDate?: string
  sourceLastmod?: string
  data: Record<string, unknown>
  body: string
  contentHash: string
}

export interface PlannedItem {
  action: PlanActionKind
  canonicalId: string
  sourceRelPath: string
  publishedRelPath: string
  date: string
  lastmod: string
  nextSourceStatus: PublishStatus
  shouldWriteBackSource: boolean
  reason: string
  note?: ScannedNote
  renderedPublicContent?: string
  assets: ResolvedAsset[]
}

export interface SyncPlan {
  items: PlannedItem[]
  orphanAssets: string[]
  warnings: string[]
  errors: string[]
  nextManifest: MdflowManifest
}

export interface SyncOptions {
  dryRun?: boolean
  runHooks?: boolean
  deploy?: boolean
  now?: Date
}

async function walkMarkdownFiles(dir: string, ignoreDirs: Set<string>, root: string): Promise<string[]> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return []
    throw err
  }
  const out: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name) || entry.name.startsWith(".")) continue
      out.push(...(await walkMarkdownFiles(path.join(dir, entry.name), ignoreDirs, root)))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      out.push(path.join(dir, entry.name))
    }
  }
  return out.sort()
}

export async function scanNotes(cfg: ResolvedMdflowConfig): Promise<{
  notes: ScannedNote[]
  warnings: string[]
}> {
  const ignoreDirs = new Set(cfg.source.ignoreDirs)
  const files = await walkMarkdownFiles(cfg.resolved.notesDir, ignoreDirs, cfg.resolved.notesDir)
  const notes: ScannedNote[] = []
  const warnings: string[] = []

  const { statusField, idField, createdField, modifiedField } = cfg.frontmatter

  for (const absPath of files) {
    const relPath = path.relative(cfg.resolved.notesDir, absPath).replace(/\\/g, "/")
    const rawContent = await fs.readFile(absPath, "utf8")
    const parsed = parseNote(rawContent)

    const rawStatus = parsed.data[statusField]
    if (rawStatus === undefined || rawStatus === null || rawStatus === "") {
      // Notes without publish_status are untouched private notes (implicitly draft)
      continue
    }

    const parsedStatus = PublishStatusSchema.safeParse(String(rawStatus).trim())
    if (!parsedStatus.success) {
      warnings.push(`${relPath}: invalid ${statusField}="${String(rawStatus)}" (skipped)`)
      continue
    }

    const title = typeof parsed.data.title === "string" ? parsed.data.title : undefined
    const rawId = parsed.data[idField]
    const hasCanonicalIdInSource = typeof rawId === "string" && rawId.trim().length > 0
    const canonicalId = hasCanonicalIdInSource
      ? rawId.trim()
      : generateCanonicalId(relPath, title)

    notes.push({
      absPath,
      relPath,
      rawContent,
      status: parsedStatus.data,
      canonicalId,
      hasCanonicalIdInSource,
      title,
      sourceDate: normalizeDateValue(parsed.data[createdField]),
      sourceLastmod: normalizeDateValue(parsed.data[modifiedField]),
      data: parsed.data,
      body: parsed.body,
      contentHash: computeContentHash(parsed.body, parsed.data),
    })
  }

  return { notes, warnings }
}

export async function buildPlan(
  cfg: ResolvedMdflowConfig,
  adapter: TargetAdapter,
  now: Date = new Date(),
): Promise<SyncPlan> {
  const today = formatIsoDate(now)
  const prevManifest = await loadManifest(cfg.resolved.stateFile)
  const nextManifest: MdflowManifest = {
    version: 1,
    entries: { ...prevManifest.entries },
  }

  const { notes, warnings } = await scanNotes(cfg)
  const errors: string[] = []

  // Detect duplicate canonical_id across source notes
  const seenIds = new Map<string, string>()
  for (const note of notes) {
    const prev = seenIds.get(note.canonicalId)
    if (prev) {
      errors.push(
        `Duplicate canonical_id "${note.canonicalId}" in "${prev}" and "${note.relPath}"`,
      )
    }
    seenIds.set(note.canonicalId, note.relPath)
  }

  // Build public note index (all notes that will be published after this sync)
  const publicIndex: PublicNoteIndexEntry[] = notes
    .filter((n) => n.status === "ready" || n.status === "published")
    .map((n) => ({
      canonicalId: n.canonicalId,
      relPath: n.relPath,
      stem: path.basename(n.relPath, ".md"),
      title: n.title,
    }))

  const items: PlannedItem[] = []
  const seenInScan = new Set<string>()

  for (const note of notes) {
    seenInScan.add(note.canonicalId)
    const existing = prevManifest.entries[note.canonicalId]
    const decision = evaluateStateTransition({
      status: note.status,
      canonicalId: note.canonicalId,
      hasCanonicalIdInSource: note.hasCanonicalIdInSource,
      sourceDate: note.sourceDate,
      sourceLastmod: note.sourceLastmod,
      contentHash: note.contentHash,
      existing,
      today,
    })

    const publishedRelPath = adapter.getPostRelPath(note.canonicalId)
    let renderedPublicContent: string | undefined
    let assets: ResolvedAsset[] = []

    if (
      decision.action === "create" ||
      decision.action === "update" ||
      decision.action === "republish"
    ) {
      // 1. Transform wikilinks (strip/warn/error on private targets, rewrite public targets)
      const linkRes = transformWikilinks(
        note.body,
        publicIndex,
        cfg.links.privateLinkPolicy,
        note.relPath,
      )
      warnings.push(...linkRes.warnings)
      errors.push(...linkRes.errors)

      // 2. Resolve & deduplicate local image assets
      const assetRes = await processNoteAssets({
        body: linkRes.body,
        canonicalId: note.canonicalId,
        noteAbsDir: path.dirname(note.absPath),
        assetSearchDirs: cfg.resolved.assetSearchDirs,
        assetsPublicPrefix: cfg.target.assetsPublicPrefix,
        strategy: cfg.assets.strategy,
        sourceRelPath: note.relPath,
      })
      warnings.push(...assetRes.warnings)
      assets = assetRes.assets

      // 3. Build public frontmatter & content via adapter
      const publicData: Record<string, unknown> = {
        ...note.data,
        [cfg.frontmatter.idField]: note.canonicalId,
        [cfg.frontmatter.createdField]: decision.date,
        [cfg.frontmatter.modifiedField]: decision.lastmod,
      }
      if (!publicData.title) {
        publicData.title = path.basename(note.relPath, ".md")
      }
      const adapted = adapter.transformNote({
        canonicalId: note.canonicalId,
        frontmatter: publicData,
        body: assetRes.body,
      })
      renderedPublicContent = serializePublicNote(
        adapted.frontmatter,
        adapted.body,
        cfg.frontmatter.privateFields,
      )

      nextManifest.entries[note.canonicalId] = {
        canonicalId: note.canonicalId,
        sourceRelPath: note.relPath,
        publishedRelPath,
        status: "published",
        date: decision.date,
        lastmod: decision.lastmod,
        contentHash: note.contentHash,
        assets: assets.map((a) => a.targetRelPath),
        updatedAt: now.toISOString(),
      }
    } else if (decision.action === "withdraw") {
      nextManifest.entries[note.canonicalId] = {
        canonicalId: note.canonicalId,
        sourceRelPath: note.relPath,
        publishedRelPath,
        status: "withdrawn",
        date: decision.date,
        lastmod: decision.lastmod,
        contentHash: existing?.contentHash ?? note.contentHash,
        assets: [],
        updatedAt: now.toISOString(),
      }
    } else if (existing && existing.status === "published" && existing.sourceRelPath !== note.relPath) {
      // Source file was renamed without content change -> update manifest mapping seamlessly!
      nextManifest.entries[note.canonicalId] = {
        ...existing,
        sourceRelPath: note.relPath,
        updatedAt: now.toISOString(),
      }
    }

    items.push({
      action: decision.action,
      canonicalId: note.canonicalId,
      sourceRelPath: note.relPath,
      publishedRelPath,
      date: decision.date,
      lastmod: decision.lastmod,
      nextSourceStatus: decision.nextSourceStatus,
      shouldWriteBackSource: decision.shouldWriteBackSource,
      reason: decision.reason,
      note,
      renderedPublicContent,
      assets,
    })
  }

  // Handle published notes whose source file was deleted or had publish_status removed
  for (const [canonicalId, entry] of Object.entries(prevManifest.entries)) {
    if (seenInScan.has(canonicalId)) continue
    if (entry.status !== "published") continue
    items.push({
      action: "withdraw",
      canonicalId,
      sourceRelPath: entry.sourceRelPath,
      publishedRelPath: entry.publishedRelPath,
      date: entry.date,
      lastmod: entry.lastmod,
      nextSourceStatus: "withdrawn",
      shouldWriteBackSource: false,
      reason: "source note removed or publish_status cleared; withdrawing public copy",
      assets: [],
    })
    nextManifest.entries[canonicalId] = {
      ...entry,
      status: "withdrawn",
      assets: [],
      updatedAt: now.toISOString(),
    }
  }

  const orphanAssets = cfg.assets.cleanupOrphans
    ? findOrphanAssets(prevManifest, nextManifest)
    : []

  return {
    items,
    orphanAssets,
    warnings,
    errors,
    nextManifest,
  }
}

export async function executeSync(
  cfg: ResolvedMdflowConfig,
  adapter: TargetAdapter,
  options: SyncOptions = {},
): Promise<SyncPlan> {
  const { dryRun = false, runHooks = true, deploy = false, now = new Date() } = options

  if (!dryRun && runHooks && cfg.hooks.beforeSync.length > 0) {
    await runHookCommands("beforeSync", cfg.hooks.beforeSync, cfg.resolved.siteDir)
  }

  const plan = await buildPlan(cfg, adapter, now)
  if (plan.errors.length > 0 || dryRun) {
    return plan
  }

  await fs.mkdir(cfg.resolved.postsDir, { recursive: true })
  await fs.mkdir(cfg.resolved.assetsDir, { recursive: true })

  for (const item of plan.items) {
    const targetPostAbs = path.resolve(cfg.resolved.postsDir, item.publishedRelPath)

    if (
      (item.action === "create" || item.action === "update" || item.action === "republish") &&
      item.renderedPublicContent !== undefined
    ) {
      await fs.mkdir(path.dirname(targetPostAbs), { recursive: true })
      await fs.writeFile(targetPostAbs, item.renderedPublicContent, "utf8")

      // Copy deduplicated assets
      for (const asset of item.assets) {
        const destAbs = path.resolve(cfg.resolved.assetsDir, asset.targetRelPath)
        await fs.mkdir(path.dirname(destAbs), { recursive: true })
        try {
          await fs.access(destAbs)
        } catch {
          await fs.copyFile(asset.sourceAbsPath, destAbs)
        }
      }
    } else if (item.action === "withdraw") {
      try {
        await fs.unlink(targetPostAbs)
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
      }
    }

    // Write back canonical_id / date / lastmod / status to source note
    if (cfg.frontmatter.writeBackSource && item.shouldWriteBackSource && item.note) {
      const updatedSource = updateSourceFrontmatter(item.note.rawContent, {
        [cfg.frontmatter.statusField]: item.nextSourceStatus,
        [cfg.frontmatter.idField]: item.canonicalId,
        [cfg.frontmatter.createdField]: item.date,
        [cfg.frontmatter.modifiedField]: item.lastmod,
      })
      if (updatedSource !== item.note.rawContent) {
        await fs.writeFile(item.note.absPath, updatedSource, "utf8")
      }
    }
  }

  // Clean up unreferenced orphan assets inside mdflow-managed assetsDir
  for (const orphanRel of plan.orphanAssets) {
    const orphanAbs = path.resolve(cfg.resolved.assetsDir, orphanRel)
    try {
      await fs.unlink(orphanAbs)
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
    }
  }

  await saveManifest(cfg.resolved.stateFile, plan.nextManifest)

  const hasChanges =
    plan.items.some((i) => i.action !== "skip") || plan.orphanAssets.length > 0

  if (runHooks) {
    if (cfg.hooks.afterSync.length > 0) {
      await runHookCommands("afterSync", cfg.hooks.afterSync, cfg.resolved.siteDir)
    }
    if (hasChanges && cfg.hooks.verify.length > 0) {
      await runHookCommands("verify", cfg.hooks.verify, cfg.resolved.siteDir)
    }
    if (deploy && hasChanges && cfg.hooks.deploy.length > 0) {
      await runHookCommands("deploy", cfg.hooks.deploy, cfg.resolved.siteDir)
    }
  }

  return plan
}
