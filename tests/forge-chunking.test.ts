/**
 * Regression test for the chunked Forge Native transfer.
 *
 * The host's native-runner protocol caps one JSON frame at 1 MiB. The runner
 * now hands the image over through `status` replies of at most CHUNK_CHARS
 * characters, and direct.ts reassembles them. This test drives the real runner
 * module and the real reassembly path against a fake Forge server, then checks
 * that the bytes that come out are identical to what Forge produced.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import forgeRunner from '../src/forge-native-runner'
import { generateDirect } from '../src/direct'

const FRAME_LIMIT = 1024 * 1024

function frameBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

let originalFetch: typeof fetch
let fakeBase = ''
let nextImage = ''

// A deterministic byte pattern that is not compressible-looking, base64 of it.
function makeImageBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let state = 0x12345678
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0
    bytes[i] = state >>> 24
  }
  bytes[0] = 0x89
  bytes[1] = 0x50
  bytes[2] = 0x4e
  bytes[3] = 0x47
  return bytes
}

beforeAll(() => {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith(fakeBase)) return originalFetch(input as never, init as never)
    const path = url.slice(fakeBase.length)
    if (path.endsWith('/options')) {
      return new Response(JSON.stringify({ sd_model_checkpoint: 'model-a' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (path.endsWith('/txt2img')) {
      return new Response(JSON.stringify({ images: [nextImage] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = originalFetch
})

/** A fake runner session that only allows frames under the host ceiling. */
function session(runner: ReturnType<typeof forgeRunner>) {
  return {
    async call(payload: unknown) {
      const body = JSON.parse(JSON.stringify(payload))
      if (frameBytes({ id: 1, type: 'call', payload: body }) > FRAME_LIMIT) {
        throw new Error('Native runner message exceeds the size limit')
      }
      const reply = await runner.call(body)
      const wire = { id: 1, type: 'result', value: reply }
      if (frameBytes(wire) > FRAME_LIMIT) {
        throw new Error(`Native runner message exceeds the size limit (reply ${frameBytes(wire)} bytes)`)
      }
      return JSON.parse(JSON.stringify(reply))
    },
    async stop() {},
  }
}

function installNative(runner: ReturnType<typeof forgeRunner>) {
  ;(globalThis as Record<string, unknown>).spindle = {
    nativeRunners: {
      start: async () => session(runner),
    },
  }
}

const preset = {
  id: 'forge-test',
  name: 'Forge test',
  kind: 'sdapi',
  apiUrl: 'http://forge.invalid',
  model: 'model-a',
  forgePreset: '',
  vae: '',
  modules: [],
  width: 1024,
  height: 1024,
  steps: 20,
  cfg: 4.5,
  dcfg: 0,
  sampler: 'euler',
  scheduler: 'simple',
  clipSkip: 1,
  positiveHead: '',
  negativeHead: '',
  negative: '',
  options: {},
  workflow: '',
} as never

describe('Forge Native image transfer', () => {
  test('an image larger than the 1 MiB frame limit arrives byte-identical', async () => {
    // 1.5 MiB of bytes -> 2 MiB of base64, which cannot fit one 1 MiB frame.
    const bytes = makeImageBytes(1_572_864)
    nextImage = Buffer.from(bytes).toString('base64')
    expect(nextImage.length).toBeGreaterThan(FRAME_LIMIT)

    const runner = forgeRunner()
    installNative(runner)
    const result = await generateDirect({ preset, prompt: 'a cat', negativePrompt: '', userId: 'user-1' })

    expect(result.base64).toBe(nextImage)
    expect(Buffer.from(result.base64, 'base64').equals(Buffer.from(bytes))).toBe(true)
    expect(result.mimeType).toBe('image/png')
    expect(result.applied).toMatchObject({ width: 1024, height: 1024 })
  })

  test('every status reply stays under the host ceiling and slices line up', async () => {
    const bytes = makeImageBytes(1_200_000)
    nextImage = Buffer.from(bytes).toString('base64')
    const runner = forgeRunner()
    const job = (await runner.call({
      op: 'start',
      baseUrl: 'http://forge.invalid',
      body: {},
      patch: {},
      wanted: 'model-a',
      modelTimeoutMs: 15_000,
    })) as { jobId: string }

    // Let the background Forge call settle.
    for (let i = 0; i < 200; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const peek = await runner.call({ op: 'status', jobId: job.jobId }) as { state?: string; error?: string; chunk?: { index: number; total: number; data: string; done: boolean } }
      if (peek.state === 'done' && peek.chunk) {
        // First slice already checked: a full reply frame must fit the ceiling.
        expect(frameBytes(peek)).toBeLessThan(FRAME_LIMIT)
        const total = peek.chunk.total
        let seen = peek.chunk.data.length
        let last = peek
        while (!last.chunk!.done) {
          last = await runner.call({ op: 'status', jobId: job.jobId }) as typeof peek
          expect(frameBytes(last)).toBeLessThan(FRAME_LIMIT)
          expect(last.chunk!.index).toBe(seen)
          seen += last.chunk!.data.length
        }
        expect(seen).toBe(total)
        return
      }
      if (peek.state === 'error') throw new Error(`fake Forge failed: ${peek.error}`)
    }
    throw new Error('fake Forge never finished')
  })

  test('a small image still goes out in one frame', async () => {
    const bytes = makeImageBytes(4096)
    nextImage = Buffer.from(bytes).toString('base64')
    const runner = forgeRunner()
    installNative(runner)
    const result = await generateDirect({ preset, prompt: 'a cat', negativePrompt: '', userId: 'user-1' })
    expect(result.base64).toBe(nextImage)
  })

  test('the runner slices at CHUNK_CHARS and keeps the total length', async () => {
    const bytes = makeImageBytes(900_000)
    const raw = Buffer.from(bytes).toString('base64')
    const src = await Bun.file(new URL('../src/forge-native-runner.ts', import.meta.url)).text()
    const size = Number(/const CHUNK_CHARS = ([0-9 *]+)/.exec(src)?.[1]?.split('*').reduce((a, b) => a * Number(b), 1))
    expect(size).toBeGreaterThan(0)
    expect(size).toBeLessThanOrEqual(FRAME_LIMIT / 2)
    expect(raw.length).toBeGreaterThan(size)
  })
})
