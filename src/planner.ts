/**
 * The planner LLM.
 *
 * Image prompts are written by a text model, and that model must be selectable
 * independently of the image connection: a person may want a cheap local model
 * to plan and a big SDXL checkpoint to draw.
 *
 * The important constraint is that **image generation never goes through this
 * module**. Pictures always go through `spindle.imageGen`, so the user's
 * sampler, steps, CFG and resolution stay in the host's hands. This file only
 * decides which text model writes the prompt, and which Loom preset shapes it.
 *
 * Two dispatch modes, because the host exposes preset-aware assembly and plain
 * dispatch as separate APIs:
 *
 *   host   `generate.quiet({ messages, connection_id })`
 *          Binds the connection and its model, but no preset. Parameters can
 *          still be overridden per request.
 *
 *   custom `generate.dryRun({ chatId, connectionId, presetId, forcePresetId,
 *                            parameters, includeRequestMessages: true })`
 *          Runs the real prompt assembly for the chosen preset and connection,
 *          then `generate.quiet({ messages: <assembled> })`.
 *
 * We assemble *without* upstream invocation, then dispatch ourselves. That is
 * the only stable way to use an arbitrary preset: `quiet` has no `preset_id`
 * field, and `quietTracked` requires an active `assemble()` callback plus a
 * parent carrier. Assembling first also means the preset's blocks, world info
 * and macros are already resolved before our own instructions are appended.
 */

import type { PlannerMode, PlannerSettings } from './settings'

export interface PlannerConnection {
  id: string
  name: string
  provider: string
  model: string
  models: string[]
}

export interface PlannerPreset {
  id: string
  name: string
  provider: string
}

/** Minimal shapes we rely on; the host DTOs are wider than we need. */
interface ConnectionLike {
  id?: string
  name?: string
  provider?: string
  model?: string
  default_model?: string
}

interface ModelLike {
  id?: string
  name?: string
  model?: string
}

interface PresetLike {
  id?: string
  name?: string
  provider?: string
}

export interface PlannerRequest {
  /** Identity line of instructions ("you plan image prompts"). */
  system: string
  /** The task for this call. */
  user: string
  /** Chat used for preset assembly, character, world info and macros. */
  chatId: string | null
  settings: PlannerSettings
}

export interface PlannerDispatch {
  /** Fully resolved messages to send. */
  messages: Array<{ role: string; content: string }>
  connectionId?: string
  parameters?: Record<string, unknown>
  /** Which path produced the messages, for the log and the UI. */
  via: PlannerMode
  /** Preset that actually shaped the call, when one was resolved. */
  presetId: string | null
  /** Human-readable note when we had to fall back. */
  note?: string
}

const MAX_ASSEMBLED_CHARS = 60_000

export function clampPlannerSettings(input: Partial<PlannerSettings> | null | undefined): PlannerSettings {
  const raw = input ?? {}
  return {
    connectionId: String(raw.connectionId ?? ''),
    model: String(raw.model ?? ''),
    presetId: String(raw.presetId ?? ''),
    mode: raw.mode === 'host' ? 'host' : 'custom',
    temperature: clampNumber(raw.temperature, 0.7, 0, 2),
    // No upper cap on purpose. The connection decides what the model can emit;
    // clamping here silently overrode a bigger value the user typed and made the
    // panel look broken. 0 means "do not send a max" (see plannerParameters).
    maxTokens: Math.round(clampNumber(raw.maxTokens, 0, 0, Number.MAX_SAFE_INTEGER)),
  }
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * Parameters we always send; the host merges them over the connection's own.
 *
 * `max_tokens: 0` would be read by most providers as "zero tokens", so an empty
 * or zero budget is omitted entirely and the connection/model default applies.
 */
export function plannerParameters(settings: PlannerSettings): Record<string, unknown> {
  const params: Record<string, unknown> = { temperature: settings.temperature }
  const maxTokens = Number(settings.maxTokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) params.max_tokens = maxTokens
  return params
}

/**
 * Hand the planner the host's assembly, unchanged, with our instruction appended
 * as the final user turn.
 *
 * This used to filter the assembly down to `role === 'system'`, concatenate it,
 * truncate it to 60k characters and drop everything else. That is why the
 * extension appeared to ignore presets: the character card, the activated world
 * book, every roleplay turn, their order, and the prefill were all discarded
 * before the request went out, and what remained was a truncated summary that
 * looked like the preset but was not the preset.
 *
 * The rule now is that the assembled prompt is already correct - it is the same
 * text a roleplay turn would send - so it is passed through verbatim and our
 * directive is appended as a new user message. Nothing is reordered, merged,
 * filtered or cut.
 */
export function composePlannerMessages(
  assembled: Array<{ role: string; content: string }> | null,
  system: string,
  user: string,
): Array<{ role: string; content: string }> {
  const directive = [system, user].filter((part) => String(part ?? '').trim()).join('\n\n')

  if (!assembled?.length) {
    // No preset resolved: the best available shape is the plain instruction.
    return [{ role: 'user', content: directive }]
  }

  const messages = assembled.map((message) => ({
    role: message.role,
    content: message.content,
  }))
  if (directive.trim()) messages.push({ role: 'user', content: directive })
  return messages
}

/** Pull plain text out of whatever shape the host returns. */
export function readGenerationText(result: unknown): string {
  return readGenerationParts(result).content
}

/**
 * Content AND reasoning from a host generation result.
 *
 * `quiet()` resolves to a GenerationResponse `{ content, reasoning, … }`; the
 * reasoning (chain of thought) is kept separately by the host and is what the
 * raw-output viewer needs to explain a strange reply. Older shapes (a bare
 * string, `{ response: { content } }`, `{ message: { content } }`) still work.
 */
export function readGenerationParts(result: unknown): { content: string; reasoning: string } {
  if (typeof result === 'string') return { content: result, reasoning: '' }
  const record = result as Record<string, unknown> | null
  if (!record) return { content: '', reasoning: '' }
  const response = record.response as Record<string, unknown> | undefined
  const message = record.message as Record<string, unknown> | undefined
  const contentCandidates = [response?.content, record.content, record.text, message?.content]
  let content = ''
  for (const candidate of contentCandidates) {
    if (typeof candidate === 'string' && candidate.trim()) { content = candidate; break }
  }
  const reasoningCandidates = [
    response?.reasoning,
    record.reasoning,
    response?.reasoning_content,
    record.reasoning_content,
    message?.reasoning,
    message?.reasoning_content,
  ]
  let reasoning = ''
  for (const candidate of reasoningCandidates) {
    if (typeof candidate === 'string' && candidate.trim()) { reasoning = candidate; break }
  }
  return { content, reasoning }
}

/**
 * Request parameters for a direct (context-free) model call.
 *
 * The AI editor is a plain API call: just the task messages and a little
 * sampling. No roleplay preset, no world book, no character card. `maxTokens`
 * of 0 is omitted so the connection/model default applies.
 */
export function directCallParameters(input: {
  temperature?: number
  maxTokens?: number
  model?: string
}): Record<string, unknown> {
  const params: Record<string, unknown> = {}
  const temp = Number(input.temperature)
  if (Number.isFinite(temp)) params.temperature = Math.min(2, Math.max(0, temp))
  const max = Math.round(Number(input.maxTokens ?? 0) || 0)
  if (Number.isFinite(max) && max > 0) params.max_tokens = max
  const model = String(input.model ?? '').trim()
  if (model) params.model = model
  return params
}

/**
 * Does this reply ask to continue, or is it clearly incomplete?
 *
 * A long list may not fit in one answer. Rather than guessing a total length,
 * the editor checks the reply: an odd number of `{`/`[` (outside strings) means
 * it was cut off mid-JSON, and a short prose answer ending with "continue" is
 * the model asking for the rest. Either way the loop sends "continue" and
 * appends the next turn's text until it parses as a plan or the turn budget
 * runs out.
 */
export function needsAnotherTurn(text: string): boolean {
  const raw = String(text ?? '').trim()
  if (!raw) return false
  let depth = 0
  let inString = false
  let escaped = false
  for (const ch of raw) {
    if (escaped) { escaped = false; continue }
    if (ch === '\\') { escaped = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{' || ch === '[' || ch === '(') depth += 1
    else if (ch === '}' || ch === ']' || ch === ')') depth -= 1
  }
  if (depth > 0) return true
  return /\b(continue|to be continued|more to come|part\s+\d+\s+of|next part|truncated|cut off)\b/i.test(raw)
    && !/[}\]]\s*$/.test(raw)
}

/** True when an error looks like the provider answered SSE to a non-stream call. */
export function isSseJsonParseError(err: unknown): boolean {
  const message = String((err as Error)?.message ?? err ?? '')
  if (!/JSON Parse error|Unexpected (?:identifier|token)|is not valid JSON|Unexpected end of JSON/i.test(message)) return false
  // Relays answer `stream:false` with an SSE body; the non-stream parser then
  // chokes on it, and the message varies by runtime: "Unexpected identifier
  // 'data'", "Unexpected token ':'" (on the `data:` line), "Unexpected end of
  // JSON" for a partial body. Any JSON parse failure on a generation reply is
  // retried as a stream — the retry either returns content or its own error.
  if (/Unexpected identifier ['"]?data/i.test(message) || /\bdata:/i.test(message)) return true
  return /JSON Parse error|Unexpected (?:identifier|token)|is not valid JSON/i.test(message)
}

/** Map the host's connection DTOs to the small shape the UI needs. */
export function toPlannerConnections(
  connections: ConnectionLike[],
  models: Map<string, string[]>,
): PlannerConnection[] {
  const out: PlannerConnection[] = []
  for (const connection of connections ?? []) {
    const id = String(connection.id ?? '')
    if (!id) continue
    out.push({
      id,
      name: String(connection.name ?? id),
      provider: String(connection.provider ?? ''),
      model: String(connection.model ?? connection.default_model ?? ''),
      models: models.get(id) ?? [],
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export function toPlannerPresets(presets: PresetLike[]): PlannerPreset[] {
  const out: PlannerPreset[] = []
  for (const preset of presets ?? []) {
    const id = String(preset.id ?? '')
    if (!id) continue
    out.push({ id, name: String(preset.name ?? id), provider: String(preset.provider ?? '') })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Flatten a model list to ids, tolerating the shapes hosts return. */
export function modelIds(models: ModelLike[]): string[] {
  const out: string[] = []
  for (const model of models ?? []) {
    const id = String(model.id ?? model.model ?? model.name ?? '')
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}
