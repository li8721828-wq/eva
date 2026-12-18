import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ComplexDeliveryRun, DeliverySourceEvidence } from '../../shared/types/complex-delivery'
import type { ToolDefinition } from '../../shared/types/provider'
import { redactSensitiveText } from './memory-sanitizer'

const git = promisify(execFile)
const textFile = /(?:\.(?:java|kt|groovy|cs|fs|go|rs|py|rb|php|scala|sh|ps1|ts|tsx|js|jsx|mjs|cjs|vue|svelte|c|cpp|h|sql|xml|yml|yaml|json|toml|md|adoc|proto|gradle|html|css|properties)|(?:^|\/)(?:Makefile|Dockerfile))$/i
const privatePath = /(?:^|\/)(?:\.[^/]+|secrets?|private[-_]?keys?|credentials|vendor|node_modules|dist|build|target)(?:\/|\.|$)|(?:credential|secret|keystore|password|lock\.json)/i

export const deliveryReadTools: ToolDefinition[] = [
  { name: 'find_project_files', description: 'List committed text paths matching a case-insensitive path fragment. Use an empty query to browse. Results are paginated.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, required: ['query'], additionalProperties: false } },
  { name: 'search_project_source', description: 'Find committed text paths containing a literal, case-insensitive search term. Follow up with read_project_source to obtain evidence.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } },
  { name: 'read_project_source', description: 'Read up to 60 lines from a committed text path. Cite only evidence IDs returned by this tool.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer', minimum: 1 } }, required: ['path'], additionalProperties: false } },
]

export class DeliverySource {
  private readonly files: Promise<Map<string, string>>

  constructor(private readonly source: ComplexDeliveryRun['source'], private readonly signal: AbortSignal, materialOnly = false) {
    if (!/^(?:[\da-f]{40}|[\da-f]{64})$/.test(source.commit)) throw new Error('Invalid delivery commit.')
    if (materialOnly) { this.files = Promise.resolve(new Map()); return }
    this.files = this.execute(['ls-tree', '-rz', '--full-tree', source.commit]).then(stdout => {
      const files = new Map<string, string>()
      for (const record of stdout.split('\0')) {
        const match = /^(100\d{3}) blob ([\da-f]+)\t([\s\S]+)$/.exec(record)
        if (!match) continue
        const [, , blob, path] = match
        if (textFile.test(path) && !privatePath.test(path) && !/[\r\n]/.test(path)) files.set(path, blob)
      }
      return files
    })
  }

  async ready(): Promise<void> { await this.files }

  async verifyEvidence(items: DeliverySourceEvidence[]): Promise<void> {
    const files = await this.files
    for (const item of items) {
      if (files.get(item.path) !== item.blob || !Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end)
        || item.start < 1 || item.end < item.start || item.end - item.start >= 60) throw new Error('Saved source evidence does not match the selected baseline.')
      const lines = (await this.execute(['cat-file', 'blob', item.blob])).split(/\r?\n/)
      if (item.end > lines.length) throw new Error('Saved source evidence is outside the registered file.')
    }
  }

  private async execute(args: string[]) {
    const { stdout } = await git('git', ['-C', this.source.snapshot?.repositoryRoot ?? this.source.repositoryRoot, ...args], {
      timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, signal: this.signal,
    })
    return stdout
  }

  async call(name: string, args: Record<string, unknown>, evidence: Map<string, DeliverySourceEvidence>, prefix: string): Promise<string> {
    try {
      const files = await this.files
      if (name === 'read_project_source') {
        const file = typeof args.path === 'string' ? args.path : ''
        const blob = files.get(file)
        const start = args.start ?? 1
        if (!blob || typeof start !== 'number' || !Number.isSafeInteger(start) || start < 1) throw new Error('Choose an available project path and a positive starting line.')
        if (Number((await this.execute(['cat-file', '-s', blob])).trim()) > 500_000) throw new Error('This source file exceeds the tool size limit.')
        const content = await this.execute(['cat-file', 'blob', blob])
        if (content.includes('\0')) throw new Error('This path contains binary data.')
        const lines = content.split(/\r?\n/)
        if (start > lines.length) throw new Error('Starting line is outside the file.')
        const excerpt = lines.slice(start - 1, start + 59)
        const id = `${prefix}${evidence.size + 1}`
        const citation = { id, path: file, start, end: start + excerpt.length - 1, blob }
        evidence.set(id, citation)
        return JSON.stringify({ ...citation, totalLines: lines.length, lines: excerpt.map((line, index) => `${start + index}: ${redactSensitiveText(line, 260)}`) })
      }
      const query = args.query
      if (typeof query !== 'string' || query.length > 120 || /[\0\r\n]/.test(query)) throw new Error('Provide a short, single-line search term.')
      if (name === 'find_project_files') {
        const offset = args.offset ?? 0
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Offset must be a non-negative integer.')
        const paths = [...files.keys()].filter(file => file.toLowerCase().includes(query.toLowerCase()))
        return JSON.stringify({ total: paths.length, paths: paths.slice(offset, offset + 80) })
      }
      if (name !== 'search_project_source' || !query.trim()) throw new Error('Choose a registered source tool and supply a search term.')
      const stdout = await this.execute(['grep', '-l', '-z', '--no-textconv', '-I', '-i', '-F', '-e', query, this.source.commit, '--']).catch(error => {
        if (error.code === 1) return ''
        throw error
      })
      const paths = stdout.split('\0').map(match => match.slice(this.source.commit.length + 1)).filter(file => files.has(file))
      return JSON.stringify({ total: paths.length, paths: paths.slice(0, 80) })
    } catch (error) {
      this.signal.throwIfAborted()
      return JSON.stringify({ error: error instanceof Error ? error.message.split('\n')[0].slice(0, 300) : 'Source lookup failed.' })
    }
  }
}
