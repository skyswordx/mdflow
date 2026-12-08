export {
  loadConfig,
  MdflowConfigSchema,
  PublishStatusSchema,
  PrivateLinkPolicySchema,
  AssetStrategySchema,
  type MdflowConfig,
  type ResolvedMdflowConfig,
  type PublishStatus,
  type PrivateLinkPolicy,
  type AssetStrategy,
} from "./core/config"

export {
  parseNote,
  updateSourceFrontmatter,
  serializePublicNote,
  computeContentHash,
  generateCanonicalId,
  formatIsoDate,
  type ParsedNote,
} from "./core/frontmatter"

export {
  loadManifest,
  saveManifest,
  createEmptyManifest,
  type ManifestEntry,
  type MdflowManifest,
} from "./core/manifest"

export {
  evaluateStateTransition,
  type PlanActionKind,
  type StateDecision,
  type StateInput,
} from "./core/state-machine"

export {
  transformWikilinks,
  type PublicNoteIndexEntry,
  type LinkTransformResult,
} from "./core/links"

export {
  processNoteAssets,
  findOrphanAssets,
  type ResolvedAsset,
  type AssetProcessResult,
} from "./core/assets"

export {
  scanNotes,
  buildPlan,
  executeSync,
  type ScannedNote,
  type PlannedItem,
  type SyncPlan,
  type SyncOptions,
} from "./core/engine"

export { type TargetAdapter, type AdapterNoteInput, type AdapterNoteOutput } from "./adapters/base"
export { QuartzAdapter, GenericAdapter, createAdapter } from "./adapters/quartz"
export { runHookCommands } from "./hooks/runner"
