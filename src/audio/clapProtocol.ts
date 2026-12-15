/** Messages between the page and the CLAP host worklet (clapHost.worklet.ts). */
export const CLAP_HOST_NAME = 'etude-clap-host'

export interface ClapParam {
  id: number
  name: string
  min: number
  max: number
  defaultValue: number
  value: number
  text: string
}

/** `time` is an AudioContext time in seconds. Events without one play at the start of the next block. */
export type ClapIn =
  /** `key` names the module: each is compiled once per audio context, then reused for more plugins. */
  | { type: 'load'; bytes: ArrayBuffer; key: string; pluginId?: string }
  /** Lists the module's plugins without creating one; the node is done after. */
  | { type: 'describe'; bytes: ArrayBuffer; key: string }
  | { type: 'midi'; data: [number, number, number]; time?: number }
  | { type: 'param'; id: number; value: number; time?: number }
  /** Opens the plugin's window (its webview page) or closes it. */
  | { type: 'openGui' }
  | { type: 'closeGui' }
  /** A message from the plugin's page. */
  | { type: 'receive'; bytes: ArrayBuffer }
  /** Asks for every parameter's value and text. */
  | { type: 'getParams' }
  | { type: 'saveState' }
  | { type: 'loadState'; bytes: ArrayBuffer }
  | { type: 'stop' }

/** A plugin a module offers, from its CLAP descriptor. */
export interface ClapDescriptor {
  id: string
  name: string
  vendor: string
  description: string
  features: string[]
}

export type ClapOut =
  | { type: 'loaded'; id: string; name: string; params: ClapParam[]; latency: number; memoryBytes: number; hasGui: boolean }
  /** The page to show, relative to the bundle, and its size in CSS pixels; no uri when the plugin has no window. */
  | { type: 'gui'; uri: string | null; width: number; height: number }
  /** A message for the plugin's page. */
  | { type: 'send'; bytes: ArrayBuffer }
  /** The plugin's text for a value just set, and its latency in samples. */
  | { type: 'paramText'; id: number; value: number; text: string; latency: number }
  | { type: 'params'; params: ClapParam[]; latency: number }
  /** The plugin's state, or null when it has none. */
  | { type: 'state'; bytes: ArrayBuffer | null }
  /** The plugin's state changed, e.g. from its own window. */
  | { type: 'dirty' }
  | { type: 'latency'; samples: number }
  | { type: 'described'; plugins: ClapDescriptor[] }
  | { type: 'log'; line: string }
  | { type: 'error'; message: string }
