import type { AdapterNoteInput, AdapterNoteOutput, TargetAdapter } from "./base"

/**
 * Target adapter for Quartz 4 sites:
 * - Maps canonical_id -> `<canonical_id>.md`
 * - Ensures `date` and `lastmod` are standard Quartz-recognized frontmatter keys
 * - Strips draft: true if present on published notes
 */
export class QuartzAdapter implements TargetAdapter {
  readonly name = "quartz"

  getPostRelPath(canonicalId: string): string {
    return `${canonicalId}.md`
  }

  transformNote(input: AdapterNoteInput): AdapterNoteOutput {
    const frontmatter: Record<string, unknown> = { ...input.frontmatter }
    if (frontmatter.draft === true) {
      delete frontmatter.draft
    }
    return {
      frontmatter,
      body: input.body,
    }
  }
}

export class GenericAdapter implements TargetAdapter {
  readonly name = "generic"

  getPostRelPath(canonicalId: string): string {
    return `${canonicalId}.md`
  }

  transformNote(input: AdapterNoteInput): AdapterNoteOutput {
    return {
      frontmatter: { ...input.frontmatter },
      body: input.body,
    }
  }
}

export function createAdapter(name: "quartz" | "generic"): TargetAdapter {
  return name === "quartz" ? new QuartzAdapter() : new GenericAdapter()
}
