/**
 * A WebCLAP host in an AudioWorklet: runs a CLAP plugin built to WebAssembly (a .wclap bundle's module.wasm) on the
 * audio thread and plays it with MIDI and parameter events from the page, placed at their sample in the block.
 * Adapted from the open-webclap test host by André Michelle (MIT, https://github.com/andremichelle/open-webclap),
 * including the plugin window: its webview page, shown by the page, with messages relayed through here. Calls CLAP
 * declares main-thread run here too, between process calls, as in openDAW.
 * Struct offsets are wasm32.
 */
import { CLAP_HOST_NAME, type ClapDescriptor, type ClapIn, type ClapOut, type ClapParam } from './clapProtocol'

declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void

const QUANTUM = 128
/** Bytes per input event slot: the largest event sent, clap_event_param_value. */
const EVENT_SLOT = 48
const MAX_EVENTS = 512
/** Room for one message from the plugin's page. */
const SCRATCH_BYTES = 1 << 16
const EVENT = { PARAM_VALUE: 5, MIDI: 10 }

type WasmFn = (...args: never[]) => unknown

/** Compiled modules by key, shared by every plugin of this audio context. */
const modules = new Map<string, Promise<WebAssembly.Module>>()
type Pending = { time: number | undefined; offset: number } & (
  | { type: 'midi'; data: [number, number, number] }
  | { type: 'param'; id: number; value: number })

interface Port {
  channels: number[]
}

// AudioWorkletGlobalScope has no TextEncoder or TextDecoder.
function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = []
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return new Uint8Array(bytes)
}

function decodeUtf8(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++]
    let c = b
    if (b >= 0xf0) c = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63)
    else if (b >= 0xe0) c = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63)
    else if (b >= 0xc0) c = ((b & 31) << 6) | (bytes[i++] & 63)
    text += String.fromCodePoint(c)
  }
  return text
}

/** A wasm function wrapping a JS function, so it can go into the plugin's function table. */
const VALTYPE = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c }
type ValType = keyof typeof VALTYPE
function trampoline(params: ValType[], results: ValType[], fn: (...args: never[]) => unknown): WebAssembly.ExportValue {
  const name = (s: string) => [s.length, ...[...s].map((c) => c.charCodeAt(0))]
  const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes]
  const type = [1, 0x60, params.length, ...params.map((t) => VALTYPE[t]), results.length, ...results.map((t) => VALTYPE[t])]
  const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, type),
    ...section(2, [1, ...name('e'), ...name('f'), 0x00, 0x00]),
    ...section(7, [1, ...name('f'), 0x00, 0x00])])
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { f: fn } }).exports.f
}

/**
 * WASI preview 1 as far as plugins use it: console output, clocks and random numbers. No files: no preopened
 * directories, so every file call fails.
 */
function wasiImports(module: WebAssembly.Module, memory: () => WebAssembly.Memory, log: (line: string) => void): WebAssembly.Imports {
  const view = () => new DataView(memory().buffer)
  const lines = ['', '', '']
  const shim: Record<string, (...args: never[]) => unknown> = {
    args_get: () => 0,
    environ_get: () => 0,
    args_sizes_get: (count: number, size: number) => (view().setUint32(count, 0, true), view().setUint32(size, 0, true), 0),
    environ_sizes_get: (count: number, size: number) => (view().setUint32(count, 0, true), view().setUint32(size, 0, true), 0),
    // currentTime stands still during a call and worklets have no performance.now, so both clocks use the wall clock.
    clock_time_get: (_id: number, _precision: bigint, out: number) => (view().setBigUint64(out, BigInt(Date.now()) * 1000000n, true), 0),
    fd_write: (fd: number, iovs: number, count: number, written: number) => {
      const v = view()
      const bytes = new Uint8Array(memory().buffer)
      let text = ''
      let total = 0
      for (let i = 0; i < count; i++) {
        const ptr = v.getUint32(iovs + i * 8, true)
        const len = v.getUint32(iovs + i * 8 + 4, true)
        text += decodeUtf8(bytes.subarray(ptr, ptr + len))
        total += len
      }
      v.setUint32(written, total, true)
      if (fd === 1 || fd === 2) {
        const parts = (lines[fd] + text).split('\n')
        lines[fd] = parts.pop() ?? ''
        parts.forEach((line) => log(line))
      }
      return 0
    },
    fd_prestat_get: () => 8, // EBADF
    fd_close: () => 8,
    fd_fdstat_get: (fd: number, out: number) => {
      if (fd > 2) return 8
      new Uint8Array(memory().buffer).fill(0, out, out + 24)
      view().setUint8(out, 2)
      return 0
    },
    proc_exit: (code: number) => {
      throw new Error(`The plugin exited with code ${code}.`)
    },
    // Worklets have no crypto. Seeds for noise and drift, nothing secret.
    random_get: (ptr: number, len: number) => {
      const bytes = new Uint8Array(memory().buffer, ptr, len)
      for (let i = 0; i < len; i++) bytes[i] = Math.random() * 256
      return 0
    },
    sched_yield: () => 0,
  }
  const imports: Record<string, Record<string, (...args: never[]) => unknown>> = {}
  for (const entry of WebAssembly.Module.imports(module)) {
    if (entry.kind !== 'function') continue
    const ns = (imports[entry.module] ??= {})
    ns[entry.name] = shim[entry.name] ?? (() => {
      log(`Unsupported import ${entry.module}.${entry.name}`)
      return 52 // ENOSYS
    })
  }
  return imports
}

class ClapHost extends AudioWorkletProcessor {
  private ready = false
  private stopped = false
  private memory!: WebAssembly.Memory
  private table!: WebAssembly.Table
  private malloc!: (size: number) => number
  private plugin = 0
  private host = 0
  private params = 0
  private stateExt = 0
  private latencyExt = 0
  private ostream = 0
  private istream = 0
  private writeChunks: Uint8Array[] = []
  private readSource: { bytes: Uint8Array; cursor: number } | null = null
  private gui = 0
  private webview = 0
  private guiOpen = false
  private scratch = 0
  private processPtr = 0
  private inEvents = 0
  private outEvents = 0
  private eventSlots = 0
  private eventCount = 0
  private infoPtr = 0
  private valuePtr = 0
  private textPtr = 0
  private inputPorts: Port[] = []
  private outputPorts: Port[] = []
  private steadyTime = 0n
  private pending: Pending[] = []
  private mainThreadRequested = false
  private flushRequested = false
  private inProcess = false

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<ClapIn>) => {
      this.handle(event.data).catch((error: unknown) => this.fail(error))
    }
  }

  private post(message: ClapOut): void {
    this.port.postMessage(message)
  }

  private fail(error: unknown): void {
    this.ready = false
    this.post({ type: 'error', message: String((error as Error)?.stack ?? error) })
  }

  private log(line: string): void {
    this.post({ type: 'log', line })
  }

  // Memory helpers. malloc can grow the memory, which detaches the buffer of every view taken before it, so views
  // are taken after the allocations they write into.

  private get view(): DataView {
    return new DataView(this.memory.buffer)
  }

  private get u8(): Uint8Array {
    return new Uint8Array(this.memory.buffer)
  }

  private u32(ptr: number): number {
    return this.view.getUint32(ptr, true)
  }

  /** The function a struct field points to, called through the plugin's table. */
  private fn<T extends WasmFn = (...args: number[]) => number>(ptr: number): T {
    return this.table.get(this.u32(ptr)) as T
  }

  private cstr(ptr: number): string {
    const bytes = this.u8
    let end = ptr
    while (bytes[end] !== 0) end++
    return decodeUtf8(bytes.subarray(ptr, end))
  }

  private allocString(text: string): number {
    const bytes = encodeUtf8(text)
    const ptr = this.malloc(bytes.length + 1)
    this.u8.set(bytes, ptr)
    this.u8[ptr + bytes.length] = 0
    return ptr
  }

  private install(ptr: number, params: ValType[], results: ValType[], fn: (...args: never[]) => unknown): void {
    const index = this.table.grow(1)
    this.table.set(index, trampoline(params, results, fn) as unknown as WebAssembly.ExportValue & ((...args: never[]) => unknown))
    this.view.setUint32(ptr, index, true)
  }

  private async handle(m: ClapIn): Promise<void> {
    switch (m.type) {
      case 'load':
        await this.load(m.bytes, m.key, m.pluginId)
        return
      case 'describe':
        await this.describe(m.bytes, m.key)
        return
      case 'midi':
        this.queue({ type: 'midi', data: m.data, time: m.time, offset: 0 })
        break
      case 'param':
        this.queue({ type: 'param', id: m.id, value: m.value, time: m.time, offset: 0 })
        if (this.ready && this.params) {
          this.post({ type: 'paramText', id: m.id, value: m.value, text: this.valueText(m.id, m.value), latency: this.latency() })
        }
        break
      case 'getParams':
        if (this.ready) this.post({ type: 'params', params: this.paramInfos(), latency: this.latency() })
        break
      case 'saveState':
        this.post({ type: 'state', bytes: this.ready ? this.saveState() : null })
        return
      case 'loadState':
        if (!this.ready) return
        this.loadState(m.bytes)
        this.post({ type: 'params', params: this.paramInfos(), latency: this.latency() })
        break
      case 'openGui':
        this.openGui()
        break
      case 'closeGui':
        this.closeGui()
        break
      case 'receive':
        if (!this.ready || !this.webview || !this.guiOpen) return
        if (m.bytes.byteLength > SCRATCH_BYTES) throw new Error(`The page's message is too large: ${m.bytes.byteLength} bytes.`)
        this.u8.set(new Uint8Array(m.bytes), this.scratch)
        this.fn(this.webview + 8)(this.plugin, this.scratch, m.bytes.byteLength)
        break
      case 'stop':
        this.stop()
        return
    }
    this.afterMainThreadCall()
  }

  private queue(event: Pending): void {
    // Keep the queue in time order; events without a time go before all timed ones still waiting.
    const time = event.time ?? -Infinity
    let i = this.pending.length
    while (i > 0 && (this.pending[i - 1].time ?? -Infinity) > time) i--
    this.pending.splice(i, 0, event)
  }

  /** Compiles (once per key) and starts the module, and returns its plugin factory. */
  private async open(bytes: ArrayBuffer, key: string): Promise<number> {
    let compiled = modules.get(key)
    if (!compiled) {
      compiled = WebAssembly.compile(bytes)
      modules.set(key, compiled)
      compiled.catch(() => modules.delete(key))
    }
    const module = await compiled
    let memory: WebAssembly.Memory | null = null
    const instance = await WebAssembly.instantiate(module, wasiImports(module, () => memory!, (line) => this.log(line)))
    const exports = instance.exports as Record<string, unknown>
    memory = exports.memory as WebAssembly.Memory
    if (!memory || !exports.__indirect_function_table || !exports.malloc || !exports.clap_entry) {
      throw new Error('The module lacks memory, __indirect_function_table, malloc or clap_entry.')
    }
    if (typeof exports._initialize === 'function') (exports._initialize as () => void)()
    this.memory = memory
    this.table = exports.__indirect_function_table as WebAssembly.Table
    this.malloc = exports.malloc as (size: number) => number

    const entry = (exports.clap_entry as WebAssembly.Global).value as number
    if (!this.fn(entry + 12)(this.allocString('/'))) throw new Error('clap_entry.init failed.')
    const factory = this.fn(entry + 20)(this.allocString('clap.plugin-factory'))
    if (!factory) throw new Error('The module has no plugin factory.')
    return factory
  }

  private async describe(bytes: ArrayBuffer, key: string): Promise<void> {
    const factory = await this.open(bytes, key)
    const plugins: ClapDescriptor[] = []
    const count = this.fn(factory)(factory)
    for (let i = 0; i < count; i++) {
      const d = this.fn(factory + 4)(factory, i)
      if (!d) continue
      const text = (offset: number) => (this.u32(d + offset) ? this.cstr(this.u32(d + offset)) : '')
      const features: string[] = []
      for (let p = this.u32(d + 44); p && this.u32(p); p += 4) features.push(this.cstr(this.u32(p)))
      plugins.push({ id: text(12), name: text(16), vendor: text(20), description: text(40), features })
    }
    this.post({ type: 'described', plugins })
    this.stopped = true
  }

  private async load(bytes: ArrayBuffer, key: string, pluginId?: string): Promise<void> {
    const factory = await this.open(bytes, key)
    const count = this.fn(factory)(factory)
    let descriptor = 0
    let id = ''
    for (let i = 0; i < count && !descriptor; i++) {
      const d = this.fn(factory + 4)(factory, i)
      const candidate = this.cstr(this.u32(d + 12))
      if (!pluginId || candidate === pluginId) {
        descriptor = d
        id = candidate
      }
    }
    if (!descriptor) throw new Error(`The module has no plugin ${pluginId}.`)

    this.createHost()
    this.plugin = this.fn(factory + 8)(factory, this.host, this.allocString(id))
    if (!this.plugin) throw new Error(`create_plugin(${id}) failed.`)
    if (!this.fn(this.plugin + 8)(this.plugin)) throw new Error('plugin.init failed.')

    const extension = (name: string) => this.fn(this.plugin + 40)(this.plugin, this.allocString(name))
    this.params = extension('clap.params')
    this.gui = extension('clap.gui')
    this.webview = extension('clap.webview/3')
    const audioPorts = extension('clap.audio-ports')
    this.stateExt = extension('clap.state')
    this.latencyExt = extension('clap.latency')

    this.createProcess(audioPorts)
    if (!this.fn(this.plugin + 16)(this.plugin, sampleRate, 1, QUANTUM)) throw new Error('plugin.activate failed.')
    this.fn(this.plugin + 24)(this.plugin)
    this.ready = true

    this.post({
      type: 'loaded',
      id,
      name: this.cstr(this.u32(descriptor + 16)),
      params: this.paramInfos(),
      latency: this.latency(),
      memoryBytes: this.memory.buffer.byteLength,
      hasGui: !!(this.gui && this.webview),
    })
  }

  /** Creates the plugin's webview window and tells the page which page to show, at what size. */
  private openGui(): void {
    const none = () => this.post({ type: 'gui', uri: null, width: 0, height: 0 })
    if (!this.ready || !this.gui || !this.webview) return none()
    if (!this.guiOpen) {
      const api = this.allocString('webview')
      if (!this.fn(this.gui + 8)(this.plugin, api, 0)) return none()
      const window = this.malloc(8)
      this.view.setUint32(window, api, true)
      this.view.setUint32(window + 4, 0, true)
      this.fn(this.gui + 40)(this.plugin, window)
      this.fn(this.gui + 52)(this.plugin)
      this.guiOpen = true
    }
    const size = this.malloc(8)
    this.fn(this.gui + 20)(this.plugin, size, size + 4)
    const length = this.fn(this.webview)(this.plugin, this.textPtr, 256)
    this.post({ type: 'gui', uri: length > 0 ? this.cstr(this.textPtr) : null, width: this.u32(size), height: this.u32(size + 4) })
  }

  private closeGui(): void {
    if (!this.guiOpen) return
    this.guiOpen = false
    this.fn(this.gui + 56)(this.plugin)
    this.fn(this.gui + 12)(this.plugin)
  }

  private createHost(): void {
    const host = this.malloc(48)
    const extensions = new Map<string, number>()
    const ext = (name: string, size: number) => {
      const ptr = this.malloc(size)
      extensions.set(name, ptr)
      return ptr
    }
    const strings = ['Étude', 'Étude', '', '1.0'].map((text) => this.allocString(text))
    const v = this.view
    v.setUint32(host, 1, true)
    v.setUint32(host + 4, 2, true)
    v.setUint32(host + 8, 0, true)
    v.setUint32(host + 12, 0, true)
    strings.forEach((ptr, i) => v.setUint32(host + 16 + i * 4, ptr, true))
    this.install(host + 32, ['i32', 'i32'], ['i32'], (_h: number, idPtr: number) => extensions.get(this.cstr(idPtr)) ?? 0)
    this.install(host + 36, ['i32'], [], () => this.log('The plugin asked for a restart, which Étude ignores.'))
    this.install(host + 40, ['i32'], [], () => {})
    this.install(host + 44, ['i32'], [], () => {
      this.mainThreadRequested = true
    })

    const params = ext('clap.params', 12)
    this.install(params, ['i32', 'i32'], [], () => {})
    this.install(params + 4, ['i32', 'i32', 'i32'], [], () => {})
    this.install(params + 8, ['i32'], [], () => {
      this.flushRequested = true
    })

    const state = ext('clap.state', 4)
    this.install(state, ['i32'], [], () => this.post({ type: 'dirty' }))

    const latency = ext('clap.latency', 4)
    this.install(latency, ['i32'], [], () => this.post({ type: 'latency', samples: this.latency() }))

    const log = ext('clap.log', 4)
    this.install(log, ['i32', 'i32', 'i32'], [], (_h: number, severity: number, msg: number) => this.log(`(${severity}) ${this.cstr(msg)}`))

    // The window: a fixed-size page, so resize and show requests are refused.
    const gui = ext('clap.gui', 20)
    this.install(gui, ['i32'], [], () => {})
    this.install(gui + 4, ['i32', 'i32', 'i32'], ['i32'], () => 0)
    this.install(gui + 8, ['i32'], ['i32'], () => 0)
    this.install(gui + 12, ['i32'], ['i32'], () => 0)
    this.install(gui + 16, ['i32', 'i32'], [], () => {})

    const webview = ext('clap.webview/3', 4)
    this.install(webview, ['i32', 'i32', 'i32'], ['i32'], (_h: number, ptr: number, size: number) => {
      if (!this.guiOpen) return 0
      const bytes = this.u8.slice(ptr, ptr + size).buffer
      this.port.postMessage({ type: 'send', bytes } satisfies ClapOut, [bytes])
      return 1
    })

    const threadCheck = ext('clap.thread-check', 8)
    this.install(threadCheck, ['i32'], ['i32'], () => (this.inProcess ? 0 : 1))
    this.install(threadCheck + 4, ['i32'], ['i32'], () => (this.inProcess ? 1 : 0))
    this.host = host
  }

  /** The plugin's audio ports; without clap.audio-ports, one stereo output. */
  private portChannels(audioPorts: number, isInput: boolean): number[] {
    if (!audioPorts) return isInput ? [] : [2]
    const count = this.fn(audioPorts)(this.plugin, isInput ? 1 : 0)
    const info = this.malloc(276)
    const list: number[] = []
    for (let i = 0; i < count; i++) {
      if (this.fn(audioPorts + 4)(this.plugin, i, isInput ? 1 : 0, info)) list.push(this.u32(info + 264))
    }
    return list
  }

  /** clap_audio_buffer[] for the ports, 24 bytes each, and QUANTUM floats per channel. */
  private createPorts(channelCounts: number[]): { buffers: number; ports: Port[] } {
    const buffers = this.malloc(Math.max(1, channelCounts.length) * 24)
    const made = channelCounts.map((count) => ({
      data: this.malloc(count * 4),
      channels: Array.from({ length: count }, () => this.malloc(QUANTUM * 4)),
    }))
    const v = this.view
    made.forEach(({ data, channels }, i) => {
      const buffer = buffers + i * 24
      channels.forEach((channel, ch) => v.setUint32(data + ch * 4, channel, true))
      v.setUint32(buffer, data, true)
      v.setUint32(buffer + 4, 0, true)
      v.setUint32(buffer + 8, channels.length, true)
      v.setUint32(buffer + 12, 0, true)
      v.setBigUint64(buffer + 16, 0n, true)
    })
    return { buffers, ports: made.map(({ channels }) => ({ channels })) }
  }

  private createProcess(audioPorts: number): void {
    this.processPtr = this.malloc(40)
    const inputs = this.createPorts(this.portChannels(audioPorts, true))
    const outputs = this.createPorts(this.portChannels(audioPorts, false))
    this.inputPorts = inputs.ports
    this.outputPorts = outputs.ports
    this.eventSlots = this.malloc(EVENT_SLOT * MAX_EVENTS)
    this.inEvents = this.malloc(12)
    this.install(this.inEvents + 4, ['i32'], ['i32'], () => this.eventCount)
    this.install(this.inEvents + 8, ['i32', 'i32'], ['i32'], (_l: number, index: number) =>
      index < this.eventCount ? this.eventSlots + index * EVENT_SLOT : 0)
    // The plugin's own events (gestures, parameter changes from its editor) have nowhere to go yet.
    this.outEvents = this.malloc(8)
    this.install(this.outEvents + 4, ['i32', 'i32'], ['i32'], () => 1)
    this.infoPtr = this.malloc(1320)
    this.valuePtr = this.malloc(8)
    this.textPtr = this.malloc(256)
    this.scratch = this.malloc(SCRATCH_BYTES)
    // clap_ostream and clap_istream for the state: ctx, then write or read.
    this.ostream = this.malloc(8)
    this.install(this.ostream + 4, ['i32', 'i32', 'i64'], ['i64'], (_s: number, ptr: number, size: bigint) => {
      this.writeChunks.push(this.u8.slice(ptr, ptr + Number(size)))
      return size
    })
    this.istream = this.malloc(8)
    this.install(this.istream + 4, ['i32', 'i32', 'i64'], ['i64'], (_s: number, ptr: number, size: bigint) => {
      const source = this.readSource
      if (!source) return 0n
      const n = Math.min(Number(size), source.bytes.length - source.cursor)
      this.u8.set(source.bytes.subarray(source.cursor, source.cursor + n), ptr)
      source.cursor += n
      return BigInt(n)
    })

    const v = this.view
    v.setBigUint64(this.processPtr, 0n, true)
    v.setUint32(this.processPtr + 12, 0, true) // no transport
    v.setUint32(this.processPtr + 16, inputs.buffers, true)
    v.setUint32(this.processPtr + 20, outputs.buffers, true)
    v.setUint32(this.processPtr + 32, this.inEvents, true)
    v.setUint32(this.processPtr + 36, this.outEvents, true)
  }

  private latency(): number {
    return this.latencyExt ? this.fn(this.latencyExt)(this.plugin) : 0
  }

  private valueText(id: number, value: number): string {
    if (!this.params) return ''
    return this.fn(this.params + 12)(this.plugin, id, value, this.textPtr, 256) ? this.cstr(this.textPtr) : ''
  }

  private saveState(): ArrayBuffer | null {
    if (!this.stateExt) return null
    this.writeChunks = []
    const ok = this.fn(this.stateExt)(this.plugin, this.ostream)
    const chunks = this.writeChunks
    this.writeChunks = []
    if (!ok) return null
    const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const c of chunks) {
      bytes.set(c, offset)
      offset += c.length
    }
    return bytes.buffer
  }

  private loadState(buffer: ArrayBuffer): void {
    if (!this.stateExt) return
    this.readSource = { bytes: new Uint8Array(buffer), cursor: 0 }
    this.fn(this.stateExt + 4)(this.plugin, this.istream)
    this.readSource = null
  }

  private paramInfos(): ClapParam[] {
    if (!this.params) return []
    const count = this.fn(this.params)(this.plugin)
    const list: ClapParam[] = []
    for (let i = 0; i < count; i++) {
      if (!this.fn(this.params + 4)(this.plugin, i, this.infoPtr)) continue
      const v = this.view
      const info = this.infoPtr
      const id = v.getUint32(info, true)
      this.fn(this.params + 8)(this.plugin, id, this.valuePtr)
      const value = this.view.getFloat64(this.valuePtr, true)
      const text = this.fn(this.params + 12)(this.plugin, id, value, this.textPtr, 256) ? this.cstr(this.textPtr) : ''
      list.push({
        id,
        name: this.cstr(info + 12),
        min: v.getFloat64(info + 1296, true),
        max: v.getFloat64(info + 1304, true),
        defaultValue: v.getFloat64(info + 1312, true),
        value,
        text,
      })
    }
    return list
  }

  /** Writes the events due before `blockEnd` (an AudioContext time) into the input slots, at their sample. */
  private writeEvents(blockStart: number, blockEnd: number): void {
    let due = 0
    while (due < this.pending.length && due < MAX_EVENTS && (this.pending[due].time ?? -Infinity) < blockEnd) due++
    const events = this.pending.splice(0, due)
    const v = this.view
    const u8 = this.u8
    events.forEach((e, i) => {
      const p = this.eventSlots + i * EVENT_SLOT
      const offset = e.time === undefined ? 0 : Math.min(QUANTUM - 1, Math.max(0, Math.round((e.time - blockStart) * sampleRate)))
      u8.fill(0, p, p + EVENT_SLOT)
      v.setUint32(p + 4, offset, true)
      v.setUint16(p + 8, 0, true) // core event space
      if (e.type === 'param') {
        v.setUint32(p, 48, true)
        v.setUint16(p + 10, EVENT.PARAM_VALUE, true)
        v.setUint32(p + 16, e.id, true)
        v.setInt32(p + 24, -1, true)
        v.setInt16(p + 28, -1, true)
        v.setInt16(p + 30, -1, true)
        v.setInt16(p + 32, -1, true)
        v.setFloat64(p + 40, e.value, true)
      } else {
        v.setUint32(p, 24, true)
        v.setUint16(p + 10, EVENT.MIDI, true)
        v.setUint16(p + 16, 0, true)
        e.data.forEach((b, k) => v.setUint8(p + 18 + k, b))
      }
    })
    this.eventCount = events.length
  }

  /** Between process calls: flush if the plugin asked, and run on_main_thread if it was requested. */
  private afterMainThreadCall(): void {
    if (!this.ready) return
    if (this.flushRequested && this.params) {
      this.flushRequested = false
      this.eventCount = 0
      this.fn(this.params + 20)(this.plugin, this.inEvents, this.outEvents)
    }
    if (this.mainThreadRequested) {
      this.mainThreadRequested = false
      this.fn(this.plugin + 44)(this.plugin)
    }
  }

  private stop(): void {
    this.closeGui()
    if (this.ready) {
      this.fn(this.plugin + 28)(this.plugin)
      this.fn(this.plugin + 20)(this.plugin)
      this.fn(this.plugin + 12)(this.plugin)
    }
    this.ready = false
    this.stopped = true
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return false
    if (!this.ready) return true
    try {
      const blockStart = currentTime
      this.writeEvents(blockStart, blockStart + QUANTUM / sampleRate)
      const v = this.view
      v.setBigUint64(this.processPtr, this.steadyTime, true)
      v.setUint32(this.processPtr + 8, QUANTUM, true)
      this.inputPorts.forEach((port, k) => {
        const source = inputs[k]
        port.channels.forEach((channel, ch) => {
          const target = new Float32Array(this.memory.buffer, channel, QUANTUM)
          if (source?.length) target.set(source[Math.min(ch, source.length - 1)])
          else target.fill(0)
        })
      })
      v.setUint32(this.processPtr + 24, this.inputPorts.length, true)
      v.setUint32(this.processPtr + 28, this.outputPorts.length, true)
      this.inProcess = true
      this.fn(this.plugin + 36)(this.plugin, this.processPtr)
      this.inProcess = false
      this.eventCount = 0
      this.flushRequested = false
      this.steadyTime += BigInt(QUANTUM)

      const out = outputs[0]
      const main = this.outputPorts[0]
      if (main && out) {
        for (let ch = 0; ch < out.length; ch++) {
          out[ch].set(new Float32Array(this.memory.buffer, main.channels[Math.min(ch, main.channels.length - 1)], QUANTUM))
        }
      }
      if (this.mainThreadRequested) {
        this.mainThreadRequested = false
        this.fn(this.plugin + 44)(this.plugin)
      }
    } catch (error) {
      this.inProcess = false
      this.fail(error)
    }
    return true
  }
}

registerProcessor(CLAP_HOST_NAME, ClapHost)
