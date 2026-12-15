/** A file in a ZIP archive, read only when asked for. */
export interface ZipEntry {
  name: string
  size: number
  read(): Promise<Uint8Array<ArrayBuffer>>
}

const END_OF_DIRECTORY = 0x06054b50
const DIRECTORY_ENTRY = 0x02014b50
const LOCAL_HEADER = 0x04034b50

async function bytesOf(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer())
}

/**
 * The files in a ZIP archive, from its central directory. Only the parts asked for are read, so a project with
 * gigabytes of audio costs no more than its XML. Stored and deflated files; not ZIP64 or encrypted archives.
 */
export async function readZip(blob: Blob): Promise<Map<string, ZipEntry>> {
  // The end-of-directory record is the last 22 bytes, plus a comment of up to 65535.
  const tailStart = Math.max(0, blob.size - 22 - 65535)
  const tail = await bytesOf(blob, tailStart, blob.size)
  let end = -1
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === END_OF_DIRECTORY) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('This file is not a ZIP archive.')
  const count = tail.getUint16(end + 10, true)
  const directorySize = tail.getUint32(end + 12, true)
  const directoryStart = tail.getUint32(end + 16, true)
  if (directoryStart === 0xffffffff || count === 0xffff) throw new Error('This archive uses ZIP64, which Étude can’t read yet.')

  const directory = await bytesOf(blob, directoryStart, directoryStart + directorySize)
  const names = new TextDecoder()
  const entries = new Map<string, ZipEntry>()
  let at = 0
  for (let n = 0; n < count; n++) {
    if (directory.getUint32(at, true) !== DIRECTORY_ENTRY) throw new Error('The archive’s file list is damaged.')
    const flags = directory.getUint16(at + 8, true)
    const method = directory.getUint16(at + 10, true)
    const packed = directory.getUint32(at + 20, true)
    const size = directory.getUint32(at + 24, true)
    const nameLength = directory.getUint16(at + 28, true)
    const extraLength = directory.getUint16(at + 30, true)
    const commentLength = directory.getUint16(at + 32, true)
    const offset = directory.getUint32(at + 42, true)
    const name = names.decode(new Uint8Array(directory.buffer, directory.byteOffset + at + 46, nameLength))
    at += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    entries.set(name, {
      name,
      size,
      async read() {
        if (flags & 1) throw new Error(`${name} is encrypted.`)
        const local = await bytesOf(blob, offset, offset + 30)
        if (local.getUint32(0, true) !== LOCAL_HEADER) throw new Error(`${name} is damaged in the archive.`)
        const start = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true)
        const data = blob.slice(start, start + packed)
        if (method === 0) return new Uint8Array(await data.arrayBuffer())
        if (method !== 8) throw new Error(`${name} uses a compression Étude can’t read.`)
        const inflated = data.stream().pipeThrough(new DecompressionStream('deflate-raw'))
        return new Uint8Array(await new Response(inflated).arrayBuffer())
      },
    })
  }
  return entries
}
