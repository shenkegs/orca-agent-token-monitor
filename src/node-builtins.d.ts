// The plugin type set (`.orca/types`) has no Node typings, but a trusted-worker plugin runs
// as real Node. Shorthand ambient declarations keep `tsc -p .` green without pulling
// @types/node into the folder; the runtime resolves the real modules.
declare module 'node:fs'
declare module 'node:fs/promises'
declare module 'node:os'
declare module 'node:path'
declare module 'node:sqlite'

/** The trusted worker runs as real Node; only what the sources touch needs a shape. */
declare const process: { env: Record<string, string | undefined> }

/** The trusted worker runs as real Node; only the buffer methods the sources touch. */
interface Buffer extends Uint8Array {
  toString(encoding?: string, start?: number, end?: number): string
  subarray(start?: number, end?: number): Buffer
  equals(other: Buffer): boolean
  indexOf(value: string | number, byteOffset?: number): number
  lastIndexOf(value: string | number, byteOffset?: number): number
}

declare const Buffer: {
  alloc(size: number): Buffer
  allocUnsafe(size: number): Buffer
  concat(list: readonly Buffer[]): Buffer
  from(data: string | Uint8Array): Buffer
}
