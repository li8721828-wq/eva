import { createHash } from 'node:crypto'
import type { DeliveryMaterial } from '../../shared/types/complex-delivery'
import type { ChatImageAttachment } from '../../shared/types/conversation'

export interface DeliveryMaterialInput { name: string; kind: DeliveryMaterial['kind']; data: Buffer; mediaType?: ChatImageAttachment['mediaType'] }
export const materialDigest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
export function deliveryIntakeHash(materials: DeliveryMaterialInput[]): string | undefined {
  return materialListDigest(materials.map(item => ({ ...item, sha256: materialDigest(item.data) })))
}
export function materialListDigest(materials: Array<Pick<DeliveryMaterial, 'name' | 'kind' | 'mediaType' | 'sha256'>>): string | undefined {
  return materials.length ? materialDigest(Buffer.from(JSON.stringify(materials.map(item => [item.name, item.kind, item.mediaType, item.sha256])))) : undefined
}


export interface DeliveryMaterialAccess {
  manifest: Array<DeliveryMaterial & { text?: string }>
  images: Array<{ name: string; dataUrl: string; mediaType: ChatImageAttachment['mediaType'] }>
  read(id: string): Promise<string>
}
