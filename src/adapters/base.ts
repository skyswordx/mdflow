export interface AdapterNoteInput {
  canonicalId: string
  frontmatter: Record<string, unknown>
  body: string
}

export interface AdapterNoteOutput {
  frontmatter: Record<string, unknown>
  body: string
}

export interface TargetAdapter {
  readonly name: string
  getPostRelPath(canonicalId: string): string
  transformNote(input: AdapterNoteInput): AdapterNoteOutput
}
