/**
 * Lightweight stub for `three/webgpu`.
 *
 * `three-render-objects` statically imports `WebGPURenderer` from `three/webgpu`
 * even when running in default WebGL mode, pulling >500 kB of unused WebGPU
 * shader/backend code into the client bundle. OpenMemory's 3D Brain uses WebGL
 * with automatic 2D Canvas fallback.
 */
export class WebGPURenderer {
  constructor() {
    throw new Error("WebGPURenderer is not enabled in this build.");
  }
}
