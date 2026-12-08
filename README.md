# mdflow

**A deterministic Markdown publishing engine for Obsidian → Quartz / static blogs.**

`mdflow` bridges private writing vaults and public static site repositories without glue scripts, hardcoded paths, or fragile GUI-only GitHub API pushes.

## Core Features

- **4-state publishing lifecycle** (`draft` → `ready` → `published` ⇄ `withdrawn`) declared right in note frontmatter.
- **Metadata continuity across withdrawals & renames**:
  - Locks `canonical_id` and original `date` in your source note frontmatter (losslessly preserving YAML comments and key order).
  - Computes normalized SHA-256 content hashes so `lastmod` only updates on real content changes — including edits made while a post was `withdrawn` before republishing.
  - Tracks `canonical_id` in `.mdflow-state.json` so renaming or moving source notes never creates duplicate posts or breaks URLs.
- **Private wikilink guardrails** (`strip` | `warn` | `error`):
  - Rewrites links to published notes using their stable `canonical_id`.
  - Strips or flags links pointing to private/unpublished notes so dead links and private paths never leak.
- **Content-hashed asset deduplication & orphan cleanup**:
  - Resolves `![[image.png]]` and `![](image.png)` embeds, deduplicating shared images via `<stem>-<sha256_8>.<ext>`.
  - Tracks per-post asset references and removes orphaned assets only when zero published notes reference them.
- **DIY trigger model & lifecycle hooks**:
  - Trigger via CLI (`mdflow plan`, `mdflow sync --deploy`), built-in `mdflow watch`, Obsidian Shell Commands, Git hooks, cron, or systemd timers.
  - Customize `beforeSync`, `afterSync`, `verify` (e.g. `npm run build`), and `deploy` (e.g. `git push`) in `mdflow.config.yaml`.

## Quick Start

```bash
# 1. Create starter mdflow.config.yaml
mdflow init

# 2. Validate paths & config
mdflow doctor

# 3. Preview pending publishes, updates, withdrawals, and orphan cleanups
mdflow plan -v

# 4. Sync files + write back source metadata + run verify hooks
mdflow sync

# 5. Sync and run deploy hooks (e.g. git commit & push)
mdflow sync --deploy
```

## Note Frontmatter Example

```yaml
---
title: My Robotics Note
publish_status: ready   # draft | ready | published | withdrawn
tags: [Robotics, RL]
---
```

After running `mdflow sync`, `mdflow` automatically writes back:

```yaml
---
title: My Robotics Note
publish_status: published
canonical_id: my-robotics-note
date: 2026-12-08
lastmod: 2026-12-08
tags: [Robotics, RL]
---
```
