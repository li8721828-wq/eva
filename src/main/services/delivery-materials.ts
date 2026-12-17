import fs from 'node:fs/promises'
import path from 'node:path'
import { readDeliveryDocuments } from './document-attachment-service'
import { loadSkill } from './skill-service'
import type { SubmitComplexDeliveryInput, DeliveryMaterial } from '../../shared/types/complex-delivery'
import type { ApplicationServices } from './application-services'
import type { DeliveryMaterialInput } from './delivery-material-types'

export async function collectDeliveryMaterials(storage: ApplicationServices['storage'], conversationId: string, workingPath: string, input: SubmitComplexDeliveryInput): Promise<DeliveryMaterialInput[]> {
  if ((input.attachments?.length ?? 0) > 40 || (input.images?.length ?? 0) > 5) throw new Error('最多添加 40 个文档和 5 张图片。')
  const result: DeliveryMaterialInput[] = (await readDeliveryDocuments(input.attachments)).map(item => ({ name: item.name, kind: 'document', data: Buffer.from(item.text) }))
  if (input.quotedMessage) {
    const original = (await storage.conversations.getMessages(conversationId)).find(message => message.id === input.quotedMessage!.messageId)
    if (!original || !['user', 'assistant'].includes(original.role)) throw new Error('引用消息已失效，请重新选择。')
    if (!input.quotedMessage.content?.trim() || !original.content.includes(input.quotedMessage.content)) throw new Error('引用内容与原消息不符，请重新选择。')
    result.push({ name: `引用消息 ${original.id}`, kind: 'quotation', data: Buffer.from(input.quotedMessage.content) })
  }
  if (input.attachedSkillName) result.push({ name: `Skill ${input.attachedSkillName}`, kind: 'skill', data: Buffer.from(await loadSkill(workingPath, input.attachedSkillName)) })
  for (const image of input.images ?? []) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mediaType)) throw new Error('图片仅支持 JPEG、PNG、WebP。')
    if ((await fs.lstat(image.path)).isSymbolicLink()) throw new Error('图片不能使用符号链接。')
    const stat = await fs.stat(image.path)
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) throw new Error('图片必须为不超过 12 MB 的文件。')
    const data = await fs.readFile(image.path)
    if (data.length > 12 * 1024 * 1024) throw new Error('图片超过 12 MB。')
    result.push({ name: path.basename(image.path), kind: 'image', mediaType: image.mediaType, data })
  }
  if (result.filter(item => item.kind !== 'image').reduce((total, item) => total + item.data.toString('utf8').length, 0) > 2_000_000) throw new Error('需求材料合计超过 2,000,000 字符。')
  return result
}

