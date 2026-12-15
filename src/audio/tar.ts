/** The regular files of a ustar archive by path (pax and GNU long names are not used by WebCLAP bundles). */
export function untar(bytes: Uint8Array<ArrayBuffer>): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  const text = (from: number, length: number) => {
    let end = from
    while (end < from + length && bytes[end] !== 0) end++
    return new TextDecoder().decode(bytes.subarray(from, end))
  }
  for (let offset = 0; offset + 512 <= bytes.length;) {
    if (bytes.subarray(offset, offset + 512).every((b) => b === 0)) break
    const name = text(offset, 100)
    const prefix = text(offset + 345, 155)
    const size = parseInt(text(offset + 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(bytes[offset + 156])
    const path = (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, '')
    const start = offset + 512
    if ((type === '0' || type === '\0') && path) files.set(path, bytes.slice(start, start + size))
    offset = start + Math.ceil(size / 512) * 512
  }
  return files
}
