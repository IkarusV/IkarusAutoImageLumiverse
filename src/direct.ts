/**
 * Direct image generation, bypassing Lumiverse's pipeline.
 *
 * ## Why this exists
 *
 * The host's `imageGen.generate()` puts `model` in the request body, but
 * A1111/Forge Neo **ignores that field**. The checkpoint is read from the
 * server's global options at generation time, so every request produced an
 * image from whatever was last loaded in the web UI. That is the "it only uses
 * the last model used" bug: not a missing parameter, an API that cannot honour
 * the parameter it advertises.
 *
 * The only reliable way to switch model is to `POST /sdapi/v1/options` before
 * generating. That is what this module does, with a mutex so two generations
 * cannot race on the server's global state.
 *
 * ## The catch
 *
 * Changing global options is not request-scoped: the user's Forge UI flips too.
 * So a preset snapshots the options it is about to touch and restores them
 * afterwards, and every write is serialised. If the restore fails the error is
 * surfaced rather than swallowed, because a silently wrong checkpoint is worse
 * than a loud failure.
 *
 * ## Transport
 *
 * Backend modules may NOT call `fetch` — the install scanner rejects the whole
 * extension with "uses blocked backend capabilities: direct fetch API usage".
 * Every request goes through `spindle.cors` (permission: `cors_proxy`), which
 * is the only sanctioned way out of the sandbox.
 */

import type { DirectPreset } from './settings'
import { comfyValues, generateComfy, randomSeed } from './comfy'

declare const spindle: import('lumiverse-spindle-types').SpindleAPI

export interface DirectGenerateInput {
  preset: DirectPreset
  prompt: string
  negativePrompt: string
  /** Appended to the preset's own negative. */
  extraNegative?: string
  /**
   * Size chosen outside the preset, so one resolution applies to every preset.
   * 0/undefined falls back to the preset's own width and height.
   */
  width?: number
  height?: number
  /** Lumiverse account owner for operator-scoped native runner sessions. */
  userId: string
  /** Text-to-image rotation; 0 = upright. */
  rotation?: number
}

export interface DirectGenerateResult {
  /** base64 JPEG/PNG without the data-URL prefix. */
  base64: string
  mimeType: string
  /** The options actually applied, for the log. */
  applied: Record<string, unknown>
}

/** Options that describe which model is loaded. Restored after a run. */
const MODEL_KEYS = ['sd_model_checkpoint', 'sd_vae', 'forge_additional_modules', 'forge_preset'] as const

/** Per-URL serialisation. Two jobs on one backend would fight over globals. */
const locks = new Map<string, Promise<unknown>>()

/**
 * Run `task` exclusively for this backend URL, then let the next waiter in.
 * Rejections must not poison the queue, so the chain swallows them.
 */
export function withBackendLock<T>(url: string, task: () => Promise<T>): Promise<T> {
  const key = String(url || '').replace(/\/+$/, '').toLowerCase()
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  locks.set(key, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (locks.get(key) === next) locks.delete(key)
    })
  return next
}

function baseUrl(preset: DirectPreset): string {
  const url = String(preset.apiUrl ?? '').trim()
  if (!url) throw new Error('Direct preset has no backend URL')
  return url.replace(/\/+$/, '')
}


/** `/sdapi/v1/...`, tolerating a URL that already ends in `/sdapi`. */
export function apiPath(preset: DirectPreset, path: string): string {
  const base = baseUrl(preset)
  const root = base.endsWith('/sdapi/v1') ? base : `${base}/sdapi/v1`
  return `${root}${path}`
}

/**
 * One request through the CORS proxy.
 *
 * `spindle.cors` does NOT return the body: it resolves to
 * `{ status, statusText, headers, body }` and never throws on 4xx/5xx (failures
 * come back as a rejected promise only for transport problems). Reading
 * `result.images` off that envelope is why the first version reported
 * "0 checkpoints" against a perfectly healthy backend — the shape has to be
 * unwrapped and the status checked by hand.
 */
interface CorsEnvelope {
  status?: number
  statusText?: string
  headers?: Record<string, string>
  body?: string
  encoding?: string
}

async function request<T>(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
  what = 'Request',
): Promise<T> {
  const raw = (await spindle.cors(url, init as never)) as CorsEnvelope | T

  // Older hosts / the test shim may hand back the parsed body directly.
  const looksLikeEnvelope =
    raw && typeof raw === 'object' && 'status' in (raw as Record<string, unknown>) && 'body' in (raw as Record<string, unknown>)
  if (!looksLikeEnvelope) return raw as T

  const envelope = raw as CorsEnvelope
  const status = Number(envelope.status ?? 0)
  const body = typeof envelope.body === 'string' ? envelope.body : ''
  if (status && (status < 200 || status >= 300)) {
    throw new Error(`${what} failed (${status}): ${body.slice(0, 300)}`)
  }
  if (!body.trim()) return null as T
  try {
    return JSON.parse(body) as T
  } catch {
    return body as unknown as T
  }
}

async function postOptions(preset: DirectPreset, patch: Record<string, unknown>): Promise<void> {
  if (Object.keys(patch).length === 0) return
  // A1111 answers 200 with `null`; the proxy may surface that as null/''.
  await request(apiPath(preset, '/options'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

async function readJson<T>(
  url: string,
  what: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<T> {
  try {
    const value = await request<T>(url, init, what)
    if (value === null || value === undefined) {
      throw new Error(`${what} returned an empty body`)
    }
    return value
  } catch (err) {
    const message = String((err as Error)?.message ?? err)
    throw new Error(`${what} failed: ${message.slice(0, 300)}`)
  }
}

/**
 * Build the options patch for a preset.
 *
 * Only keys the preset actually specifies are sent. An empty string means
 * "leave the server's value alone", which matters for `sd_vae`: Forge's
 * "Automatic" is a legitimate setting and overwriting it with "" breaks models
 * that rely on their baked VAE.
 */
export function optionsPatch(preset: DirectPreset): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (preset.model.trim()) patch.sd_model_checkpoint = preset.model.trim()
  if (preset.forgePreset.trim()) patch.forge_preset = preset.forgePreset.trim()
  if (preset.vae.trim()) patch.sd_vae = preset.vae.trim()
  if (Array.isArray(preset.modules) && preset.modules.length) {
    patch.forge_additional_modules = preset.modules.filter((m) => String(m ?? '').trim())
  }
  for (const [key, value] of Object.entries(preset.options ?? {})) {
    if (value === undefined || value === null) continue
    patch[key] = value
  }
  return patch
}

/** Read the server's current model options so they can be restored. */
export async function snapshotOptions(preset: DirectPreset): Promise<Record<string, unknown>> {
  const options = await readJson<Record<string, unknown>>(apiPath(preset, '/options'), 'Reading options')
  const snapshot: Record<string, unknown> = {}
  for (const key of MODEL_KEYS) {
    if (key in options) snapshot[key] = options[key]
  }
  return snapshot
}

async function generateForgeNative(
  preset: DirectPreset,
  body: Record<string, unknown>,
  patch: Record<string, unknown>,
  inputUserId: string,
): Promise<{ base64: string; mimeType: string; applied: Record<string, unknown> }> {
  const native = (spindle as import('lumiverse-spindle-types').SpindleAPI & {
    nativeRunners?: {
      start(options: { runnerId: string; userId: string }): Promise<{
        call(payload: unknown): Promise<unknown>
        stop(): Promise<void>
      }>
    }
  }).nativeRunners
  if (!native || typeof native.start !== 'function') {
    throw new Error('Forge Native transport is unavailable on this Lumiverse host')
  }

  let runner: Awaited<ReturnType<typeof native.start>> | undefined
  try {
    runner = await native.start({ runnerId: 'forge', userId: inputUserId })
    const started = await runner.call({
      op: 'start',
      baseUrl: baseUrl(preset),
      body,
      patch,
      wanted: preset.model.trim(),
      modelTimeoutMs: 180_000,
    } as never) as { jobId?: string }
    if (!started?.jobId) throw new Error('Forge Native transport did not return a job id')

    const deadline = Date.now() + 300_000
    let lastState = 'running'
    // The runner hands the image over in CHUNK_CHARS slices so no single
    // native-runner frame (capped at 1 MiB by the host) ever carries more than
    // it can. Concatenating the slices in order reconstructs the exact base64
    // Forge produced: nothing is resized, recompressed or re-encoded.
    const parts: string[] = []
    let received = 0
    let total = -1
    let applied: Record<string, unknown> = {}
    let complete = false
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const status = await runner.call({ op: 'status', jobId: started.jobId } as never) as {
        state?: string
        done?: boolean
        error?: string
        chunk?: { index: number; total: number; data: string; done: boolean }
        result?: { base64?: string; applied?: Record<string, unknown> }
        applied?: Record<string, unknown>
      }
      lastState = String(status?.state ?? 'running')
      if (lastState === 'error') throw new Error(status.error ?? 'Forge generation failed')

      if (status?.applied && typeof status.applied === 'object') {
        applied = { ...(status.applied as Record<string, unknown>) }
      }

      const chunk = status?.chunk
      if (chunk && typeof chunk.data === 'string') {
        if (chunk.index !== received) {
          throw new Error(`Forge Native transport chunk order mismatch (expected ${received}, got ${chunk.index})`)
        }
        if (total < 0) total = chunk.total
        else if (total !== chunk.total) {
          throw new Error('Forge Native transport changed the image length mid-transfer')
        }
        parts.push(chunk.data)
        received += chunk.data.length
        if (chunk.done) {
          complete = true
          break
        }
        continue
      }

      // Older runner builds answered `status` with the whole image at once.
      if (lastState === 'done') {
        const whole = status.result?.base64
        if (whole) {
          parts.push(whole)
          received += whole.length
        }
        applied = { ...(status.result?.applied ?? {}) }
        complete = true
        break
      }
    }
    if (!complete) throw new Error(`Forge generation timed out after 300s (last state: ${lastState})`)
    const base64 = parts.join('')
    if (!base64) throw new Error('Forge Native transport returned no image')
    if (total >= 0 && base64.length !== total) {
      throw new Error(`Forge Native transport image was truncated (${base64.length} of ${total} characters)`)
    }
    return {
      base64,
      mimeType: mimeFromBase64(base64),
      applied: { ...patch, ...applied },
    }
  } finally {
    await runner?.stop().catch(() => undefined)
  }
}


/**
 * Wait until the checkpoint the server reports matches the one we asked for.
 *
 * `POST /options` returns before the model is on the GPU — Forge answers
 * immediately and loads in the background. Generating during that window yields
 * an image from the previous checkpoint, which is the exact bug this module
 * exists to fix, so the wait is not optional.
 */
async function waitForModel(preset: DirectPreset, wanted: string, timeoutMs = 180_000): Promise<void> {
  if (!wanted.trim()) return
  const started = Date.now()
  let last = ''
  while (Date.now() - started < timeoutMs) {
    const options = await readJson<Record<string, unknown>>(apiPath(preset, '/options'), 'Reading options')
    last = String(options.sd_model_checkpoint ?? '')
    if (last === wanted) return
    // The server may normalise the path (prefix folders, add .safetensors), so a
    // containment check avoids waiting out the whole timeout on a cosmetic diff.
    if (last && (last.includes(wanted) || wanted.includes(last))) return
    await new Promise((resolve) => setTimeout(resolve, 750))
  }
  throw new Error(
    `Model did not load within ${Math.round(timeoutMs / 1000)}s: asked for "${wanted}", server reports "${last}". ` +
      'Open the Forge UI and check the model name matches exactly.',
  )
}

function mimeFromBase64(base64: string): string {
  // A1111 returns PNG for most models but JPEG when the format setting says so.
  if (base64.startsWith('/9j/')) return 'image/jpeg'
  if (base64.startsWith('UklGR')) return 'image/webp'
  return 'image/png'
}

/**
 * Generate one image on the backend directly.
 *
 * Everything after the model switch is parameters of the request body, which
 * A1111 does honour — width, height, steps, cfg, sampler, scheduler, clip skip
 * and seed are per-request already. Only the model is global.
 */
export async function generateDirect(input: DirectGenerateInput): Promise<DirectGenerateResult> {
  const { preset } = input
  const negative = [input.negativePrompt, preset.negative, input.extraNegative]
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
    .join(', ')

  /**
   * ComfyUI: the preset carries an API-format workflow of the user's own making.
   * The fields of the preset are only offered to it as %token%s – the workflow
   * decides which ones it uses, so a graph can ignore size/steps/cfg entirely
   * and just take %prompt% (and optionally %negative%). Nothing on the ComfyUI
   * server is switched or restored; each job runs independently.
   */
  if (preset.kind === 'comfy') {
    const width = Math.max(64, Number(input.width) || Number(preset.width) || 1024)
    const height = Math.max(64, Number(input.height) || Number(preset.height) || 1024)
    const values = comfyValues({
      preset,
      prompt: input.prompt,
      negative,
      width,
      height,
      rotation: Number(input.rotation) || 0,
      seed: randomSeed(),
    })
    return withBackendLock(preset.apiUrl, () => generateComfy({ preset, values }))
  }

  return withBackendLock(preset.apiUrl, async () => {
    const width = Math.max(64, Number(input.width) || Number(preset.width) || 1024)
    const height = Math.max(64, Number(input.height) || Number(preset.height) || 1024)
    const body: Record<string, unknown> = {
      prompt: input.prompt,
      negative_prompt: negative,
      width,
      height,
      steps: Math.max(1, Number(preset.steps) || 24),
      cfg_scale: Number(preset.cfg) || 4.5,
      sampler_name: preset.sampler.trim() || undefined,
      scheduler: preset.scheduler.trim() || undefined,
      seed: -1,
      batch_size: 1,
      n_iter: 1,
      send_images: true,
      save_images: false,
    }
    const rotation = Number(input.rotation) || 0
    if (rotation) body.master_rotation = rotation
    if (preset.dcfg > 0) body.dcfg = Number(preset.dcfg)
    if (preset.clipSkip > 1) body.clip_skip = Number(preset.clipSkip)

    /**
     * FakeForgNeo (middleman / ComfyUI-cloud proxy).
     *
     * The proxy is stateless per request: no global options to switch, no
     * `forge_preset`/`forge_additional_modules`, no model to "restore". The
     * checkpoint goes in `override_settings.sd_model_checkpoint` (what the proxy's
     * own verify script sends), and a cloud job can take minutes, so the host's
     * 30 s CORS-proxy ceiling does not apply here: the proxy answers with one
     * JSON body (base64 image) on the same route as A1111, we just wait longer
     * and give a useful error if the wait is cut short.
     */
    if (preset.kind === 'fakeforgeneo') {
      if (preset.model.trim()) {
        body.override_settings = { sd_model_checkpoint: preset.model.trim() }
        body.model = preset.model.trim()
      }
      /**
       * Two-step submit. A cloud job can run longer than the host's 30 s
       * CORS-proxy ceiling, so the middleman is asked to answer at once with a
       * job id (`async: true`) and the result is polled from `/sdapi/v1/job/:id`.
       * A middleman that does not know the flag simply returns images inline and
       * the poll loop is skipped.
       */
      body.async = true
      const submit = await readJson<{ images?: string[]; job_id?: string; status?: string; error?: string; detail?: unknown }>(
        apiPath(preset, '/txt2img'),
        'Generation',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      let base64 = Array.isArray(submit?.images) ? submit.images[0] : undefined
      if (!base64 && submit?.job_id) {
        const deadline = Date.now() + 300_000
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          const job = await readJson<{ status?: string; images?: string[]; error?: string }>(
            apiPath(preset, `/job/${encodeURIComponent(String(submit.job_id))}`),
            'Generation status',
          )
          if (job?.status === 'error') throw new Error(`FakeForgNeo job failed: ${job.error ?? 'unknown error'}`)
          if (job?.status === 'done') {
            base64 = Array.isArray(job.images) ? job.images[0] : undefined
            break
          }
        }
      }
      if (!base64 || typeof base64 !== 'string') {
        throw new Error(`FakeForgNeo backend returned no image: ${JSON.stringify(submit).slice(0, 240)}`)
      }
      return {
        base64,
        mimeType: mimeFromBase64(base64),
        applied: { sd_model_checkpoint: preset.model.trim(), width: body.width, height: body.height, steps: body.steps, cfg: body.cfg_scale },
      }
    }

    const patch = optionsPatch(preset)
    // Forge Neo is entirely owned by the native runner. This keeps the options
    // switch, model-load wait, generation, and restoration out of spindle.cors().
    const result = await generateForgeNative(preset, body, patch, input.userId)
    return {
      ...result,
      applied: { ...result.applied, width: body.width, height: body.height, steps: body.steps, cfg: body.cfg_scale },
    }
  })
}

// ---------------------------------------------------------------- browsing ---

export interface BackendModel {
  /** What to send to `sd_model_checkpoint` — the title without the hash suffix. */
  value: string
  /** `model_name` — stable id, useful for matching. */
  name: string
  title: string
  hash: string
}

export interface BackendCatalog {
  models: BackendModel[]
  vaes: string[]
  samplers: string[]
  schedulers: string[]
  presets: string[]
  textEncoders: string[]
  currentModel: string
  error?: string
}

/**
 * Convert a `/sd-models` `title` into the value `sd_model_checkpoint` wants.
 *
 * Titles look like `sd\NovaAnimalAMV20.safetensors [e31be4f376]`; the server
 * expects `sd\NovaAnimalAMV20.safetensors`. Sending `model_name`
 * (`sd_NovaAnimalAMV20`) fails silently by leaving the old checkpoint loaded,
 * which is indistinguishable from the bug this module fixes.
 */
export function checkpointValue(title: string): string {
  return String(title ?? '')
    .replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, '')
    .trim()
}

/** Model files under Forge's `text_encoder` or `VAE` folders, from options. */
function modulesFromOptions(options: Record<string, unknown>): { vaes: string[]; textEncoders: string[] } {
  const seen = new Set<string>()
  const vaes: string[] = []
  const textEncoders: string[] = []
  for (const [key, value] of Object.entries(options)) {
    if (!Array.isArray(value)) continue
    if (!/forge_additional_modules/i.test(key)) continue
    for (const entry of value) {
      const path = String(entry ?? '')
      if (!path || seen.has(path)) continue
      seen.add(path)
      if (/text_encoder/i.test(path)) textEncoders.push(path)
      else if (/vae/i.test(path)) vaes.push(path)
    }
  }
  return { vaes, textEncoders }
}

/**
 * Enumerate what a backend can generate with.
 *
 * Everything is best-effort: Forge Neo exposes no preset endpoint, so presets
 * are derived from the per-preset checkpoint/module options it *does* expose.
 * A failure on one list must not hide the others.
 */
export async function readCatalog(apiUrl: string): Promise<BackendCatalog> {
  const preset: DirectPreset = {
    id: 'catalog',
    name: 'catalog',
    apiUrl,
    kind: 'sdapi',
    model: '',
    forgePreset: '',
    vae: '',
    modules: [],
    width: 0,
    height: 0,
    steps: 0,
    cfg: 0,
    dcfg: 0,
    sampler: '',
    scheduler: '',
    clipSkip: 0,
    positiveHead: '',
    negativeHead: '',
    negative: '',
    options: {},
  }

  const out: BackendCatalog = {
    models: [],
    vaes: [],
    samplers: [],
    schedulers: [],
    presets: [],
    textEncoders: [],
    currentModel: '',
  }

  try {
    const options = await readJson<Record<string, unknown>>(apiPath(preset, '/options'), 'Reading options')
    out.currentModel = String(options.sd_model_checkpoint ?? '')
    // Forge stores one checkpoint per architecture preset.
    out.presets = Object.keys(options)
      .filter((key) => /^forge_checkpoint_/.test(key))
      .map((key) => key.replace(/^forge_checkpoint_/, ''))
      .filter((name) => String(options[`forge_checkpoint_${name}`] ?? '').trim())
      .sort()
    const modules = modulesFromOptions(options)
    out.vaes = modules.vaes
    out.textEncoders = modules.textEncoders
  } catch (err) {
    out.error = `Options: ${(err as Error)?.message ?? err}`
  }

  const lists: Array<[keyof Pick<BackendCatalog, 'samplers' | 'schedulers'>, string, string]> = [
    ['samplers', '/samplers', 'name'],
    ['schedulers', '/schedulers', 'name'],
  ]
  for (const [field, path, key] of lists) {
    try {
      const rows = await readJson<Array<Record<string, unknown>>>(apiPath(preset, path), path)
      out[field] = (Array.isArray(rows) ? rows : [])
        .map((row) => String(row?.[key] ?? '').trim())
        .filter(Boolean)
    } catch (err) {
      out.error = out.error ? `${out.error}; ${path}: ${(err as Error)?.message ?? err}` : `${path}: ${(err as Error)?.message ?? err}`
    }
  }

  // Checkpoints need care: `/sd-models` reports `model_name` as a flattened key
  // (`sd_NovaAnimalAMV20`) but `sd_model_checkpoint` only accepts the title form
  // (`sd\NovaAnimalAMV20.safetensors`). Sending the wrong one leaves the old
  // model loaded and looks exactly like the bug we are fixing.
  try {
    const rows = await readJson<Array<Record<string, unknown>>>(apiPath(preset, '/sd-models'), '/sd-models')
    out.models = (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const title = String(row?.title ?? '').trim()
        return {
          value: checkpointValue(title),
          name: String(row?.model_name ?? row?.filename ?? title).trim(),
          title,
          hash: String(row?.hash ?? '').trim(),
        }
      })
      .filter((model) => Boolean(model.value))
  } catch (err) {
    out.error = out.error ? `${out.error}; /sd-models: ${(err as Error)?.message ?? err}` : `/sd-models: ${(err as Error)?.message ?? err}`
  }

  return out
}
