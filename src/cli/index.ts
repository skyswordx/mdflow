import fs from "node:fs/promises"
import path from "node:path"
import chokidar from "chokidar"
import {
  buildPlan,
  createAdapter,
  executeSync,
  loadConfig,
  loadManifest,
  type SyncPlan,
} from "../index"

const DEFAULT_CONFIG_FILE = "mdflow.config.yaml"

const STARTER_CONFIG = `version: 1

source:
  # Path to your private Obsidian notes directory (relative to this config file)
  notesDir: ../AAA/Notes
  # Extra directories to search when resolving Obsidian image attachments
  assetSearchDirs: []
  ignoreDirs:
    - .obsidian
    - .git
    - node_modules
    - .trash

target:
  adapter: quartz
  siteDir: .
  postsDir: content/blog
  assetsDir: content/img/mdflow
  assetsPublicPrefix: /img/mdflow

frontmatter:
  statusField: publish_status
  idField: canonical_id
  createdField: date
  modifiedField: lastmod
  privateFields:
    - publish_status
    - private_notes
  writeBackSource: true

links:
  # strip | warn | error
  privateLinkPolicy: strip

assets:
  # content-hash | per-post
  strategy: content-hash
  cleanupOrphans: true

stateFile: .mdflow-state.json

hooks:
  beforeSync: []
  afterSync: []
  verify:
    - npm run build
  deploy:
    - git add content/ .mdflow-state.json
    - 'git commit -m "content: sync published notes via mdflow"'
    - git push
`

function parseArgs(argv: string[]) {
  const args = argv.slice(2)
  const command = args[0] ?? "help"
  let configPath = DEFAULT_CONFIG_FILE
  let deploy = false
  let noHooks = false
  let verbose = false

  for (let i = 1; i < args.length; i++) {
    const a = args[i]
    if ((a === "-c" || a === "--config") && args[i + 1]) {
      configPath = args[++i]
    } else if (a === "--deploy") {
      deploy = true
    } else if (a === "--no-hooks") {
      noHooks = true
    } else if (a === "-v" || a === "--verbose") {
      verbose = true
    }
  }
  return { command, configPath, deploy, noHooks, verbose }
}

function printPlan(plan: SyncPlan, verbose: boolean) {
  const actionable = plan.items.filter((i) => i.action !== "skip")
  const skipped = plan.items.filter((i) => i.action === "skip")

  if (actionable.length === 0 && plan.orphanAssets.length === 0) {
    console.log("Everything is up to date. No changes to apply.")
  } else {
    for (const item of actionable) {
      const tag = item.action.toUpperCase().padEnd(9)
      console.log(`  [${tag}] ${item.canonicalId}  <- ${item.sourceRelPath}`)
      console.log(`             date=${item.date} lastmod=${item.lastmod} (${item.reason})`)
      if (item.assets.length > 0) {
        console.log(`             assets: ${item.assets.map((a) => a.targetRelPath).join(", ")}`)
      }
    }
    for (const orphan of plan.orphanAssets) {
      console.log(`  [CLEANUP  ] orphan asset: ${orphan}`)
    }
  }

  if (verbose && skipped.length > 0) {
    console.log(`\nSkipped (${skipped.length}):`)
    for (const item of skipped) {
      console.log(`  [SKIP     ] ${item.canonicalId} (${item.reason})`)
    }
  }

  if (plan.warnings.length > 0) {
    console.log(`\nWarnings (${plan.warnings.length}):`)
    for (const w of plan.warnings) console.log(`  ! ${w}`)
  }

  if (plan.errors.length > 0) {
    console.error(`\nErrors (${plan.errors.length}):`)
    for (const e of plan.errors) console.error(`  x ${e}`)
  }
}

function printHelp() {
  console.log(`mdflow — Deterministic Markdown publishing engine (4-state lifecycle)

Usage:
  mdflow init [-c mdflow.config.yaml]        Create a starter config file
  mdflow plan [-c config] [-v]               Dry-run: show pending publishes/updates/withdrawals
  mdflow sync [-c config] [--deploy] [--no-hooks]
                                             Execute sync, write back source metadata, run hooks
  mdflow watch [-c config] [--deploy]        Watch source notes directory and auto-sync on changes
  mdflow status [-c config]                  Show tracked published/withdrawn notes from manifest
  mdflow doctor [-c config]                  Validate config and directory paths
`)
}

async function main() {
  const { command, configPath, deploy, noHooks, verbose } = parseArgs(process.argv)

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp()
    return
  }

  if (command === "init") {
    const dest = path.resolve(configPath)
    try {
      await fs.access(dest)
      console.error(`Config already exists: ${dest}`)
      process.exitCode = 1
      return
    } catch {
      await fs.writeFile(dest, STARTER_CONFIG, "utf8")
      console.log(`Created starter config: ${dest}`)
      return
    }
  }

  const cfg = await loadConfig(configPath)
  const adapter = createAdapter(cfg.target.adapter)

  if (command === "doctor") {
    const checks = [
      ["Config", cfg.configPath],
      ["Source notesDir", cfg.resolved.notesDir],
      ["Target siteDir", cfg.resolved.siteDir],
    ]
    let ok = true
    for (const [label, target] of checks) {
      try {
        await fs.access(target)
        console.log(`  OK  ${label}: ${target}`)
      } catch {
        console.error(`  ERR ${label} not found: ${target}`)
        ok = false
      }
    }
    if (!ok) process.exitCode = 1
    return
  }

  if (command === "status") {
    const manifest = await loadManifest(cfg.resolved.stateFile)
    const entries = Object.values(manifest.entries)
    if (entries.length === 0) {
      console.log("No notes tracked in manifest yet.")
      return
    }
    for (const e of entries) {
      console.log(
        `  [${e.status.toUpperCase().padEnd(9)}] ${e.canonicalId}  date=${e.date} lastmod=${e.lastmod}  (${e.sourceRelPath})`,
      )
    }
    return
  }

  if (command === "plan") {
    const plan = await buildPlan(cfg, adapter)
    printPlan(plan, verbose)
    if (plan.errors.length > 0) process.exitCode = 1
    return
  }

  if (command === "sync") {
    const plan = await executeSync(cfg, adapter, {
      dryRun: false,
      runHooks: !noHooks,
      deploy,
    })
    printPlan(plan, verbose)
    if (plan.errors.length > 0) process.exitCode = 1
    return
  }

  if (command === "watch") {
    console.log(`Watching ${cfg.resolved.notesDir} for changes... (Ctrl+C to stop)`)
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    let running = false

    const trigger = () => {
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(async () => {
        if (running) return
        running = true
        try {
          const plan = await executeSync(cfg, adapter, {
            dryRun: false,
            runHooks: !noHooks,
            deploy,
          })
          const changes = plan.items.filter((i) => i.action !== "skip").length
          if (changes > 0 || plan.orphanAssets.length > 0 || plan.errors.length > 0) {
            console.log(`\n[${new Date().toLocaleTimeString()}] Synced:`)
            printPlan(plan, verbose)
          }
        } catch (err) {
          console.error("Watch sync error:", err)
        } finally {
          running = false
        }
      }, 400)
    }

    const watcher = chokidar.watch(cfg.resolved.notesDir, {
      ignoreInitial: true,
      ignored: /(^|[/\\])\../,
    })
    watcher.on("add", trigger)
    watcher.on("change", trigger)
    watcher.on("unlink", trigger)
    return
  }

  console.error(`Unknown command: ${command}`)
  printHelp()
  process.exitCode = 1
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
