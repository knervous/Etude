/** An element of a parsed XML document: its attributes, child elements and own text. */
export interface XmlElement {
  name: string
  attrs: Record<string, string>
  children: XmlElement[]
  text: string
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? whole
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole
  })
}

/** The index just past `marker`, searching from `from`. */
function after(text: string, marker: string, from: number): number {
  const at = text.indexOf(marker, from)
  if (at < 0) throw new Error('The XML ends in the middle of a tag.')
  return at + marker.length
}

/** The index of the `>` closing the tag that opens at `from`, skipping any inside quoted values. */
function tagEnd(text: string, from: number): number {
  let quote = ''
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  throw new Error('The XML ends in the middle of a tag.')
}

/**
 * Reads a well-formed XML document into elements. Enough for project files: comments, processing instructions and
 * DOCTYPE are skipped, CDATA counts as text, and entity references in values are decoded. Not a validating parser.
 */
export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: '', attrs: {}, children: [], text: '' }
  const stack = [root]
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    const top = stack[stack.length - 1]
    if (lt < 0 || lt > i) top.text += decode(text.slice(i, lt < 0 ? text.length : lt))
    if (lt < 0) break
    if (text.startsWith('<!--', lt)) i = after(text, '-->', lt)
    else if (text.startsWith('<![CDATA[', lt)) {
      const end = after(text, ']]>', lt)
      top.text += text.slice(lt + 9, end - 3)
      i = end
    } else if (text.startsWith('<?', lt)) i = after(text, '?>', lt)
    else if (text.startsWith('<!', lt)) i = tagEnd(text, lt) + 1
    else {
      const gt = tagEnd(text, lt)
      const body = text.slice(lt + 1, gt)
      i = gt + 1
      if (body[0] === '/') {
        const name = body.slice(1).trim()
        while (stack.length > 1 && stack.pop()?.name !== name) { /* close any left open */ }
        continue
      }
      const selfClosing = body.endsWith('/')
      const inner = selfClosing ? body.slice(0, -1) : body
      const name = /^[^\s/>]+/.exec(inner)?.[0]
      if (!name) throw new Error('The XML has a tag without a name.')
      const element: XmlElement = { name, attrs: {}, children: [], text: '' }
      for (const m of inner.slice(name.length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        element.attrs[m[1]] = decode(m[2] ?? m[3] ?? '')
      }
      top.children.push(element)
      if (!selfClosing) stack.push(element)
    }
  }
  const document = root.children[0]
  if (!document) throw new Error('The file has no XML in it.')
  for (const el of walk(document)) el.text = el.text.trim()
  return document
}

function* walk(element: XmlElement): Generator<XmlElement> {
  yield element
  for (const child of element.children) yield* walk(child)
}

/** The first child element called `name`. */
export function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((c) => c.name === name)
}

/** Every child element called `name`. */
export function childrenNamed(element: XmlElement | undefined, name: string): XmlElement[] {
  return element?.children.filter((c) => c.name === name) ?? []
}
