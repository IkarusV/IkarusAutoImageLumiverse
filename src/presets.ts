/**
 * Prompt presets — ported from IkarusAutoImage's save/load/delete trio.
 *
 * A preset captures the whole prompt-injection envelope (prompt, regex,
 * position, depth) so switching presets swaps the entire instruction rather
 * than just its text.
 */

import { DEFAULT_PROMPT, type PrefixPreset, type PrefixSettings, type PromptInjection, type PromptPreset, type Settings } from './settings'

export function newPresetId(): string {
  return `ik_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export function createPreset(name: string, injection: PromptInjection): PromptPreset {
  return {
    id: newPresetId(),
    name: String(name).trim(),
    prompt: injection.prompt,
    regex: injection.regex,
    position: injection.position,
    depth: injection.depth,
  }
}

/** Snapshot the current injection into a new preset and make it active. */
export function savePreset(settings: Settings, name: string): { settings: Settings; preset: PromptPreset | null } {
  const trimmed = String(name ?? '').trim()
  if (!trimmed) return { settings, preset: null }
  const preset = createPreset(trimmed, settings.promptInjection)
  return {
    settings: { ...settings, presets: [...settings.presets, preset], activePresetId: preset.id },
    preset,
  }
}

/**
 * Apply a preset by id; an empty id restores the shipped default, matching the
 * original's `-- Default --` option.
 */
export function loadPreset(settings: Settings, presetId: string): Settings {
  if (!presetId) {
    return {
      ...settings,
      activePresetId: '',
      promptInjection: {
        ...settings.promptInjection,
        prompt: DEFAULT_PROMPT,
        position: 'deep_system',
        depth: 0,
      },
    }
  }
  const preset = settings.presets.find((entry) => entry.id === presetId)
  if (!preset) return settings
  return {
    ...settings,
    activePresetId: presetId,
    promptInjection: {
      ...settings.promptInjection,
      prompt: preset.prompt,
      regex: preset.regex,
      position: preset.position,
      depth: preset.depth,
    },
  }
}

export function deletePreset(settings: Settings, presetId: string): Settings {
  if (!presetId) return settings
  const presets = settings.presets.filter((entry) => entry.id !== presetId)
  const wasActive = settings.activePresetId === presetId
  return {
    ...settings,
    presets,
    ...(wasActive ? loadPreset({ ...settings, presets }, '') : {}),
  }
}

// ------------------------------------------------- global prefix presets ----

/*
 * The global positive/negative pair (see `PrefixSettings`).
 *
 * These are pure functions so the "empty side is skipped" and "order is global
 * then character" rules can be tested without a host, and so the panel and the
 * engine cannot disagree about what a preset means.
 */

export function newPrefixPresetId(): string {
  return `pfx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

/** Make the global prefixes present on settings written by an older build. */
export function ensurePrefixSettings(value: unknown): PrefixSettings {
  const raw = (value ?? {}) as Partial<PrefixSettings>
  const presets = Array.isArray(raw.presets)
    ? raw.presets.filter((entry): entry is PrefixPreset => Boolean(entry) && typeof entry === 'object')
    : []
  return {
    presets,
    activePresetId: typeof raw.activePresetId === 'string' ? raw.activePresetId : '',
    positive: typeof raw.positive === 'string' ? raw.positive : '',
    negative: typeof raw.negative === 'string' ? raw.negative : '',
  }
}

/**
 * The pair that is actually applied.
 *
 * The live boxes win; a preset is only consulted when both boxes are empty and a
 * preset is active, which is the state a settings file written before the live
 * pair existed is in. Without this fallback, activating a preset in an older
 * build showed an empty card after reload.
 */
export function activePrefixes(prefixes: PrefixSettings | null | undefined): { positive: string; negative: string } {
  const safe = ensurePrefixSettings(prefixes)
  const positive = safe.positive.trim()
  const negative = safe.negative.trim()
  if (positive || negative) return { positive, negative }
  const active = safe.presets.find((entry) => entry.id === safe.activePresetId)
  return { positive: String(active?.positive ?? '').trim(), negative: String(active?.negative ?? '').trim() }
}

/** Add a preset from the live pair; a blank name returns the settings unchanged. */
export function savePrefixPreset(
  settings: Settings,
  name: string,
  pair?: { positive: string; negative: string },
): { settings: Settings; preset: PrefixPreset | null } {
  const trimmed = String(name ?? '').trim()
  if (!trimmed) return { settings, preset: null }
  const live = pair ?? activePrefixes(settings.prefixes)
  const preset: PrefixPreset = {
    id: newPrefixPresetId(),
    name: trimmed,
    positive: String(live.positive ?? '').trim(),
    negative: String(live.negative ?? '').trim(),
  }
  const prefixes = ensurePrefixSettings(settings.prefixes)
  return {
    settings: {
      ...settings,
      prefixes: { ...prefixes, presets: [...prefixes.presets, preset], activePresetId: preset.id },
    },
    preset,
  }
}

/** Write the live pair back into the active preset, in place. */
export function updatePrefixPreset(
  settings: Settings,
  presetId: string,
  pair: { positive: string; negative: string },
): Settings {
  const prefixes = ensurePrefixSettings(settings.prefixes)
  if (!presetId || !prefixes.presets.some((entry) => entry.id === presetId)) return settings
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      presets: prefixes.presets.map((entry) =>
        entry.id === presetId
          ? { ...entry, positive: String(pair.positive ?? '').trim(), negative: String(pair.negative ?? '').trim() }
          : entry,
      ),
    },
  }
}

/**
 * Activate a preset by copying it into the live pair.
 *
 * Copy rather than reference: a preset the user saved must not change because
 * they typed in the box afterwards. An empty id clears the live pair and the
 * selection.
 */
export function applyPrefixPreset(settings: Settings, presetId: string): Settings {
  const prefixes = ensurePrefixSettings(settings.prefixes)
  if (!presetId) {
    return { ...settings, prefixes: { ...prefixes, activePresetId: '', positive: '', negative: '' } }
  }
  const preset = prefixes.presets.find((entry) => entry.id === presetId)
  if (!preset) return settings
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      activePresetId: preset.id,
      positive: String(preset.positive ?? '').trim(),
      negative: String(preset.negative ?? '').trim(),
    },
  }
}

/** Delete a preset. Deleting the active one keeps the live pair as it stands. */
export function deletePrefixPreset(settings: Settings, presetId: string): Settings {
  const prefixes = ensurePrefixSettings(settings.prefixes)
  if (!presetId) return settings
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      presets: prefixes.presets.filter((entry) => entry.id !== presetId),
      activePresetId: prefixes.activePresetId === presetId ? '' : prefixes.activePresetId,
    },
  }
}
