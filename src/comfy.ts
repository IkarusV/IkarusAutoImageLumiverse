/**
 * ComfyUI provider for direct presets.
 *
 * ComfyUI does not speak the A1111 `/sdapi` routes; it runs a graph: the client
 * POSTs an API-format workflow (`{ "3": { class_type, inputs } }` — the file
 * ComfyUI's "Save (API format)" writes) to `/prompt`, then polls `/history/{id}`
 * and downloads the produced image from `/view`.
 *
 * A preset therefore carries a workflow of the user's own making. The graph is
 * a black box to us: every field of the preset is offered to it as a `%token%`
 * and the workflow decides which ones it wants. A graph that just has a
 * `Positive` text widget and nothing else can hard-code its model, its LoRAs and
 * its sampler and only accept `%prompt%`; another can wire the size, steps and
 * cfg into the nodes that need them. Fields the workflow never mentions are
 * simply ignored.
 *
 * Everything here is pure (no `spindle`, no timers) except the thin transport
 * helpers at the bottom, so the placeholder rules can be pinned in `verify.ts`.
 */

import type { DirectPreset } from './settings'

declare const spindle: import('lumiverse-spindle-types').SpindleAPI

/** What the preset fields + the generation input become for the workflow. */
export interface ComfyValues {
  prompt: string
  negative: string
  width: number
  height: number
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  rotation: number
  model: string
  vae: string
  /** Custom %token% values (preset.vars). Numbers stay numbers. */
  custom: Record<string, string | number>
  seed: number
}

const uid = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

/** A fresh random seed. ComfyUI accepts 0..2^64-1; stay well inside it. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000_000_000)
}

/**
 * Token -> value for one generation.
 *
 * `%seed%` is drawn once here so every sampler/upscaler node in the same
 * workflow gets the same seed (two KSampler nodes with different seeds give a
 * pair of images that do not belong together).
 */
/** "42" / "3.5" -> number, anything else stays a string. */
export function typedValue(value: string): string | number {
  const text = String(value ?? '').trim()
  if (/^-?\d+(\.\d+)?$/.test(text) && text.length <= 15) return Number(text)
  return String(value ?? '')
}

/** Only the preset's custom vars that look like a token name. */
export function customVars(preset: DirectPreset): Record<string, string | number> {
  const out: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(preset.vars ?? {})) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) continue
    out[name] = typedValue(String(value ?? ''))
  }
  return out
}

export function comfyValues(input: {
  preset: DirectPreset
  prompt: string
  negative: string
  width: number
  height: number
  rotation?: number
  seed?: number
}): ComfyValues {
  const { preset } = input
  const rotation = Number(input.rotation) || 0
  return {
    prompt: String(input.prompt ?? ''),
    negative: String(input.negative ?? ''),
    width: Math.max(64, Number(input.width) || Number(preset.width) || 1024),
    height: Math.max(64, Number(input.height) || Number(preset.height) || 1024),
    steps: Math.max(1, Number(preset.steps) || 24),
    cfg: Number(preset.cfg) || 4.5,
    sampler: String(preset.sampler ?? '').trim(),
    scheduler: String(preset.scheduler ?? '').trim(),
    rotation,
    model: String(preset.model ?? '').trim(),
    vae: String(preset.vae ?? '').trim(),
    custom: customVars(preset),
    seed: typeof input.seed === 'number' ? input.seed : randomSeed(),
  }
}

/**
 * The token table. Keys are written in the workflow WITHOUT the % signs.
 *
 * Only things the preset really has are built in: the prompts, the size and
 * rotation controls, steps/cfg, sampler/scheduler, model/vae, and a fresh seed.
 * Everything else (`%clip%`, `%lora%`, `%clipSkip%`…) is a custom token: the
 * user clicks it in the panel and gives it a value, stored per preset in `vars`.
 */
export function placeholderTable(values: ComfyValues): Record<string, string | number> {
  return {
    // Custom values first: a var can never shadow a built-in token.
    ...(values.custom ?? {}),
    prompt: values.prompt,
    positive: values.prompt,
    negative: values.negative,
    negative_prompt: values.negative,
    width: values.width,
    height: values.height,
    steps: values.steps,
    cfg: values.cfg,
    scale: values.cfg,
    sampler: values.sampler,
    scheduler: values.scheduler,
    rotation: values.rotation,
    model: values.model,
    vae: values.vae,
    seed: values.seed,
  }
}

/** Tokens the panel inserts with one click (names without the % signs). */
export const BUILTIN_TOKENS = [
  'prompt', 'negative', 'width', 'height', 'rotation', 'steps', 'cfg',
  'sampler', 'scheduler', 'model', 'vae', 'seed',
] as const

const TOKEN_RE = /%([a-zA-Z_][a-zA-Z0-9_]*)%/g

/** Tokens a workflow mentions, normalised to the table's spelling. */
export function pendingTokens(workflowJson: string): string[] {
  const found = new Set<string>()
  for (const match of String(workflowJson ?? '').matchAll(TOKEN_RE)) found.add(match[1])
  return [...found]
}

/**
 * Replace `%token%` inside a JSON *document* (the workflow text).
 *
 * A small scanner walks the text and knows whether it is inside a string, so a
 * token can be typed by the context it is written in:
 *  - a WHOLE string value (`"steps": "%steps%"`) -> the JSON literal of the
 *    value: a number stays a number, a prompt is escaped exactly;
 *  - part of a string (`"foo %sampler% bar"`) -> the text form, escaped;
 *  - a bare token outside strings (`"cfg": %cfg%`) -> the JSON literal.
 *
 * Unknown tokens (`%foo%`) are left alone: a workflow may legitimately contain
 * other `%word%` text, and leaving it is easier to spot in the log than blanking it.
 */
export function fillWorkflowJson(workflowJson: string, table: Record<string, string | number>): string {
  const text = String(workflowJson ?? '')
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      // Find the closing quote of this JSON string, respecting backslash escapes.
      let j = i + 1
      let raw = ''
      while (j < text.length) {
        const c = text[j]
        if (c === '\\') {
          raw += c + (text[j + 1] ?? '')
          j += 2
          continue
        }
        if (c === '"') break
        raw += c
        j += 1
      }
      const whole = /^%([A-Za-z_][A-Za-z0-9_]*)%$/.exec(raw)
      if (whole && table[whole[1]] !== undefined) {
        out += JSON.stringify(table[whole[1]])
      } else if (raw.includes('%')) {
        const replaced = raw.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (token, name: string) => {
          const value = table[name]
          if (value === undefined) return token
          return JSON.stringify(String(value)).slice(1, -1)
        })
        out += `"${replaced}"`
      } else {
        out += `"${raw}"`
      }
      i = j + 1
      continue
    }
    if (ch === '%') {
      const match = /^%([A-Za-z_][A-Za-z0-9_]*)%/.exec(text.slice(i))
      if (match && table[match[1]] !== undefined) {
        out += JSON.stringify(table[match[1]])
        i += match[0].length
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * Walk a parsed workflow and fill `%token%` in its node inputs.
 *
 * This is the path used at generation time. It works on real values, so a
 * prompt containing quotes, backslashes or newlines never has to survive a
 * string round trip. If `workflowJson` was valid JSON the parse succeeds; when
 * the JSON has a bare `%token%` where a number is expected (`"cfg": %cfg%` it
 * is not valid JSON) the caller falls back to `fillWorkflowJson` + parse.
 */
export function fillWorkflowObject(workflow: unknown, table: Record<string, string | number>): unknown {
  if (typeof workflow === 'string') {
    if (workflow.length > 2 && workflow.startsWith('%') && workflow.endsWith('%')) {
      const name = workflow.slice(1, -1)
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) && table[name] !== undefined) return table[name]
    }
    if (!workflow.includes('%')) return workflow
    return workflow.replace(TOKEN_RE, (whole, name: string) => {
      const value = table[name]
      return value === undefined ? whole : String(value)
    })
  }
  if (Array.isArray(workflow)) return workflow.map((entry) => fillWorkflowObject(entry, table))
  if (workflow && typeof workflow === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(workflow as Record<string, unknown>)) {
      out[key] = fillWorkflowObject(value, table)
    }
    return out
  }
  return workflow
}

/** Look up a node by id and set `inputs.<path>` to `value`. */
export function setNodeInput(workflow: Record<string, unknown>, ref: string, value: unknown): string | null {
  const trimmed = String(ref ?? '').trim()
  const match = /^([^:]+):(.+)$/.exec(trimmed)
  if (!match) return null
  const node = workflow[match[1]]
  if (!node || typeof node !== 'object') return null
  const nodeRecord = node as Record<string, unknown>
  const inputs = (nodeRecord.inputs ?? {}) as Record<string, unknown>
  const path = match[2].split('.').filter(Boolean)
  if (!path.length) return null
  let cursor: Record<string, unknown> = inputs
  for (let at = 0; at < path.length - 1; at += 1) {
    const next = cursor[path[at]]
    if (!next || typeof next !== 'object') cursor[path[at]] = {}
    cursor = cursor[path[at]] as Record<string, unknown>
  }
  cursor[path[path.length - 1]] = value
  nodeRecord.inputs = inputs
  workflow[match[1]] = nodeRecord
  return trimmed
}

export interface PreparedWorkflow {
  /** The workflow with every placeholder filled. */
  workflow: Record<string, unknown> | null
  /** Error text when the workflow could not be used. */
  error?: string
  /** Tokens the workflow mentioned that were not known to us. */
  unknownTokens: string[]
  /** Placeholders that were filled (names, no % signs). */
  filled: string[]
}

/**
 * Turn a preset's `workflow` text + the generation values into the workflow
 * object that goes to `POST /prompt`.
 *
 * Accepts
 *  - API format (`{ "3": { ... } }`) — what we need;
 *  - a workflow pasted from ComfyUI's editor (`{ "nodes": [...], "links": [...] }`)
 *    is rejected with a message telling the user to use "Save (API format)".
 */
export function prepareWorkflow(preset: DirectPreset, values: ComfyValues): PreparedWorkflow {
  const raw = String(preset.workflow ?? '').trim()
  const table = placeholderTable(values)
  if (!raw) return { workflow: null, error: 'This preset has no workflow yet.', unknownTokens: [], filled: [] }

  const filled = Object.keys(table).filter((name) => raw.includes(`%${name}%`))
  // A token with no value is a custom %token% the user has not filled in yet.
  // It is left in the workflow untouched and listed, never treated as an error.
  const unknownTokens = pendingTokens(raw).filter((name) => table[name] === undefined)

  let parsed: unknown
  // Bare tokens (`"cfg": %cfg%`) are not valid JSON: fill them as text first.
  const tryText = raw.includes('"') ? fillWorkflowJson(raw, table) : raw
  try {
    parsed = JSON.parse(tryText)
  } catch (err) {
    // `fillWorkflowJson` escapes string parts; a token in a string was already
    // handled. If it still fails the workflow text itself is broken.
    return {
      workflow: null,
      error: `The workflow is not valid JSON: ${String((err as Error)?.message ?? err).slice(0, 200)}`,
      unknownTokens,
      filled,
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { workflow: null, error: 'The workflow must be a JSON object (API format).', unknownTokens, filled }
  }
  const record = parsed as Record<string, unknown>
  if (Array.isArray(record.nodes) && Array.isArray(record.links)) {
    return {
      workflow: null,
      error: 'That is the editor workflow. In ComfyUI use "Save (API format)" and paste that JSON instead.',
      unknownTokens,
      filled,
    }
  }
  if (record.prompt && typeof record.prompt === 'object' && Object.keys(record).length <= 2) {
    // Some exports wrap the graph: { prompt: { "3": ... }, extra_data: ... }.
    parsed = record.prompt
  }

  const workflow = fillWorkflowObject(parsed, table) as Record<string, unknown>
  return { workflow, unknownTokens, filled }
}

// ------------------------------------------------------------- picking an image ---

export interface ComfyOutputImage {
  filename: string
  subfolder?: string
  type?: string
}

/** Output refs of one /history entry, in node order. */
export function imagesFromHistory(historyEntry: unknown): ComfyOutputImage[] {
  const entry = historyEntry as { outputs?: Record<string, { images?: unknown[] }> } | null | undefined
  const out: ComfyOutputImage[] = []
  if (!entry?.outputs || typeof entry !== 'object') return out
  for (const node of Object.values(entry.outputs)) {
    if (!node || typeof node !== 'object') continue
    for (const image of node.images ?? []) {
      const rec = image as Record<string, unknown>
      if (rec && typeof rec.filename === 'string' && rec.filename) {
        out.push({
          filename: rec.filename,
          subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
          type: typeof rec.type === 'string' ? rec.type : 'output',
        })
      }
    }
  }
  // Prefer saved outputs over previews (PreviewImage / temp files).
  const saved = out.filter((image) => image.type === 'output')
  return saved.length ? saved : out
}

/** Terminal status of a /history entry: completed | error | null (still running/queued). */
export function historyStatus(historyEntry: unknown): { status: string; message?: string } | null {
  const entry = historyEntry as { status?: { status_str?: string; messages?: unknown[]; completed?: boolean } } | null | undefined
  const status = entry?.status
  if (!status || typeof status !== 'object') return null
  const str = String(status.status_str ?? '')
  if (str === 'error' || status.completed === false && str === 'error') {
    let message = 'ComfyUI reported an error'
    for (const msg of status.messages ?? []) {
      if (Array.isArray(msg) && msg[0] === 'execution_error' && msg[1] && typeof msg[1] === 'object') {
        const info = msg[1] as Record<string, unknown>
        const nodeType = String(info.node_type ?? info.node_id ?? '')
        const text = String(info.exception_message ?? info.exception_type ?? '').trim()
        message = `ComfyUI error${nodeType ? ` in ${nodeType}` : ''}: ${text || 'unknown'}`
      }
    }
    return { status: 'error', message }
  }
  if (str === 'success' || status.completed === true) return { status: 'success' }
  return null
}

// ------------------------------------------------------------- transport -------

interface CorsEnvelope {
  status?: number
  statusText?: string
  headers?: Record<string, string>
  body?: string
  encoding?: string
}

/** Same envelope handling as direct.ts: `spindle.cors` resolves {status, body}. */
async function comfyRequest<T>(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } | undefined,
  what: string,
): Promise<T> {
  const raw = (await spindle.cors(url, init as never)) as CorsEnvelope | T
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

export function comfyBase(preset: DirectPreset): string {
  const url = String(preset.apiUrl ?? '').trim()
  if (!url) throw new Error('This ComfyUI preset has no server URL')
  return url.replace(/\/+$/, '')
}

/** What a ComfyUI server has installed, read from /object_info. */
export interface ComfyCatalog {
  checkpoints: string[]
  unets: string[]
  clips: string[]
  clipTypes: string[]
  vaes: string[]
  samplers: string[]
  schedulers: string[]
  loras: string[]
}

/** A value list from an object_info node definition: `[[...choices], {...}]`. */
function choiceList(node: unknown, input: string): string[] {
  const def = node && typeof node === 'object' ? (node as { input?: { required?: Record<string, unknown> } }).input?.required?.[input] : null
  const first = Array.isArray(def) ? def[0] : null
  if (!Array.isArray(first)) return []
  return first.filter((value): value is string => typeof value === 'string')
}

/**
 * Read the model lists a ComfyUI server reports.
 *
 * A local ComfyUI has no /sdapi: the lists live in /object_info/<node>. Each
 * node is fetched on its own (the full /object_info is several MB, so only
 * the nodes a preset can mention are asked for). Every call is best effort: a
 * server without a given node (say UNETLoader) simply reports an empty list.
 */
export async function readComfyCatalog(url: string): Promise<ComfyCatalog> {
  const base = String(url ?? '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('Enter the ComfyUI server URL first')
  const wanted = ['CheckpointLoaderSimple', 'UNETLoader', 'CLIPLoader', 'VAELoader', 'KSampler', 'LoraLoader']
  const nodes: Record<string, unknown> = {}
  await Promise.all(
    wanted.map(async (name) => {
      try {
        const body = (await comfyRequest<Record<string, unknown>>(`${base}/object_info/${name}`, undefined, `ComfyUI /object_info/${name}`)) ?? {}
        nodes[name] = body[name]
      } catch {
        nodes[name] = null
      }
    }),
  )
  if (!wanted.some((name) => nodes[name])) throw new Error('No /object_info answer from that URL. Is it a ComfyUI server?')
  return {
    checkpoints: choiceList(nodes.CheckpointLoaderSimple, 'ckpt_name'),
    unets: choiceList(nodes.UNETLoader, 'unet_name'),
    clips: choiceList(nodes.CLIPLoader, 'clip_name'),
    clipTypes: choiceList(nodes.CLIPLoader, 'type'),
    vaes: choiceList(nodes.VAELoader, 'vae_name'),
    samplers: choiceList(nodes.KSampler, 'sampler_name'),
    schedulers: choiceList(nodes.KSampler, 'scheduler'),
    loras: choiceList(nodes.LoraLoader, 'lora_name'),
  }
}

/** ComfyUI's error body: { error: { type, message, details }, node_errors: {id: {...}} }. */
export function comfyErrorText(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const rec = body as Record<string, unknown>
  const parts: string[] = []
  const err = rec.error
  if (typeof err === 'string') parts.push(err)
  else if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>
    parts.push([e.message, e.details].filter(Boolean).join(': '))
  }
  const nodeErrors = rec.node_errors
  if (nodeErrors && typeof nodeErrors === 'object') {
    for (const [id, value] of Object.entries(nodeErrors as Record<string, unknown>)) {
      const errors = (value as { errors?: Array<{ message?: string; details?: string }> })?.errors ?? []
      for (const e of errors) parts.push(`node ${id}: ${[e.message, e.details].filter(Boolean).join(' ')}`)
    }
  }
  return parts.join(' | ').slice(0, 400)
}

/**
 * Run a workflow on ComfyUI and return the first image as base64.
 *
 * POST /prompt -> { prompt_id } -> poll GET /history/{id} -> GET /view?filename=...
 *
 * The host caps a CORS request at 30 s, so the wait is split into one request
 * per poll; a slow local render is simply many quick polls, never one long
 * request.
 */
export async function generateComfy(input: {
  preset: DirectPreset
  values: ComfyValues
  timeoutMs?: number
  pollMs?: number
}): Promise<{ base64: string; mimeType: string; applied: Record<string, unknown> }> {
  const { preset, values } = input
  const base = comfyBase(preset)
  const prepared = prepareWorkflow(preset, values)
  if (!prepared.workflow) throw new Error(prepared.error ?? 'Workflow could not be prepared')
  if (!Object.keys(prepared.workflow).length) throw new Error('The workflow is empty')
  const clientId = `ikarus-${uid()}`

  const submit = await comfyRequest<unknown>(
    `${base}/prompt`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: prepared.workflow, client_id: clientId }) },
    'ComfyUI /prompt',
  )
  const submitRecord = (submit ?? {}) as Record<string, unknown>
  const promptId = String(submitRecord.prompt_id ?? '')
  if (!promptId) {
    const detail = comfyErrorText(submit)
    throw new Error(`ComfyUI rejected the workflow${detail ? `: ${detail}` : ''}`)
  }

  const timeoutMs = Math.max(15_000, Number(input.timeoutMs) || 300_000)
  const pollMs = Math.max(250, Number(input.pollMs) || 1_000)
  const deadline = Date.now() + timeoutMs
  let image: ComfyOutputImage | undefined
  let lastError = ''
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    let history: Record<string, unknown> | null = null
    try {
      history = await comfyRequest<Record<string, unknown>>(`${base}/history/${encodeURIComponent(promptId)}`, undefined, 'ComfyUI /history')
    } catch (err) {
      lastError = String((err as Error)?.message ?? err)
      continue
    }
    if (!history || typeof history !== 'object') continue
    const entry = (history as Record<string, unknown>)[promptId]
    if (!entry) continue
    const status = historyStatus(entry)
    if (status?.status === 'error') throw new Error(status.message ?? 'ComfyUI reported an error')
    const images = imagesFromHistory(entry)
    if (images.length) {
      image = images[0]
      break
    }
    if (status?.status === 'success') break
  }
  if (!image) {
    throw new Error(`ComfyUI returned no image within ${Math.round(timeoutMs / 1000)} s${lastError ? ` (${lastError})` : ''}. The workflow needs a SaveImage / PreviewImage node.`)
  }

  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'output' })
  const view = (await spindle.cors(`${base}/view?${query.toString()}`, { method: 'GET', responseType: 'arraybuffer', mediaType: 'image' } as never)) as CorsEnvelope
  const looksLikeEnvelope = view && typeof view === 'object' && 'body' in (view as Record<string, unknown>)
  const envelope = looksLikeEnvelope ? (view as CorsEnvelope) : null
  const status = Number(envelope?.status ?? 0)
  let base64 = ''
  let mimeType = 'image/png'
  if (envelope) {
    if (status && (status < 200 || status >= 300)) throw new Error(`ComfyUI /view failed (${status})`)
    const body = String(envelope.body ?? '')
    if (envelope.encoding === 'base64') {
      base64 = body
      const type = String(envelope.headers?.['content-type'] ?? '').toLowerCase()
      if (type.startsWith('image/')) mimeType = type.split(';')[0]
    } else if (body.trim().startsWith('data:')) {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(body)
      if (match) {
        mimeType = match[1]
        base64 = match[2]
      }
    } else if (body.startsWith('/9j/')) {
      mimeType = 'image/jpeg'
      base64 = body
    } else if (body.startsWith('UklGR')) {
      mimeType = 'image/webp'
      base64 = body
    } else if (body.startsWith('iVBOR')) {
      base64 = body
    }
  }
  if (!base64) {
    // Some shims (and the test harness) hand back the raw ImageData-like object.
    const direct = view as unknown as { base64?: string; mimeType?: string; body?: string; encoding?: string } | null
    if (direct?.base64) {
      base64 = direct.base64
      if (direct.mimeType) mimeType = direct.mimeType
    } else if (direct?.body && direct.encoding === 'base64') {
      base64 = direct.body
    }
  }
  if (!base64) throw new Error('ComfyUI /view returned no image bytes (the response was not image data)')
  if (base64.startsWith('/9j/')) mimeType = 'image/jpeg'
  return {
    base64,
    mimeType,
    applied: {
      provider: 'comfy',
      prompt_id: promptId,
      workflow: image.filename,
      width: values.width,
      height: values.height,
      steps: values.steps,
      cfg: values.cfg,
      seed: values.seed,
      filled: prepared.filled,
      ...(prepared.unknownTokens.length ? { unknownTokens: prepared.unknownTokens } : {}),
    },
  }
}
