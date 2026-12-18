import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

export async function fileDigest(filename) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filename)) hash.update(chunk)
  return hash.digest('hex')
}
export async function inventory(directory, relative = '') {
  const files = []
  for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Toolchain contains a link: ${name}`)
    if (entry.isDirectory()) files.push(...await inventory(directory, name))
    else if (entry.isFile() && name !== 'manifest.json') files.push({ path: name, sha256: await fileDigest(path.join(directory, name)) })
    else if (!entry.isFile()) throw new Error(`Unsupported toolchain entry: ${name}`)
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}
export function runtimeEntry(name) {
  return /^LICENSES?$/.test(name) || /^bin\/(?:lean(?:checker)?(?:\.exe)?|[^/]+\.dll)$/.test(name)
    || /^lib\/.+\.(?:dll|so(?:\.\d+)*|dylib)$/.test(name)
    || /^lib\/lean\/Init(?:\/.*|)\.(?:olean(?:\.server|\.private)?|ir)$/.test(name)
}
