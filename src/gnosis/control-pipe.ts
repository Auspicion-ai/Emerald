import { PassThrough } from 'node:stream'
import { limitValue } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import type { BridgeControlAck } from '../shared/emerald/result.js'
import type { BridgeAuthState } from './auth.js'

export interface ControlPipeOptions {
  readonly maxFrameBytes?: number
  readonly onLog?: (event: string, refusalName?: string) => void
}

export interface ControlPipeHandle {
  readonly input: NodeJS.ReadableStream
  readonly output: NodeJS.WritableStream
  readonly ready: Promise<void>
  close(): void
}

/**
 * Dedicated OS-private control channel over a spawned pipe pair (fd3 host->bridge, fd4 bridge->host).
 * stdout/stderr stay log-only. The bridge opens with a bridge-issued controlHello (and optional bridge
 * identity signature), then processes closed JSON-line control frames with bounded size and unified acks.
 */
export function createControlPipeChannel(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  auth: BridgeAuthState,
  opts: ControlPipeOptions = {}
): ControlPipeHandle {
  const maxFrame = opts.maxFrameBytes ?? limitValue('MAX_CONTROL_MESSAGE_BYTES')
  let buffer = Buffer.alloc(0)
  let closed = false
  const writeFrame = (frame: unknown): void => {
    if (closed) return
    try { output.write(`${JSON.stringify(frame)}\n`) } catch { /* host channel unavailable: fail closed */ }
  }
  const conn = auth.createControlConnection()
  writeFrame({ type: 'controlHello', ...auth.signControlHello(conn.connNonce) })
  const closeConnection = (): void => {
    if (closed) return
    closed = true
    try { (input as PassThrough).destroy?.() } catch { /* ignore */ }
  }
  const ready = new Promise<void>((resolve) => {
    const finish = (): void => { closed = true; resolve() }
    input.on('end', finish)
    input.on('close', finish)
    input.on('error', finish)
    input.on('data', (chunk: Buffer | string) => {
      if (closed) return
      buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')])
      if (buffer.length > maxFrame * 2) {
        opts.onLog?.('control', 'OversizeInput')
        closeConnection()
        return
      }
      let idx: number
      while ((idx = buffer.indexOf(0x0a)) >= 0) {
        const line = buffer.subarray(0, idx).toString('utf8').replace(/\r$/, '')
        buffer = buffer.subarray(idx + 1)
        if (line.length === 0) continue
        if (Buffer.byteLength(line, 'utf8') > maxFrame) {
          opts.onLog?.('control', 'OversizeInput')
          closeConnection()
          return
        }
        const ctx: CorrelationContext = { correlationId: 'control-pipe' }
        const out: Outcome<BridgeControlAck> = auth.handleControlMessage(conn, line)
        if (out.ok) {
          writeFrame({ seq: out.value.seq, applied: out.value.applied })
        } else {
          opts.onLog?.('control', out.refusal.name)
          let seq: number | null = null
          let op: unknown
          try {
            const parsed = JSON.parse(line) as { seq?: unknown; op?: unknown }
            if (parsed && typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) && parsed.seq >= 1) seq = parsed.seq
            op = parsed?.op
          } catch { seq = null }
          if (seq !== null) writeFrame({ seq, applied: false, error: out.refusal.name })
          else { closeConnection(); return }
          if (out.refusal.name === 'Unauthenticated' && (op === 'controlAuth' || !conn.authenticated)) {
            closeConnection()
            return
          }
        }
      }
    })
  })
  return {
    input,
    output,
    ready,
    close() {
      if (closed) return
      closed = true
      try { (input as PassThrough).destroy?.() } catch { /* ignore */ }
    }
  }
}

void ok
void refuse
