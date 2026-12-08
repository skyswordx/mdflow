import fs from "node:fs/promises"
import path from "node:path"
import { parse as parseYaml } from "yaml"
import { z } from "zod"

export const PublishStatusSchema = z.enum(["draft", "ready", "published", "withdrawn"])
export type PublishStatus = z.infer<typeof PublishStatusSchema>

export const PrivateLinkPolicySchema = z.enum(["strip", "warn", "error"])
export type PrivateLinkPolicy = z.infer<typeof PrivateLinkPolicySchema>

export const AssetStrategySchema = z.enum(["content-hash", "per-post"])
export type AssetStrategy = z.infer<typeof AssetStrategySchema>

export const HookListSchema = z.array(z.string()).default([])

export const MdflowConfigSchema = z.object({
  version: z.literal(1).default(1),
  source: z.object({
    /** Root directory containing source Markdown notes (e.g. ../AAA/Notes) */
    notesDir: z.string().min(1),
    /** Optional additional roots to search when resolving relative/Obsidian image attachments */
    assetSearchDirs: z.array(z.string()).default([]),
    /** Glob-like directory names to ignore while scanning */
    ignoreDirs: z.array(z.string()).default([".obsidian", ".git", "node_modules", ".trash"]),
  }),
  target: z.object({
    /** Target adapter ("quartz" | "generic") */
    adapter: z.enum(["quartz", "generic"]).default("quartz"),
    /** Root directory of the target blog repository */
    siteDir: z.string().min(1),
    /** Relative path inside siteDir where published posts are written (e.g. content/blog) */
    postsDir: z.string().default("content/blog"),
    /** Relative path inside siteDir where mdflow-managed assets are written (e.g. content/img/mdflow) */
    assetsDir: z.string().default("content/img/mdflow"),
    /** Public URL prefix used when rewriting image links (e.g. /img/mdflow) */
    assetsPublicPrefix: z.string().default("/img/mdflow"),
  }),
  frontmatter: z
    .object({
      statusField: z.string().default("publish_status"),
      idField: z.string().default("canonical_id"),
      createdField: z.string().default("date"),
      modifiedField: z.string().default("lastmod"),
      /** Fields stripped from public output (never leaked to public blog) */
      privateFields: z.array(z.string()).default(["publish_status", "private_notes"]),
      /** Write back canonical_id / date / lastmod / published status to source note */
      writeBackSource: z.boolean().default(true),
    })
    .default({}),
  links: z
    .object({
      /** How to handle wikilinks pointing to unpublished/private notes */
      privateLinkPolicy: PrivateLinkPolicySchema.default("strip"),
    })
    .default({}),
  assets: z
    .object({
      strategy: AssetStrategySchema.default("content-hash"),
      cleanupOrphans: z.boolean().default(true),
    })
    .default({}),
  stateFile: z.string().default(".mdflow-state.json"),
  hooks: z
    .object({
      beforeSync: HookListSchema,
      afterSync: HookListSchema,
      verify: HookListSchema,
      deploy: HookListSchema,
    })
    .default({}),
})

export type MdflowConfig = z.infer<typeof MdflowConfigSchema>

export interface ResolvedMdflowConfig extends MdflowConfig {
  configPath: string
  baseDir: string
  resolved: {
    notesDir: string
    assetSearchDirs: string[]
    siteDir: string
    postsDir: string
    assetsDir: string
    stateFile: string
  }
}

export async function loadConfig(configPath: string): Promise<ResolvedMdflowConfig> {
  const absConfigPath = path.resolve(configPath)
  const raw = await fs.readFile(absConfigPath, "utf8")
  const parsed = parseYaml(raw)
  const cfg = MdflowConfigSchema.parse(parsed)
  const baseDir = path.dirname(absConfigPath)

  const resolveFromBase = (p: string) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p))
  const siteDir = resolveFromBase(cfg.target.siteDir)
  const notesDir = resolveFromBase(cfg.source.notesDir)

  return {
    ...cfg,
    configPath: absConfigPath,
    baseDir,
    resolved: {
      notesDir,
      assetSearchDirs: [
        notesDir,
        ...cfg.source.assetSearchDirs.map((d) => resolveFromBase(d)),
      ],
      siteDir,
      postsDir: path.resolve(siteDir, cfg.target.postsDir),
      assetsDir: path.resolve(siteDir, cfg.target.assetsDir),
      stateFile: resolveFromBase(cfg.stateFile),
    },
  }
}
