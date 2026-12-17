import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ToolDefinition } from '../../shared/types/provider'
import type { DeliverySourceEvidence } from '../../shared/types/complex-delivery'
import { writeJsonAtomicAsync } from '../storage/atomic-file'

type Evidence = Map<string, DeliverySourceEvidence>
interface Journal { binding: string; sections: Record<string, unknown>; evidence: DeliverySourceEvidence[]; digest: string }
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const scalar = new Set(['baseline', 'compatibility', 'migration', 'rollback', 'verdict', 'summary', 'openQuestions', 'evidenceIds'])
const arrays = new Set(['acceptance', 'coverage', 'milestones', 'tasks', 'findings'])
const keyPattern = /^(?:[a-zA-Z]+)(?:\/[1-9]\d?)?$/
const entryText: Record<string, string[]> = {
  acceptance: ['scenario', 'preconditions', 'input', 'expected', 'verification'],
  coverage: ['acceptanceId', 'approach', 'verification'], findings: ['kind', 'detail', 'resolution'],
  milestones: ['id', 'title', 'deliverable', 'rollbackWhen'],
  tasks: ['id', 'milestoneId', 'title', 'kind', 'goal', 'completion'],
}

function validateSection(key: string, value: unknown, evidence: Evidence) {
  const [field, index] = key.split('/')
  if (index && field !== 'markdown') {
    for (const name of entryText[field] ?? []) {
      const text = (value as Record<string, unknown>)?.[name]
      if (typeof text !== 'string' || !text.trim() || text.length > 1600) throw new Error(`${key}.${name} must contain 1–1600 characters.`)
    }
  }
  if (!index && arrays.has(field) && (value as unknown[])?.length !== 0) throw new Error('Save array entries separately with field/1, field/2, etc.; use the whole field only for [].')
  if (!index && !arrays.has(field) && !['openQuestions', 'evidenceIds'].includes(field)) {
    const limit = ['summary', 'compatibility', 'migration', 'rollback'].includes(field) ? 4000 : 1600
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`${field} must contain 1–${limit} characters.`)
    if (field === 'verdict' && !['pass', 'revise', 'decision', 'blocked'].includes(value)) throw new Error('Unknown checkpoint verdict.')
  }
  if (field === 'openQuestions' && (!Array.isArray(value) || value.length > 20 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 1600))) throw new Error('Use at most 20 short business questions.')
  const verifyCitations = (entry: unknown) => {
    if (!entry || typeof entry !== 'object') return
    for (const [name, child] of Object.entries(entry)) {
      if (name === 'evidenceIds' && (!Array.isArray(child) || child.length > 24 || child.some(id => typeof id !== 'string' || !evidence.has(id)))) throw new Error('A section citation does not refer to a real source read by this Agent.')
      verifyCitations(child)
    }
  }
  verifyCitations({ [field]: value })
}

export const deliverySectionTools: ToolDefinition[] = [
  { name: 'save_checkpoint_section', description: 'Save one checkpoint section. Use markdown/1, markdown/2, etc. for text parts; acceptance/1, coverage/1, milestones/1, tasks/1 or findings/1 for individual array entries. Other fields use the exact top-level field name. Each section is limited to 8000 JSON characters. Save empty arrays as a top-level field. Complete by replying {"completedSections":[all saved keys]}.',
    parameters: { type: 'object', properties: { key: { type: 'string' }, value: {} }, required: ['key', 'value'], additionalProperties: false } },
  { name: 'read_checkpoint_section', description: 'Read an already saved checkpoint section to continue or correct it.',
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } },
  { name: 'delete_checkpoint_section', description: 'Remove an obsolete saved section before completing the checkpoint.',
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } },
]

/** Only public structured artifacts and real source references are journaled. Never model transcripts. */
export class DeliverySections {
  readonly sections: Record<string, unknown> = Object.create(null)
  private constructor(private readonly file: string, readonly binding: string) {}

  static async open(directory: string, bindingData: unknown, evidence: Evidence, verify: (items: DeliverySourceEvidence[]) => Promise<void>) {
    const binding = hash(bindingData)
    const journal = new DeliverySections(path.join(directory, `${binding}.json`), binding)
    const saved = await fs.readFile(journal.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (saved) {
      if (saved.length > 250_000) throw new Error('The saved checkpoint sections exceed the recovery limit.')
      const data = JSON.parse(saved) as Journal
      if (data.binding !== binding || hash([data.sections, data.evidence]) !== data.digest || !Array.isArray(data.evidence)) throw new Error('Saved checkpoint sections failed digest verification.')
      await verify(data.evidence)
      for (const item of data.evidence) {
        if (!/^[AC][1-9]\d*$/.test(item.id) || evidence.has(item.id)) throw new Error('Saved citation IDs are invalid.')
        evidence.set(item.id, item)
      }
      for (const [key, value] of Object.entries(data.sections)) {
        validateSection(key, value, evidence)
        journal.assign(key, value)
      }
    }
    return journal
  }

  manifest() { return Object.entries(this.sections).map(([key, value]) => ({ key, digest: hash(value) })) }

  private assign(key: string, value: unknown) {
    const [field, index] = key.split('/')
    const encoded = JSON.stringify(value)
    if (!keyPattern.test(key) || !(field === 'markdown' || scalar.has(field) || arrays.has(field)) || !encoded || encoded.length > 8000) throw new Error('Use a supported field key and a section of at most 8000 characters.')
    if (field === 'markdown' && (!index || typeof value !== 'string' || !value.trim())) throw new Error('Use markdown/1, markdown/2, etc. with nonempty text.')
    if (index && field !== 'markdown' && (!arrays.has(field) || !value || typeof value !== 'object' || Array.isArray(value))) throw new Error('Indexed sections must contain one structured array entry.')
    if (!index && (arrays.has(field) || field === 'openQuestions' || field === 'evidenceIds') && !Array.isArray(value)) throw new Error('This field must be an array.')
    if (!index && !arrays.has(field) && !['openQuestions', 'evidenceIds'].includes(field) && typeof value !== 'string') throw new Error('This field must be text.')
    if (JSON.stringify({ ...this.sections, [key]: value }).length > 200_000 || (!Object.hasOwn(this.sections, key) && Object.keys(this.sections).length >= 100)) throw new Error('The checkpoint section budget has been exceeded.')
    this.sections[key] = value
  }

  async save(evidence: Evidence) {
    const items = [...evidence.values()]
    await writeJsonAtomicAsync(this.file, { binding: this.binding, sections: this.sections, evidence: items, digest: hash([this.sections, items]) })
  }

  async call(name: string, args: Record<string, unknown>, evidence: Evidence) {
    try {
      if (typeof args.key !== 'string') throw new Error('Provide a section key.')
      if (name === 'read_checkpoint_section') {
        if (!Object.hasOwn(this.sections, args.key)) throw new Error('That section has not been saved.')
        return JSON.stringify({ key: args.key, value: this.sections[args.key] })
      }
      if (name === 'delete_checkpoint_section') {
        delete this.sections[args.key]
        await this.save(evidence)
        return JSON.stringify({ deleted: args.key })
      }
      validateSection(args.key, args.value, evidence)
      this.assign(args.key, args.value)
      await this.save(evidence)
      return JSON.stringify({ saved: args.key, digest: hash(args.value) })
    } catch (error) {
      return JSON.stringify({ error: error instanceof Error ? error.message : 'Section could not be saved.' })
    }
  }

  assemble(keys: unknown): unknown {
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string') || new Set(keys).size !== keys.length
      || keys.length !== Object.keys(this.sections).length || keys.some(key => !Object.hasOwn(this.sections, key))) throw new Error('completedSections must list every saved section exactly once.')
    const result: Record<string, unknown> = Object.create(null)
    const groups = new Map<string, Array<{ index: number; value: unknown }>>()
    for (const key of keys as string[]) {
      const [field, index] = key.split('/')
      if (!index) result[field] = this.sections[key]
      else groups.set(field, [...(groups.get(field) ?? []), { index: Number(index), value: this.sections[key] }])
    }
    for (const [field, entries] of groups) {
      entries.sort((a, b) => a.index - b.index)
      if (Object.hasOwn(result, field) || entries.some((entry, i) => entry.index !== i + 1)) throw new Error('Section indices must be consecutive, starting at 1, without a duplicate whole field.')
      result[field] = field === 'markdown' ? entries.map(entry => entry.value).join('\n\n') : entries.map(entry => entry.value)
    }
    return result
  }
}
