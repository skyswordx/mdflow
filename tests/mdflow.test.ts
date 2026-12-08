import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createAdapter, executeSync, loadConfig, loadManifest, parseNote } from "../src/index"

const tempDirs: string[] = []

async function makeWorkspace(extraConfig = "") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mdflow-test-"))
  tempDirs.push(root)
  const notesDir = path.join(root, "notes")
  const siteDir = path.join(root, "site")
  await fs.mkdir(notesDir, { recursive: true })
  await fs.mkdir(siteDir, { recursive: true })

  const configPath = path.join(siteDir, "mdflow.config.yaml")
  const yaml = `version: 1
source:
  notesDir: ../notes
target:
  adapter: quartz
  siteDir: .
  postsDir: content/blog
  assetsDir: content/img/mdflow
  assetsPublicPrefix: /img/mdflow
${extraConfig}
`
  await fs.writeFile(configPath, yaml, "utf8")
  return { root, notesDir, siteDir, configPath }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe("mdflow end-to-end lifecycle", () => {
  it("handles 4-state lifecycle: draft skip, ready -> published, withdraw, edit while withdrawn, and republish with date continuity", async () => {
    const { notesDir, siteDir, configPath } = await makeWorkspace()

    // Draft note should be skipped
    await fs.writeFile(
      path.join(notesDir, "wip.md"),
      "---\ntitle: WIP\npublish_status: draft\n---\nNot ready yet.\n",
      "utf8",
    )

    // Ready note with a YAML comment to verify lossless write-back
    const notePath = path.join(notesDir, "robotics-ik.md")
    await fs.writeFile(
      notePath,
      "---\n# keep this comment\ntitle: Robotics IK Notes\npublish_status: ready\ntags:\n  - Robotics\n---\nInitial body.\n",
      "utf8",
    )

    const cfg = await loadConfig(configPath)
    const adapter = createAdapter("quartz")

    // Day 1: Initial publish
    const day1 = new Date("2026-12-01T10:00:00Z")
    const plan1 = await executeSync(cfg, adapter, { runHooks: false, now: day1 })
    expect(plan1.errors).toEqual([])
    expect(plan1.items.find((i) => i.sourceRelPath === "wip.md")?.action).toBe("skip")
    expect(plan1.items.find((i) => i.sourceRelPath === "robotics-ik.md")?.action).toBe("create")

    // Verify source write-back preserved comment & locked date
    const sourceAfter1 = await fs.readFile(notePath, "utf8")
    expect(sourceAfter1).toContain("# keep this comment")
    const parsedSource1 = parseNote(sourceAfter1)
    expect(parsedSource1.data.publish_status).toBe("published")
    expect(parsedSource1.data.canonical_id).toBe("robotics-ik-notes")
    expect(parsedSource1.data.date).toBe("2026-12-01")
    expect(parsedSource1.data.lastmod).toBe("2026-12-01")

    // Verify public output stripped publish_status
    const pubPath = path.join(siteDir, "content/blog/robotics-ik-notes.md")
    const pubParsed1 = parseNote(await fs.readFile(pubPath, "utf8"))
    expect(pubParsed1.data.publish_status).toBeUndefined()
    expect(pubParsed1.data.date).toBe("2026-12-01")

    // Day 2: Idempotent re-sync (unchanged -> skip, lastmod unchanged)
    const day2 = new Date("2026-12-02T10:00:00Z")
    const plan2 = await executeSync(cfg, adapter, { runHooks: false, now: day2 })
    expect(plan2.items.find((i) => i.canonicalId === "robotics-ik-notes")?.action).toBe("skip")
    expect(parseNote(await fs.readFile(notePath, "utf8")).data.lastmod).toBe("2026-12-01")

    // Day 3: Withdraw note
    await fs.writeFile(
      notePath,
      sourceAfter1.replace("publish_status: published", "publish_status: withdrawn"),
      "utf8",
    )
    const day3 = new Date("2026-12-03T10:00:00Z")
    const plan3 = await executeSync(cfg, adapter, { runHooks: false, now: day3 })
    expect(plan3.items.find((i) => i.canonicalId === "robotics-ik-notes")?.action).toBe("withdraw")
    await expect(fs.access(pubPath)).rejects.toThrow()

    // Day 5: Edit body while withdrawn, then mark ready -> republish preserves original date & bumps lastmod!
    const editedWhileWithdrawn = (await fs.readFile(notePath, "utf8"))
      .replace("publish_status: withdrawn", "publish_status: ready")
      .replace("Initial body.", "Updated body while withdrawn.")
    await fs.writeFile(notePath, editedWhileWithdrawn, "utf8")

    const day5 = new Date("2026-12-05T10:00:00Z")
    const plan5 = await executeSync(cfg, adapter, { runHooks: false, now: day5 })
    expect(plan5.items.find((i) => i.canonicalId === "robotics-ik-notes")?.action).toBe("republish")

    const pubParsed5 = parseNote(await fs.readFile(pubPath, "utf8"))
    expect(pubParsed5.data.date).toBe("2026-12-01")
    expect(pubParsed5.data.lastmod).toBe("2026-12-05")
    expect(pubParsed5.body).toContain("Updated body while withdrawn.")
  })

  it("handles source file rename without duplicating or breaking canonical_id", async () => {
    const { notesDir, siteDir, configPath } = await makeWorkspace()
    const origPath = path.join(notesDir, "old-name.md")
    await fs.writeFile(
      origPath,
      "---\ntitle: Stable Post\npublish_status: ready\n---\nHello.\n",
      "utf8",
    )

    const cfg = await loadConfig(configPath)
    const adapter = createAdapter("quartz")
    await executeSync(cfg, adapter, { runHooks: false, now: new Date("2026-12-01T00:00:00Z") })

    // Rename source file
    const renamedPath = path.join(notesDir, "brand-new-name.md")
    await fs.rename(origPath, renamedPath)

    const plan2 = await executeSync(cfg, adapter, {
      runHooks: false,
      now: new Date("2026-12-02T00:00:00Z"),
    })
    expect(plan2.items.filter((i) => i.action !== "skip")).toHaveLength(0)

    const blogFiles = await fs.readdir(path.join(siteDir, "content/blog"))
    expect(blogFiles).toEqual(["stable-post.md"])

    const manifest = await loadManifest(cfg.resolved.stateFile)
    expect(manifest.entries["stable-post"].sourceRelPath).toBe("brand-new-name.md")
  })

  it("strips private wikilinks while rewriting public wikilinks and respecting fenced code blocks", async () => {
    const { notesDir, siteDir, configPath } = await makeWorkspace()

    await fs.writeFile(
      path.join(notesDir, "secret.md"),
      "---\ntitle: Secret Diary\npublish_status: draft\n---\nPrivate.\n",
      "utf8",
    )
    await fs.writeFile(
      path.join(notesDir, "public-b.md"),
      "---\ntitle: Public B\ncanonical_id: custom-b\npublish_status: ready\n---\nTarget.\n",
      "utf8",
    )
    await fs.writeFile(
      path.join(notesDir, "public-a.md"),
      [
        "---",
        "title: Public A",
        "publish_status: ready",
        "---",
        "See [[public-b|Article B]] and [[secret|my secret]] and [[Unknown Note]].",
        "```md",
        "Keep [[secret]] inside code blocks.",
        "```",
      ].join("\n"),
      "utf8",
    )

    const cfg = await loadConfig(configPath)
    const plan = await executeSync(cfg, createAdapter("quartz"), { runHooks: false })
    expect(plan.errors).toEqual([])
    expect(plan.warnings.length).toBeGreaterThanOrEqual(2)

    const pubA = await fs.readFile(path.join(siteDir, "content/blog/public-a.md"), "utf8")
    expect(pubA).toContain("See [[custom-b|Article B]] and my secret and Unknown Note.")
    expect(pubA).toContain("Keep [[secret]] inside code blocks.")
  })

  it("deduplicates shared images by content hash and cleans up orphans only when unreferenced", async () => {
    const { notesDir, siteDir, configPath } = await makeWorkspace()
    const imgBytes = Buffer.from("fake-png-binary-content-12345")
    await fs.writeFile(path.join(notesDir, "diagram.png"), imgBytes)

    const note1 = path.join(notesDir, "post-1.md")
    const note2 = path.join(notesDir, "post-2.md")
    await fs.writeFile(
      note1,
      "---\ntitle: Post 1\npublish_status: ready\n---\nHere is ![[diagram.png|Architecture]].\n",
      "utf8",
    )
    await fs.writeFile(
      note2,
      "---\ntitle: Post 2\npublish_status: ready\n---\nAlso ![Same Diagram](diagram.png).\n",
      "utf8",
    )

    const cfg = await loadConfig(configPath)
    const adapter = createAdapter("quartz")
    await executeSync(cfg, adapter, { runHooks: false })

    // Only ONE deduplicated file in content/img/mdflow
    const assetsDir = path.join(siteDir, "content/img/mdflow")
    const filesAfterPublish = await fs.readdir(assetsDir)
    expect(filesAfterPublish).toHaveLength(1)
    expect(filesAfterPublish[0]).toMatch(/^diagram-[a-f0-9]{8}\.png$/)

    // Withdraw post-1 -> shared asset MUST remain because post-2 still references it
    const s1 = (await fs.readFile(note1, "utf8")).replace(
      "publish_status: published",
      "publish_status: withdrawn",
    )
    await fs.writeFile(note1, s1, "utf8")
    const planWithdraw1 = await executeSync(cfg, adapter, { runHooks: false })
    expect(planWithdraw1.orphanAssets).toEqual([])
    expect(await fs.readdir(assetsDir)).toHaveLength(1)

    // Withdraw post-2 -> asset is now orphan and automatically cleaned up!
    const s2 = (await fs.readFile(note2, "utf8")).replace(
      "publish_status: published",
      "publish_status: withdrawn",
    )
    await fs.writeFile(note2, s2, "utf8")
    const planWithdraw2 = await executeSync(cfg, adapter, { runHooks: false })
    expect(planWithdraw2.orphanAssets).toEqual([filesAfterPublish[0]])
    expect(await fs.readdir(assetsDir)).toEqual([])
  })
})
