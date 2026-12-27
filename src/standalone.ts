/**
 * Standalone image studio.
 *
 * Standalone is NOT separate mode. Separate mode scans the reply the model just
 * wrote and fills its `[image N]` slots, so it still touches the roleplay.
 * Standalone never rewrites the roleplay and never injects anything into it: it
 * reads chat context on demand, asks the model for `[pic prompt="…"]` entries,
 * and files the images in a per-chat library.
 *
 * Ported from IkarusAutoImage's `standaloneContextText` / `runStandaloneGeneration`.
 */

import type { Settings } from './settings'

/** Floor for an image count. There is deliberately no upper bound: how many
 *  images the user wants is their decision, and the provider will refuse what
 *  it cannot do. */
export const IMAGE_LIMIT_MIN = 1

export interface ContextMessage {
  content: string
  is_user?: boolean
}

export interface CharacterCardFields {
  name?: string | null
  description?: string | null
  personality?: string | null
  scenario?: string | null
  summary?: string | null
  system_prompt?: string | null
  post_history_instructions?: string | null
  first_mes?: string | null
  mes_example?: string | null
  creator_notes?: string | null
  /** Free-form extra fields (appearance, etc.) copied verbatim. */
  [key: string]: unknown
}

export interface StandaloneContextInput {
  messages: ContextMessage[]
  /** Cap at this message index (inclusive); null = whole chat. */
  targetIndex?: number | null
  contextSize: number
  characterCard?: CharacterCardFields | null
  includeCharacterCard?: boolean
  includeFirstMessage?: boolean
  extensionPrompts?: Record<string, string>
  includeExtensionPrompts?: boolean
  /** Active lorebook entries, already resolved by the caller. */
  worldInfo?: Array<{ name?: string; content?: string } | string>
  includeWorldInfo?: boolean
}

/**
 * Build the standalone context exactly like the original: optional card /
 * first-message / extension sections, then the recent chat where the LATEST
 * message is the only image source and everything before it is continuity only.
 */
export function buildStandaloneContext(input: StandaloneContextInput): string {
  const sections: string[] = []
  const card = input.characterCard

  if (input.includeCharacterCard && card) {
    const parts: string[] = []
    const add = (label: string, value?: string | null) => {
      if (String(value ?? '').trim()) parts.push(`${label}:\n${value}`)
    }
    // Every non-empty field, not just the description: people keep lore in
    // personality, summary and appearance, and the AI needs it for continuity.
    add('Name', card.name)
    add('Description / appearance', card.description)
    add('Personality', card.personality)
    add('Scenario', card.scenario)
    add('Summary', card.summary)
    add("Character's note (system prompt)", card.system_prompt)
    add('Post-history instructions', card.post_history_instructions)
    add('Creator notes', card.creator_notes)
    add('Example dialogue', card.mes_example)

    // Any extra string field the host exposes (appearance, backstory, …) that we
    // do not name explicitly still gets included rather than silently dropped.
    const known = new Set([
      'name', 'description', 'personality', 'scenario', 'summary', 'system_prompt',
      'post_history_instructions', 'creator_notes', 'mes_example', 'first_mes',
    ])
    for (const [key, value] of Object.entries(card)) {
      if (known.has(key) || typeof value !== 'string') continue
      add(key.replace(/_/g, ' '), value)
    }

    if (parts.length) sections.push(`CHARACTER CARD:\n${parts.join('\n\n')}`)
  }

  if (input.includeWorldInfo && input.worldInfo?.length) {
    const entries = input.worldInfo
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim()
        const content = String(entry.content ?? '').trim()
        if (!content) return ''
        return entry.name ? `${entry.name}:\n${content}` : content
      })
      .filter(Boolean)
    if (entries.length) sections.push(`WORLD INFO / LOREBOOK:\n${entries.join('\n\n')}`)
  }

  if (input.includeFirstMessage && card) {
    const first =
      card.first_mes ||
      input.messages.find((message) => !message.is_user)?.content ||
      ''
    if (String(first).trim()) sections.push(`FIRST MESSAGE:\n${first}`)
  }

  if (input.includeExtensionPrompts && input.extensionPrompts) {
    const injected = Object.entries(input.extensionPrompts)
      .filter(([, value]) => String(value ?? '').trim())
      .map(([key, value]) => `[${key}]\n${value}`)
    if (injected.length) sections.push(`ACTIVE EXTENSION INJECTIONS:\n${injected.join('\n\n')}`)
  }

  const cutoff =
    Number.isInteger(input.targetIndex) && input.targetIndex != null
      ? input.targetIndex + 1
      : input.messages.length
  const all = input.messages.slice(0, cutoff).filter((message) => message?.content)
  const size = Math.max(0, Number(input.contextSize) || 0)
  const recent = size === 0 ? all : all.slice(-size)

  const labelled = recent
    .map((message, index) => {
      const isLatest = index === recent.length - 1
      const role = message.is_user ? 'user' : 'character'
      // The original marks the last message explicitly so the model always knows
      // which turn it is generating for, instead of inferring it.
      if (isLatest) {
        return (
          `=== THIS IS THE LAST MESSAGE AND THE CURRENT TURN ===\n` +
          `Message ${index + 1} (${role}) — PRIMARY IMAGE SOURCE:\n${message.content}`
        )
      }
      return `Message ${index + 1} (${role}) — CONTEXT ONLY, BEFORE THE CURRENT TURN:\n${message.content}`
    })
    .join('\n\n')

  const scope = size === 0 ? 'entire chat' : `last ${size} messages`
  sections.push(
    `RECENT CHAT (${scope}):\n\n` +
      'IMPORTANT: THE LATEST MESSAGE IS THE ONLY PRIMARY SOURCE FOR NEW IMAGES. ' +
      'EVERYTHING BEFORE IT IS CONTEXT ONLY, used solely for narrative, appearance, ' +
      'location, and continuity consistency. Do not create images for events found only ' +
      `in earlier messages.\n\n${labelled}`,
  )

  return sections.join('\n\n=====\n\n')
}

/**
 * The system prompt the planner model receives.
 *
 * It opens with an explicit OOC stop-the-roleplay header because this text is
 * appended as the FINAL user turn after the whole roleplay assembly (card,
 * history, preset blocks). Without it the model reads that history as the turn
 * to answer and continues the story in prose instead of emitting `[pic]` tags.
 */
export function buildStandaloneSystemPrompt(
  basePrompt: string,
  settings: Settings,
  count: number,
): string {
  return (
    `[OOC — STOP THE ROLEPLAY. Do not write the story, do not continue the scene, ` +
    `do not speak as any character or narrator. You are the standalone image director now: ` +
    `your entire reply is ${count} image prompts and nothing else.]\n\n` +
    `${basePrompt}\n\n${settings.standalone.systemPrompt || ''}\n` +
    'You are a standalone image director. Never roleplay and never rewrite the source messages. ' +
    `Return only ${count} chronological image prompts, each exactly in [pic prompt="..."] format. ` +
    'Each image must depict a distinct visual beat from the LATEST MESSAGE only. ' +
    'Earlier messages are context only and must never become image subjects. ' +
    'Progress through visual beats in the latest message source order.'
  )
}

/** The user turn handed to the planner. */
export function buildStandaloneUserPrompt(
  request: string,
  context: string,
  count: number,
  auto: boolean,
): string {
  const instruction = auto
    ? `Stop the roleplay and generate ${count} images following the rules and consignes above.`
    : request || `Stop the roleplay and generate ${count} images following the rules and consignes above.`
  return `${instruction}\n\nSTORY CONTEXT:\n${context}`
}

/** Clamp the requested image count to a sane floor. No ceiling. */
export function clampImageCount(value: unknown): number {
  const number = Math.floor(Number(value) || IMAGE_LIMIT_MIN)
  return Math.max(IMAGE_LIMIT_MIN, number)
}

/**
 * Enforce the configured limit on whatever the planner returned. The model can
 * ignore the instruction and return more prompts; the original always trims to
 * the setting rather than trusting the reply.
 */
export function limitPrompts<T>(prompts: T[], imageCount: number): { kept: T[]; returned: number; limited: boolean } {
  const limit = clampImageCount(imageCount)
  const returned = prompts.length
  const kept = prompts.slice(0, limit)
  return { kept, returned, limited: returned > limit }
}

/** SillyTavern's standalone language: `[image N]` slot markers, separate mode only. */
export function getSeparateSlots(text: string, requestedCount: number): Array<{ number: number; marker: string; index: number }> {
  const found: Array<{ number: number; marker: string; index: number }> = []
  const seen = new Set<number>()
  const regex = /\[image\s*(\d+)\]/gi
  for (const match of String(text || '').matchAll(regex)) {
    const number = Number(match[1])
    if (!Number.isInteger(number) || number < 1 || number > requestedCount || seen.has(number)) continue
    seen.add(number)
    found.push({ number, marker: match[0], index: match.index ?? 0 })
  }
  return found.sort((a, b) => a.index - b.index)
}

/**
 * Pull image prompts out of a JSON reply.
 *
 * Models asked for `[pic prompt="…"]` tags sometimes answer with JSON instead:
 * `{"prompts": ["…", "…"]}`, `{"images": [{"caption": "…"}]}`, a bare array, a
 * fenced block, or one of those wrapped in `{"data": …}`. The regex never sees
 * those, so this understands the common shapes. Plain prose is NOT a prompt
 * list and is deliberately not guessed at.
 *
 * Returns the prompts in reply order, de-duplicated. Never throws.
 */
const JSON_PROMPT_KEYS = [
  'prompt', 'image_prompt', 'pic_prompt', 'positive_prompt', 'positive', 'caption',
  'description', 'text', 'content', 'tags', 'prompt_text', 'image', 'scene',
]
const JSON_CONTAINER_KEYS = [
  'prompts', 'image_prompts', 'images', 'pics', 'pictures', 'scenes', 'shots', 'frames',
  'captions', 'items', 'results', 'data', 'output', 'outputs', 'list', 'entries', 'plan', 'plans',
]

function jsonPromptString(value: string): string {
  let text = String(value ?? '').trim()
  const tagged = text.match(/\[pic\b[^\]]*?prompt="([^"]*)"/i)
  if (tagged) text = tagged[1]
  return text.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim()
}

function collectJsonPrompts(value: unknown, out: string[], depth: number): void {
  if (depth > 6 || value == null || out.length > 200) return
  if (typeof value === 'string') {
    const text = jsonPromptString(value)
    if (text) out.push(text)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonPrompts(item, out, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  const lower: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    lower[key.toLowerCase().replace(/[\s-]+/g, '_')] = entry
  }
  // An object that names its own prompt ("caption", "prompt", …) is one image.
  for (const key of JSON_PROMPT_KEYS) {
    const entry = lower[key]
    if (entry === undefined) continue
    if (typeof entry === 'string' && entry.trim()) {
      const text = jsonPromptString(entry)
      if (text) out.push(text)
      return
    }
    if (entry && typeof entry === 'object') {
      const before = out.length
      collectJsonPrompts(entry, out, depth + 1)
      if (out.length > before) return
    }
  }
  // Otherwise look for a list (or nested object) of prompts.
  for (const key of JSON_CONTAINER_KEYS) {
    if (!(key in lower)) continue
    const before = out.length
    collectJsonPrompts(lower[key], out, depth + 1)
    if (out.length > before) return
  }
}

/** End index of the balanced `{…}` / `[…] ` starting at `start`, or -1. */
function balancedJsonEnd(text: string, start: number): number {
  const opener = text[start]
  const closer = opener === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return ch === closer ? i : -1
    }
  }
  return -1
}

export function extractJsonPrompts(raw: string): string[] {
  const text = String(raw ?? '')
  if (!text.trim()) return []
  const candidates: string[] = []
  for (const match of text.matchAll(/```[a-zA-Z]*\s*([\s\S]*?)```/g)) candidates.push(match[1].trim())
  candidates.push(text.trim())
  let budget = 24
  for (let i = 0; i < text.length && budget > 0; i++) {
    const ch = text[i]
    if (ch !== '{' && ch !== '[') continue
    const end = balancedJsonEnd(text, i)
    if (end > i) {
      candidates.push(text.slice(i, end + 1))
      budget--
    }
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    let value: unknown
    try {
      value = JSON.parse(candidate)
    } catch {
      continue
    }
    const found: string[] = []
    collectJsonPrompts(value, found, 0)
    const fresh = found.filter((prompt) => prompt.length >= 2 && !seen.has(prompt))
    if (!fresh.length) continue
    for (const prompt of fresh) {
      seen.add(prompt)
      out.push(prompt)
    }
    // The first parseable JSON that holds prompts is the answer.
    break
  }
  return out
}

/**
 * Parse the separate-mode planner reply. Accepts JSON (bare, fenced, or embedded
 * in prose) and falls back to `image N = prompt` lines for models that ignore
 * the JSON instruction.
 */
export function parseSeparatePromptPlan(raw: string, slots: Array<{ number: number }>): Array<{ slot: number; prompt: string }> {
  const text = String(raw || '').trim()
  let parsed: unknown = null
  const candidates = [text, text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')]
  const arrayMatch = text.match(/\[[\s\S]*\]/)
  if (arrayMatch) candidates.push(arrayMatch[0])

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate)
      if (Array.isArray(value)) {
        parsed = value
        break
      }
    } catch {
      /* try the next candidate */
    }
  }

  if (!parsed) {
    parsed = [...text.matchAll(/image\s*(\d+)\s*[:=]\s*["']?([^\n"']+)/gi)].map((match) => ({
      slot: Number(match[1]),
      prompt: match[2].trim(),
    }))
  }

  const available = new Set(slots.map((slot) => slot.number))
  const used = new Set<number>()
  return (parsed as Array<Record<string, unknown>>)
    .map((item) => ({
      slot: Number(item?.slot ?? item?.image),
      prompt: String(item?.prompt || '').trim(),
    }))
    .filter((item) => {
      if (!available.has(item.slot) || !item.prompt || used.has(item.slot)) return false
      used.add(item.slot)
      return true
    })
}
