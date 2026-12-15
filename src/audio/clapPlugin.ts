import { fetchMedia } from '../media'
import hostUrl from './clapHost.worklet.ts?worker&url'
import { CLAP_HOST_NAME, type ClapDescriptor, type ClapIn, type ClapOut, type ClapParam } from './clapProtocol'

const added = new WeakMap<BaseAudioContext, Promise<void>>()
/** Each bundle's module.wasm, downloaded once per page. */
const modules = new Map<string, Promise<ArrayBuffer>>()

/** A bundle the player imported (`imported:ID`) is kept in the browser; the others are served under /media/. */
export const IMPORTED = 'imported:'

function moduleBytes(bundle: string): Promise<ArrayBuffer> {
  let download = modules.get(bundle)
  if (!download) {
    download = bundle.startsWith(IMPORTED)
      ? import('./webclapImport').then((m) => m.importedModule(bundle.slice(IMPORTED.length)))
      : fetchMedia(`${bundle}/module.wasm`).then((r) => r.arrayBuffer())
    modules.set(bundle, download)
    download.catch(() => modules.delete(bundle))
  }
  return download
}

async function hostNode(context: AudioContext, inputs: number): Promise<AudioWorkletNode> {
  let ready = added.get(context)
  if (!ready) {
    ready = context.audioWorklet.addModule(hostUrl)
    added.set(context, ready)
  }
  await ready
  return new AudioWorkletNode(context, CLAP_HOST_NAME, {
    numberOfInputs: inputs,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
  })
}

/** The plugins a module offers, read by the CLAP host without creating any. `key` names the module. */
export async function describeModule(context: AudioContext, bytes: ArrayBuffer, key: string): Promise<ClapDescriptor[]> {
  const node = await hostNode(context, 0)
  let timer: number | undefined
  try {
    return await new Promise<ClapDescriptor[]>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error('The plugin took too long to start. Try again.')), 15000)
      node.port.onmessage = (event: MessageEvent<ClapOut>) => {
        const m = event.data
        if (m.type === 'described') resolve(m.plugins)
        else if (m.type === 'error') reject(new Error(m.message.split('\n')[0]))
      }
      node.port.postMessage({ type: 'describe', bytes, key } satisfies ClapIn, [bytes])
    })
  } finally {
    window.clearTimeout(timer)
    node.port.postMessage({ type: 'stop' } satisfies ClapIn)
  }
}

type Loaded = Extract<ClapOut, { type: 'loaded' }>
type Gui = Extract<ClapOut, { type: 'gui' }>
type Params = Extract<ClapOut, { type: 'params' }>

/** Chrome and Edge's Document Picture-in-Picture: a small always-on-top window the page fills with its own elements. */
interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>
}

/** A CLAP plugin built to WebAssembly (a WebCLAP module), running in an AudioWorkletNode of its own. */
export class ClapPlugin {
  readonly node: AudioWorkletNode
  readonly name: string
  /** Where the bundle is served from, relative to /media/: its module.wasm and any window page. */
  readonly bundle: string
  /** The parameters with their latest values and texts. */
  params: ClapParam[]
  /** Samples of delay the plugin reports, e.g. a limiter's lookahead. */
  latency: number
  /** The plugin has a window: a web page from its bundle. */
  readonly hasGui: boolean
  /** Called when a value, text or the latency changes, or the plugin marks its state changed. */
  onChange: (() => void) | null = null
  /** The open plugin window: a picture-in-picture window or a panel floating over the page. */
  private surface: { focus(): void; close(): void } | null = null
  /** Posts a message to the plugin's page, as its parent window. */
  private toPage: ((bytes: ArrayBuffer) => void) | null = null
  private guiReply: ((gui: Gui) => void) | null = null
  private stateReplies: ((bytes: ArrayBuffer | null) => void)[] = []
  private paramsReplies: (() => void)[] = []

  /** Where an effect slot connects to it: the one node, in and out. */
  get input(): AudioNode {
    return this.node
  }

  get output(): AudioNode {
    return this.node
  }

  private constructor(node: AudioWorkletNode, bundle: string, loaded: Loaded) {
    this.node = node
    this.bundle = bundle
    this.name = loaded.name
    this.params = loaded.params
    this.latency = loaded.latency
    // An imported bundle's window page would need its files served; only the module is kept.
    this.hasGui = loaded.hasGui && !bundle.startsWith(IMPORTED)
    node.port.onmessage = (event: MessageEvent<ClapOut>) => this.fromHost(event.data)
  }

  /**
   * Loads the bundle's module (`bundle` relative to /media/, e.g. soundfonts/webclap/airwindows) and creates the
   * plugin `pluginId`, or the module's first. `inputs` is 1 for an effect, 0 for an instrument.
   */
  static async load(context: AudioContext, bundle: string, options: { pluginId?: string; inputs?: number } = {}): Promise<ClapPlugin> {
    const [node, wasm] = await Promise.all([hostNode(context, options.inputs ?? 0), moduleBytes(bundle)])
    let timer: number | undefined
    try {
      const loaded = await new Promise<Loaded>((resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error('The plugin took too long to start. Try again.')), 15000)
        node.port.onmessage = (event: MessageEvent<ClapOut>) => {
          const m = event.data
          if (m.type === 'loaded') resolve(m)
          else if (m.type === 'error') reject(new Error(m.message))
          else if (m.type === 'log') console.info(`[clap] ${m.line}`)
        }
        // Each node gets its own copy; the worklet compiles the module once and keeps it under the key.
        const bytes = wasm.slice(0)
        node.port.postMessage({ type: 'load', bytes, key: bundle, pluginId: options.pluginId } satisfies ClapIn, [bytes])
      })
      return new ClapPlugin(node, bundle, loaded)
    } catch (error) {
      node.port.postMessage({ type: 'stop' } satisfies ClapIn)
      throw error
    } finally {
      window.clearTimeout(timer)
    }
  }

  private fromHost(m: ClapOut): void {
    switch (m.type) {
      case 'error':
        console.error(`[clap] ${this.name}: ${m.message}`)
        break
      case 'log':
        console.info(`[clap] ${this.name}: ${m.line}`)
        break
      case 'gui':
        this.guiReply?.(m)
        this.guiReply = null
        break
      case 'send':
        this.toPage?.(m.bytes)
        break
      case 'paramText': {
        const param = this.params.find((p) => p.id === m.id)
        if (param) {
          param.value = m.value
          param.text = m.text
        }
        this.latency = m.latency
        this.onChange?.()
        break
      }
      case 'params':
        this.updateParams(m)
        this.paramsReplies.shift()?.()
        break
      case 'state':
        this.stateReplies.shift()?.(m.bytes)
        break
      case 'dirty':
        // The plugin's own window changed something: read the values back.
        this.node.port.postMessage({ type: 'getParams' } satisfies ClapIn)
        this.paramsReplies.push(() => {})
        break
      case 'latency':
        this.latency = m.samples
        this.onChange?.()
        break
    }
  }

  private updateParams(m: Params): void {
    this.params = m.params
    this.latency = m.latency
    this.onChange?.()
  }

  /** A MIDI message at AudioContext time `time`, or at the start of the next block. */
  midi(data: [number, number, number], time?: number): void {
    this.node.port.postMessage({ type: 'midi', data, time } satisfies ClapIn)
  }

  /** Sets the parameter called `name`. */
  param(name: string, value: number, time?: number): void {
    const param = this.params.find((p) => p.name === name)
    if (!param) throw new Error(`${this.name} has no parameter ${name}.`)
    this.setParam(param.id, value, time)
  }

  /** Sets parameter `id`; its text arrives with onChange. */
  setParam(id: number, value: number, time?: number): void {
    const param = this.params.find((p) => p.id === id)
    if (param) param.value = value
    this.node.port.postMessage({ type: 'param', id, value, time } satisfies ClapIn)
  }

  /** The plugin's state, or null when it keeps none. */
  saveState(): Promise<ArrayBuffer | null> {
    return new Promise((resolve) => {
      this.stateReplies.push(resolve)
      this.node.port.postMessage({ type: 'saveState' } satisfies ClapIn)
    })
  }

  /** Restores a state from saveState and reads the parameters back. */
  loadState(bytes: ArrayBuffer): Promise<void> {
    return new Promise((resolve) => {
      this.paramsReplies.push(resolve)
      this.node.port.postMessage({ type: 'loadState', bytes } satisfies ClapIn, [bytes])
    })
  }

  /**
   * Shows the plugin's window in a picture-in-picture window that stays on top of every other window. Browsers
   * without Document Picture-in-Picture (Firefox, Safari) get a panel floating over the page instead. Call from a
   * click: a picture-in-picture window needs one.
   */
  async openWindow(): Promise<void> {
    if (this.surface) {
      this.surface.focus()
      return
    }
    if (!this.hasGui) throw new Error(`${this.name} has no window.`)
    const gui = await new Promise<Gui>((resolve) => {
      this.guiReply = resolve
      this.node.port.postMessage({ type: 'openGui' } satisfies ClapIn)
    })
    if (!gui.uri) throw new Error(`${this.name} has no window.`)

    const frame = document.createElement('iframe')
    frame.title = this.name
    frame.src = new URL(`/media/${this.bundle}/${gui.uri.replace(/^\//, '')}`, location.href).href
    // Messages from the page arrive at its parent and go to the plugin. In a picture-in-picture window they belong
    // to that window's realm, where instanceof ArrayBuffer against this page's ArrayBuffer is false.
    const relay = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || Object.prototype.toString.call(event.data) !== '[object ArrayBuffer]') return
      const bytes = event.data
      this.node.port.postMessage({ type: 'receive', bytes } satisfies ClapIn, [bytes])
    }
    const closed = () => {
      this.surface = null
      this.toPage = null
      this.closeGui()
    }

    const pip = (window as unknown as { documentPictureInPicture?: DocumentPictureInPicture }).documentPictureInPicture
    if (pip) {
      let win: Window
      try {
        win = await pip.requestWindow({ width: gui.width, height: gui.height })
      } catch (error) {
        this.closeGui()
        throw error
      }
      win.document.title = this.name
      win.document.body.style.cssText = 'margin: 0; overflow: hidden; background: #000'
      frame.style.cssText = 'display: block; border: 0; width: 100vw; height: 100vh'
      win.addEventListener('message', relay)
      win.addEventListener('pagehide', closed, { once: true })
      win.document.body.append(frame)
      // Plugin pages accept messages only from their parent, and a message's source is the window whose script
      // posts it. So the post runs in a function of the picture-in-picture window's own realm.
      const post = new (win as unknown as { Function: FunctionConstructor }).Function('frame', 'bytes',
        'frame.contentWindow?.postMessage(bytes, "*", [bytes])') as (frame: HTMLIFrameElement, bytes: ArrayBuffer) => void
      this.toPage = (bytes) => post(frame, bytes)
      this.surface = { focus: () => win.focus(), close: () => win.close() }
    } else {
      const panel = floatingPanel(this.name, frame, gui.width, gui.height)
      window.addEventListener('message', relay)
      const close = () => {
        window.removeEventListener('message', relay)
        panel.remove()
        closed()
      }
      panel.querySelector('button')?.addEventListener('click', close)
      document.body.append(panel)
      this.toPage = (bytes) => frame.contentWindow?.postMessage(bytes, '*', [bytes])
      this.surface = { focus: () => frame.focus(), close }
    }
  }

  private closeGui(): void {
    this.node.port.postMessage({ type: 'closeGui' } satisfies ClapIn)
  }

  destroy(): void {
    this.surface?.close()
    this.node.port.postMessage({ type: 'stop' } satisfies ClapIn)
    this.node.disconnect()
  }
}

/** A panel over the page with a title bar to drag it by and a close button, holding `frame` at the page's size. */
function floatingPanel(title: string, frame: HTMLIFrameElement, width: number, height: number): HTMLElement {
  const panel = document.createElement('div')
  panel.className = 'clap-panel'
  panel.style.cssText = 'position: fixed; right: 16px; bottom: 16px; z-index: 1000; background: #111; color: #eee; ' +
    'border-radius: 8px; box-shadow: 0 8px 32px rgb(0 0 0 / 45%); overflow: hidden; font: 13px system-ui, sans-serif'
  const bar = document.createElement('div')
  bar.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 4px 4px 10px; cursor: move; user-select: none'
  const name = document.createElement('span')
  name.textContent = title
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '×'
  close.setAttribute('aria-label', `Close ${title}`)
  close.style.cssText = 'border: 0; background: none; color: inherit; font-size: 18px; line-height: 1; padding: 2px 8px; cursor: pointer'
  bar.append(name, close)
  frame.style.cssText = `display: block; border: 0; width: ${width}px; height: ${height}px`
  panel.append(bar, frame)

  bar.addEventListener('pointerdown', (down) => {
    if (down.target === close) return
    const box = panel.getBoundingClientRect()
    const dx = down.clientX - box.left
    const dy = down.clientY - box.top
    bar.setPointerCapture(down.pointerId)
    const move = (event: PointerEvent) => {
      panel.style.left = `${Math.min(Math.max(0, event.clientX - dx), innerWidth - box.width)}px`
      panel.style.top = `${Math.min(Math.max(0, event.clientY - dy), innerHeight - box.height)}px`
      panel.style.right = panel.style.bottom = 'auto'
    }
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', () => bar.removeEventListener('pointermove', move), { once: true })
  })
  return panel
}
