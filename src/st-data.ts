/**
 * SillyTavern IkarusAutoImage snapshot shipped with the extension.
 *
 * This file is deliberately EMPTY on shared builds. The snapshot is personal
 * data (the SillyTavern presets, replacement rules, filters and per-character
 * prompts of whoever built it), so it is never bundled into the extension.
 *
 * A user who also runs the SillyTavern IkarusAutoImage extension can keep their
 * own snapshot in the extension's storage as `st-snapshot.json` (written by
 * `tools/build-st-data.cjs` from their SillyTavern `settings.json`), or import
 * data per card. The backend reads that storage file when it exists and falls
 * back to this empty object otherwise; every import button then reports
 * "no SillyTavern data" instead of injecting somebody else's rules.
 */

export const ST_DATA_SOURCE = ''

export const ST_DATA_GENERATED_AT = ''

export const ST_DATA_STATS = {
  presets: 0,
  replacements: 0,
  filters: 0,
  charPrompts: 0,
  charPrefixes: 0,
  libraryFolders: 0,
  repFolders: 0,
  repCategories: 0,
} as const

export const ST_DATA = {} as Record<string, unknown>
