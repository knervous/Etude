/// <reference lib="webworker" />
import { createView3D } from './view3d'
import type { FromView, ToView } from './view3dProtocol'

/** Draws the 3D views off the page's main thread (view3d.ts), so MIDI arriving there never waits for a frame. */
const scope = self as unknown as DedicatedWorkerGlobalScope
const handle = createView3D((msg: FromView) => scope.postMessage(msg), 'worker')
scope.onmessage = (e: MessageEvent<ToView>) => handle(e.data)
