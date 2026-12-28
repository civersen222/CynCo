/**
 * S4 Adaptation: Load prompt templates from files.
 * Global: ~/.cynco/prompts/
 * Project: .cynco/prompts/ (overrides global)
 */

import { readFileSync, existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { cyncoHome } from '../paths.js'

export type Template = {
  name: string
  content: string
  source: 'global' | 'project'
}

export class TemplateLoader {
  private globalDir: string
  private projectDir: string

  constructor(projectRoot?: string) {
    this.globalDir = join(cyncoHome(), 'prompts')
    this.projectDir = join(projectRoot ?? process.cwd(), '.cynco', 'prompts')
  }

  /** Load a named template. Project-local overrides global. */
  load(name: string): Template | null {
    const projectPath = join(this.projectDir, `${name}.md`)
    if (existsSync(projectPath)) {
      return { name, content: readFileSync(projectPath, 'utf-8'), source: 'project' }
    }
    const globalPath = join(this.globalDir, `${name}.md`)
    if (existsSync(globalPath)) {
      return { name, content: readFileSync(globalPath, 'utf-8'), source: 'global' }
    }
    return null
  }

  /** Load system.md extension — appended to system prompt if it exists. */
  loadSystemExtension(): string | null {
    const tmpl = this.load('system')
    return tmpl?.content ?? null
  }

  /** List all available template names. */
  list(): string[] {
    const names = new Set<string>()
    for (const dir of [this.globalDir, this.projectDir]) {
      if (existsSync(dir)) {
        try {
          for (const file of readdirSync(dir)) {
            if (file.endsWith('.md')) names.add(file.replace('.md', ''))
          }
        } catch {}
      }
    }
    return [...names].sort()
  }

  /**
   * Substitute arguments into template: $1, $2, $ARGUMENTS.
   *
   * One pass over the template, with a function as the replacement (F351). The
   * arguments are put in as they were typed, where a replacement string is read
   * for `$$`, `$&`, `` $` `` and `$'`; text that was just put in is not searched
   * again for a `$N`; and a number no argument was given for stays as written,
   * as does one written with a leading zero (`$0`, `$01`).
   */
  substitute(content: string, args: string): string {
    const parts = args.split(/\s+/).filter(p => p)
    return content.replace(/\$ARGUMENTS|\$([1-9]\d*)/g, (whole: string, n?: string) =>
      n === undefined ? args : (parts[Number(n) - 1] ?? whole))
  }
}
