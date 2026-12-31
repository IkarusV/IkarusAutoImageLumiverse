/**
 * Lumiverse-managed Forge transport for Ikarus Auto Image.
 *
 * This runs outside spindle.cors(). Calls are deliberately split into start/status
 * messages because the native-runner RPC itself has a shorter timeout than a
 * slow Forge generation. The runner owns the complete options -> txt2img ->
 * restore sequence so another request cannot observe a half-restored backend.
 */

type JsonRecord = Record<string, unknown>

/**
 * Base64 characters downloaded per `status` reply. The host's native-runner
 * protocol caps one JSON frame at 1 MiB; pulling the image in slices of
 * CHUNK_CHARS characters (plus a small envelope) keeps every frame far below
 * that ceiling while the bytes stay exactly as Forge produced them — no
 * resizing, no recompression, no re-encoding.
 */
const CHUNK_CHARS = 512 * 1024

type ForgeJob = {
  state: 'running' | 'done' | 'error'
  result?: JsonRecord
  error?: string
  startedAt: number
  /** Original base64, handed out through `status` in CHUNK_CHARS slices. */
  image?: string
  offset?: number
  applied?: JsonRecord
}

const jobs = new Map<string, ForgeJob>()
let nextJob = 0

const MODEL_KEYS = ['sd_model_checkpoint', 'sd_vae', 'forge_additional_modules', 'forge_preset']

function baseUrl(value: unknown): string {
  const url = String(value ?? '').trim().replace(/\/+$/, '')
  if (!url) throw new Error('Forge preset has no backend URL')
  return url
}

function apiUrl(base: string, path: string): string {
  const root = base.endsWith('/sdapi/v1') ? base : `${base}/sdapi/v1`
  return `${root}${path}`
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()
  if (!response.ok) throw new Error(`Forge request failed (${response.status}): ${text.slice(0, 400)}`)
  if (!text.trim()) return null as T
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

async function runForge(payload: JsonRecord): Promise<JsonRecord> {
  const base = baseUrl(payload.baseUrl)
  const body = payload.body as JsonRecord
  const patch = (payload.patch && typeof payload.patch === 'object' ? payload.patch : {}) as JsonRecord
  const wanted = String(payload.wanted ?? '').trim()
  const modelTimeoutMs = Math.max(15_000, Number(payload.modelTimeoutMs) || 180_000)
  const snapshotOptions = await jsonRequest<JsonRecord>(apiUrl(base, '/options'))
  const snapshot: JsonRecord = {}
  for (const key of MODEL_KEYS) if (key in snapshotOptions) snapshot[key] = snapshotOptions[key]

  const postOptions = async (value: JsonRecord) => {
    if (!Object.keys(value).length) return
    await jsonRequest(apiUrl(base, '/options'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
    })
  }

  try {
    if (Object.keys(patch).length) {
      const changingModel = Boolean(wanted) && String(snapshot.sd_model_checkpoint ?? '') !== wanted
      const needs =
        changingModel ||
        (patch.sd_vae !== undefined && patch.sd_vae !== snapshot.sd_vae) ||
        (patch.forge_preset !== undefined && patch.forge_preset !== snapshot.forge_preset) ||
        (patch.forge_additional_modules !== undefined && JSON.stringify(patch.forge_additional_modules) !== JSON.stringify(snapshot.forge_additional_modules))
      if (needs) await postOptions(patch)
    }

    if (wanted) {
      const started = Date.now()
      let last = ''
      while (Date.now() - started < modelTimeoutMs) {
        const options = await jsonRequest<JsonRecord>(apiUrl(base, '/options'))
        last = String(options.sd_model_checkpoint ?? '')
        if (last === wanted || (last && (last.includes(wanted) || wanted.includes(last)))) break
        await new Promise(resolve => setTimeout(resolve, 750))
      }
      if (Date.now() - started >= modelTimeoutMs) {
        throw new Error(`Model did not load within ${Math.round(modelTimeoutMs / 1000)}s: asked for "${wanted}", server reports "${last}"`)
      }
    }

    const response = await jsonRequest<JsonRecord>(apiUrl(base, '/txt2img'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const image = Array.isArray(response?.images) ? response.images[0] : undefined
    if (typeof image !== 'string' || !image) {
      throw new Error(`Forge returned no image: ${JSON.stringify(response).slice(0, 300)}`)
    }
    return { base64: image, applied: patch }
  } finally {
    if (wanted && Object.keys(snapshot).length) await postOptions(snapshot)
  }
}

function newJobId(): string {
  nextJob = (nextJob + 1) % 1_000_000
  return `ikarus-forge-${Date.now().toString(36)}-${nextJob.toString(36)}`
}

export default function start() {
  return {
    async call(payload: unknown) {
      const message = (payload && typeof payload === 'object' ? payload : {}) as JsonRecord
      if (message.op === 'start') {
        const id = newJobId()
        const job: ForgeJob = { state: 'running', startedAt: Date.now() }
        jobs.set(id, job)
        void runForge(message)
          .then(result => {
            const image = typeof result.base64 === 'string' ? result.base64 : ''
            const applied = (result.applied && typeof result.applied === 'object' ? result.applied : {}) as JsonRecord
            job.image = image
            job.applied = applied
            job.offset = 0
            job.state = 'done'
          })
          .catch(error => { job.state = 'error'; job.error = String(error?.message ?? error) })
        return { jobId: id }
      }
      if (message.op === 'status') {
        const id = String(message.jobId ?? '')
        const job = jobs.get(id)
        if (!job) return { state: 'error', error: 'Forge job not found' }
        if (job.state === 'error') {
          jobs.delete(id)
          return { state: 'error', error: job.error ?? 'Forge generation failed' }
        }
        if (job.state === 'done') {
          const image = job.image ?? ''
          const offset = job.offset ?? 0
          const end = Math.min(image.length, offset + CHUNK_CHARS)
          const after = image.slice(offset, end)
          job.offset = end
          const chunk = { index: offset, total: image.length, data: after, done: end >= image.length }
          // `done` marks the last slice; `applied` rides along with it. The
          // image itself only ever travels inside `chunk`, so no frame carries
          // it twice and every reply stays well under the 1 MiB host ceiling.
          if (chunk.done) jobs.delete(id)
          return { state: 'done', done: true, chunk, applied: job.applied ?? {} }
        }
        return { state: 'running' }
      }
      if (message.op === 'cancel') {
        jobs.delete(String(message.jobId ?? ''))
        return { state: 'cancelled' }
      }
      throw new Error('Unknown Forge runner operation')
    },
    stop() {
      jobs.clear()
    },
  }
}
