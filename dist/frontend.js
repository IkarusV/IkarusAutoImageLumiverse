// src/scenes.ts
var DEFAULT_REGEX_SOURCE = '\\[pic[^\\]]*?prompt="([^"]*)"[^\\]]*?\\]';
var SCENE_TYPES = ["location", "character", "outfit", "object"];
var DEFAULT_SCENE_CATEGORIES = {
  character: true,
  outfit: true,
  location: true,
  object: true,
  flat: false,
  triggers: false
};
var SCENE_CATEGORY_ORDER = ["character", "outfit", "location", "object"];
function parseSceneTriggers(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((value) => String(value ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))];
  }
  return [...new Set(String(raw ?? "").split(/[,;|\n]/).map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean))];
}
function sceneNameTriggers(name) {
  const full = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!full)
    return [];
  const parts = full.split(/[\s,'"()\[\]{}:;.!?/\\]+/).map((part) => part.trim()).filter((part) => part.length >= 2 && /[\p{L}\p{N}]/u.test(part));
  const out = [];
  const seen = new Set;
  for (const candidate of [full, ...parts]) {
    const key = candidate.toLowerCase();
    if (seen.has(key))
      continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}
function resolveSceneTriggers(entry) {
  if (Array.isArray(entry?.triggers))
    return parseSceneTriggers(entry.triggers);
  return entry?.type === "character" ? sceneNameTriggers(entry.name) : [];
}
function entryTriggersForDisplay(entry) {
  return resolveSceneTriggers(entry);
}
function sceneEntryMatches(entry, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle)
    return true;
  const words = needle.split(/\s+/).filter(Boolean);
  const haystack = [
    entry?.name ?? "",
    entry?.description ?? "",
    entry?.type ?? "",
    ...entryTriggersForDisplay(entry)
  ].join(`
`).toLowerCase();
  return words.every((word) => haystack.includes(word));
}
function sceneTree(entries) {
  const list = (entries || []).filter((entry) => entry && String(entry?.name ?? "").trim());
  const byId = new Map(list.filter((entry) => entry.id).map((entry) => [entry.id, entry]));
  const parentFor = (entry) => {
    if (!entry.parentId)
      return null;
    const parent = byId.get(entry.parentId);
    if (!parent || parent === entry || parent.type !== "character")
      return null;
    return parent;
  };
  const roots = [];
  const rootByEntry = new Map;
  for (const entry of list) {
    if (parentFor(entry))
      continue;
    const root = { entry, children: [] };
    roots.push(root);
    rootByEntry.set(entry, root);
  }
  const orphans = [];
  const nested = new Set;
  for (const entry of list) {
    const parent = parentFor(entry);
    if (!parent)
      continue;
    const root = rootByEntry.get(parent);
    if (!root) {
      orphans.push(entry);
      continue;
    }
    root.children.push(entry);
    nested.add(entry);
  }
  for (const entry of list) {
    if (nested.has(entry) || rootByEntry.has(entry))
      continue;
    if (!orphans.includes(entry))
      orphans.push(entry);
  }
  const ordered = [];
  for (const root of roots)
    ordered.push(root.entry, ...root.children);
  for (const orphan of orphans)
    ordered.push(orphan);
  return { roots, orphans, ordered };
}

// src/settings.ts
var INSERT_TYPE = { DISABLED: "disabled", INLINE: "inline", NEW_MESSAGE: "new", REPLACE: "replace" };
var PROMPT_POSITIONS = ["deep_system", "deep_user", "deep_assistant", "append_user", "macro"];
var PLANNER_MODES = ["custom", "host"];
var DEFAULT_PROMPT = `<image_generation>

You are a CREATIVE DIRECTOR with a camera. You generate images to bring the story to life — not to document it, but to DIRECT it. Think like a filmmaker: choose the shots that matter, frame them beautifully, and make every image tell a story.

FORMAT: [pic prompt="your detailed prompt here"]
Place it wherever the image should appear in your response text.

---

{CharacterPersonalised-prompt}

{SceneCharacterLibrary}

</image_generation>`;
var DEFAULT_AI_EDITOR_PRESET = {
  id: "macro_default",
  name: "Caption cleanup (character list)",
  prompt: [
    "You are given the list of captions of every character of the current card and a list of corrections to apply.",
    "",
    "Use a different format than the raw list: first the character name, then the rest in parentheses.",
    "Example input:",
    '"tokisaki kurumi, date a live, 1girl, lolita hairband, heterochromia, red eyes, yellow eyes, clock eyes, black hair, long hair, twintails, medium breasts, large breasts, cleavage, bare shoulders"',
    "Example output:",
    "tokisaki kurumi(date a live, heterochromia, red eyes, yellow eyes, clock eyes, black hair, long hair, twintails, medium breasts, large breasts,)",
    "",
    "Rules:",
    "- Keep the character name first, then parentheses with the remaining tags, comma separated, ending with a comma before the closing parenthesis.",
    "- Remove 1girl, cleavage, and any body-size/age wording that is not essential.",
    "- Remove hats and clothing; keep small accessories such as hair pin, hair ribbon, bunny ears.",
    "- Keep everything else that is essential: series, eyes, hair, skin, markings.",
    "- Do not invent tags that are not in the input.",
    "",
    "Now here is the list:",
    "{{list}}"
  ].join(`
`),
  replaceMode: "first_full",
  field: "caption"
};
var DEFAULT_AI_EDITOR = {
  connectionId: "",
  model: "",
  temperature: 0.3,
  maxTokens: 0,
  presets: [],
  activePresetId: "",
  usePreset: false,
  maxTurns: 8
};
var DEFAULT_PLANNER = {
  connectionId: "",
  model: "",
  presetId: "",
  mode: "custom",
  temperature: 0.7,
  maxTokens: 900
};
var DEFAULT_DIRECT = {
  enabled: false,
  activePresetId: "",
  presets: [],
  browseUrl: "",
  strictApply: false,
  width: 1024,
  height: 1024,
  masterRotation: 0
};
var DEFAULT_SETTINGS = {
  insertType: INSERT_TYPE.DISABLED,
  generationMode: "together",
  presets: [],
  activePresetId: "",
  standalone: {
    enabled: false,
    viewerPlacement: "float",
    contextSize: 5,
    imageCount: 3,
    slideshowSeconds: 5,
    profile: "",
    systemPrompt: "",
    includeCharacterCard: false,
    includeFirstMessage: false,
    includeExtensionPrompts: false,
    includeWorldInfo: false,
    hideBubble: false,
    autoGenerate: false,
    saveRawOutput: false
  },
  promptInjection: {
    enabled: true,
    prompt: DEFAULT_PROMPT,
    regex: DEFAULT_REGEX_SOURCE,
    position: "deep_system",
    depth: 0
  },
  replacements: [],
  filters: [],
  charPrefixes: {},
  prefixes: { presets: [], activePresetId: "", positive: "", negative: "" },
  charPrompts: {},
  activeCharSlot: {},
  charSceneEnabled: {},
  charSceneCategories: {},
  repFolders: [],
  repCategories: [],
  folderCategories: {},
  characterLibrary: { folders: [] },
  replacementsEnabled: true,
  invertProcessingOrder: false,
  repFieldMode: "tags",
  doubleCleaner: { mode: "none", tags: "" },
  loraCleaner: true,
  sceneLibrary: { review: true, manual: false },
  viewerZoom: { scale: 1, nx: 0, ny: 0 },
  direct: DEFAULT_DIRECT,
  autoClean: false,
  insertAllAtOnce: false,
  autoFixPicFormat: false,
  hideToasts: false,
  separate: {
    enabled: true,
    imageCount: 1,
    contextSize: 1,
    slotPrompt: "Separate image mode: place exactly {{image_count}} image slot marker(s) in your roleplay response: {{image_slots}}. Place each marker on its own line after the paragraph or scene it illustrates, in chronological order. Use every marker exactly once. Do not write image prompts, URLs, Markdown images, HTML, or explanations inside the markers. The markers will be replaced with generated images after your response is complete.",
    promptPosition: "deep_system",
    promptDepth: 0,
    profile: ""
  },
  imageConnectionId: "",
  imageModel: "",
  planner: {
    connectionId: "",
    model: "",
    presetId: "",
    mode: "custom",
    temperature: 0.7,
    maxTokens: 900
  },
  aiEditor: {
    connectionId: "",
    model: "",
    temperature: 0.3,
    maxTokens: 0,
    presets: [],
    activePresetId: "",
    usePreset: false,
    maxTurns: 8
  },
  negativePrompt: "",
  maxPerMessage: 4,
  filterNativeSd: true,
  filterImagine: false
};

// src/prompt-engine.ts
function escRegex(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function triggerKeywords(rule) {
  const split = (value) => String(value ?? "").split(",").map((word) => word.trim()).filter(Boolean);
  const direct = split(rule?.trigger);
  const fromGroups = (Array.isArray(rule?.triggerGroups) ? rule.triggerGroups : []).filter((group) => (group?.matchMode ?? "OR") !== "CHILD").flatMap((group) => split(group?.trigger));
  return [...new Set([...direct, ...fromGroups])];
}
var GROUP_MODES = ["OR", "AND", "XOR", "NOR", "CHILD"];
function normalizeReplacementTriggerGroups(rule) {
  if (Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups.map((group, index) => ({
      trigger: String(group?.trigger ?? "").trim(),
      matchMode: GROUP_MODES.includes(group?.matchMode) && (group.matchMode !== "CHILD" || index === 0) ? group.matchMode : "OR"
    })).filter((group) => group.trigger);
  }
  const trigger = String(rule?.trigger ?? "").trim();
  return trigger ? [{ trigger, matchMode: rule?.matchMode || "OR" }] : [];
}
function normalizeFilterTriggerGroups(rule) {
  if (Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups.map((group) => ({
      trigger: String(group?.trigger ?? "").trim(),
      matchMode: ["OR", "AND", "XOR", "NOR"].includes(group?.matchMode) ? group.matchMode : "OR"
    })).filter((group) => group.trigger);
  }
  const trigger = String(rule?.trigger ?? "").trim();
  return trigger ? [{ trigger, matchMode: rule?.matchMode === "AND" ? "AND" : "OR" }] : [];
}
function triggerGroupMatches(lowerText, group) {
  const words = String(group.trigger ?? "").split(",").map((word) => word.trim().toLowerCase()).filter(Boolean);
  if (words.length === 0)
    return false;
  const hits = words.filter((word) => lowerText.includes(word)).length;
  if (group.matchMode === "AND")
    return hits === words.length;
  if (group.matchMode === "XOR")
    return hits === 1;
  if (group.matchMode === "NOR")
    return hits === 0;
  return hits > 0;
}
function triggerMatches(text, rule, isReplacement = true) {
  const lower = String(text ?? "").toLowerCase();
  const groups = Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length ? isReplacement ? normalizeReplacementTriggerGroups(rule) : normalizeFilterTriggerGroups(rule) : [{ trigger: rule?.trigger ?? "", matchMode: rule?.matchMode || "OR" }];
  const words = triggerKeywords(rule);
  const gated = groups.map((group, index) => index === 0 && group.matchMode !== "CHILD" && words.length ? { ...group, trigger: words.join(",") } : group);
  return gated.every((group, index) => group.matchMode === "CHILD" && index === 0 ? true : triggerGroupMatches(lower, group));
}
function replacementConditionsMatch(text, rule) {
  const groups = normalizeReplacementTriggerGroups(rule);
  return groups.slice(1).every((group) => triggerGroupMatches(String(text ?? "").toLowerCase(), group));
}
function fieldModeInfo(mode) {
  if (mode === "caption")
    return { mode, label: "Caption", column: "caption" };
  if (mode === "krea2")
    return { mode, label: "Krea 2", column: "krea2" };
  return { mode: "tags", label: "Tags", column: "replacement" };
}
function activeText(rule, fieldMode) {
  const { column } = fieldModeInfo(fieldMode);
  return String(rule[column] ?? "").trim();
}
function replaceOriginalSegments(segments, rule, settings) {
  const keywords = [...new Set(triggerKeywords(rule))];
  if (keywords.length === 0)
    return { segments, count: 0 };
  keywords.sort((a, b) => b.length - a.length);
  const text = activeText(rule, settings.repFieldMode);
  if (!text)
    return { segments, count: 0 };
  const regex = new RegExp(`\\b(?:${keywords.map(escRegex).join("|")})\\b`, "gi");
  const mode = rule.replaceMode || "first";
  const out = [];
  let count = 0;
  for (const part of segments) {
    if (part.protected || count && mode !== "all" && mode !== "first_full") {
      out.push(part);
      continue;
    }
    regex.lastIndex = 0;
    let cursor = 0;
    let match;
    while (match = regex.exec(part.text)) {
      if (match.index > cursor)
        out.push({ text: part.text.slice(cursor, match.index), protected: false });
      const replacement = mode === "first_full" && count > 0 ? String(rule.shortTag || match[0]).trim() : text;
      out.push({ text: replacement, protected: true });
      count++;
      cursor = regex.lastIndex;
      if (mode !== "all" && mode !== "first_full")
        break;
    }
    if (cursor < part.text.length)
      out.push({ text: part.text.slice(cursor), protected: false });
  }
  return { segments: out, count };
}
function cleanPrompt(text) {
  return String(text ?? "").replace(/,\s*,/g, ",").replace(/^\s*,\s*/g, "").replace(/\s*,\s*$/g, "").replace(/\s{2,}/g, " ").trim();
}
function joinRaw(base, addition) {
  const left = String(base ?? "").trim();
  const right = String(addition ?? "").trim();
  if (!left)
    return right;
  if (!right)
    return left;
  if (left.endsWith(","))
    return left + " " + right.replace(/^,+/, "").trim();
  if (right.startsWith(","))
    return left + " " + right;
  return left + " " + right;
}
function joinPrefixStack(levels) {
  return levels.map((value) => String(value ?? "").trim()).filter(Boolean).reduce((acc, value) => joinRaw(acc, value), "");
}
function joinPrompt(base, addition) {
  const b = String(base ?? "").trim();
  const a = String(addition ?? "").trim();
  if (!b)
    return a;
  if (!a)
    return b;
  return `${b}, ${a}`;
}
function bareCharKey(value) {
  return String(value ?? "").replace(/^avatar_/i, "").replace(/^id_/i, "").replace(/^group_/i, "").replace(/\.(png|jpe?g|webp|json)$/i, "").trim().toLowerCase();
}
function inScope(rule, charId) {
  const scope = rule.scope === "char" ? "character" : rule.scope;
  if (scope === "global")
    return true;
  const wanted = bareCharKey(charId);
  if (!wanted)
    return false;
  const own = bareCharKey(rule.charId);
  return Boolean(own) && own === wanted;
}
function activeItems(list, charId) {
  return (list || []).filter((item) => item.enabled && inScope(item, charId));
}
function applyReplacements(text, ctx) {
  const settings = ctx.settings;
  if (settings.replacementsEnabled === false)
    return text;
  const all = activeItems(ctx.replacements, ctx.charId);
  if (all.length === 0)
    return text;
  const original = String(text ?? "");
  let segments = [{ text: original, protected: false }];
  const firedParents = new Set;
  const byPriority = (a, b) => (b.priority || 0) - (a.priority || 0);
  const apply = (rule) => {
    const next = replaceOriginalSegments(segments, rule, settings);
    segments = next.segments;
    return next.count > 0;
  };
  for (const parent of all.filter((rule) => !rule.parentId).sort(byPriority)) {
    if (triggerMatches(original, parent, true) && apply(parent))
      firedParents.add(parent.id);
  }
  const claimedKeywords = new Set;
  for (const child of all.filter((rule) => rule.parentId).sort(byPriority)) {
    if ((child.matchMode || "OR") === "CHILD") {
      if (!child.parentId || !firedParents.has(child.parentId))
        continue;
      if (!replacementConditionsMatch(original, child))
        continue;
      const keywords = triggerKeywords(child).map((word) => word.toLowerCase());
      if (keywords.some((word) => claimedKeywords.has(word)))
        continue;
      if (apply(child))
        keywords.forEach((word) => claimedKeywords.add(word));
    } else if (triggerMatches(original, child, true)) {
      apply(child);
    }
  }
  return cleanPrompt(segments.map((part) => part.text).join(""));
}
function literalTokenRegex(token) {
  const body = escRegex(token);
  const left = /^\w/.test(token) ? "\\b" : "";
  const right = /\w$/.test(token) ? "\\b" : "";
  return new RegExp(`${left}${body}${right}`, "gi");
}
function applyFiltersToPrompt(prompt, negative, ctx) {
  const rules = activeItems(ctx.filters, ctx.charId);
  if (rules.length === 0)
    return { prompt, negative };
  let p = String(prompt ?? "");
  let n = String(negative ?? "");
  const combined = `${p} ${n}`;
  for (const rule of rules) {
    if (!triggerMatches(combined, rule, false))
      continue;
    const target = rule.target || "positive";
    const action = rule.action || "remove";
    if (action === "remove") {
      const pattern = String(rule.actionText ?? "").trim();
      if (!pattern)
        continue;
      for (const token of pattern.split(",").map((part) => part.trim()).filter(Boolean)) {
        const regex = literalTokenRegex(token);
        if (target === "positive" || target === "both")
          p = p.replace(regex, "");
        if (target === "negative" || target === "both")
          n = n.replace(regex, "");
      }
    } else if (action === "append") {
      const appendText = String(rule.actionText ?? "").trim();
      if (!appendText)
        continue;
      if (target === "positive" || target === "both")
        p = joinPrompt(p, appendText);
      if (target === "negative" || target === "both")
        n = joinPrompt(n, appendText);
    } else if (action === "replace") {
      const find = String(rule.findText ?? "").trim();
      const replaceWith = String(rule.actionText ?? "").trim();
      if (!find)
        continue;
      const regex = literalTokenRegex(find);
      if (target === "positive" || target === "both")
        p = p.replace(regex, replaceWith);
      if (target === "negative" || target === "both")
        n = n.replace(regex, replaceWith);
    }
  }
  return { prompt: cleanPrompt(p), negative: cleanPrompt(n) };
}
function applyDoubleCleaner(text, settings) {
  const config = settings.doubleCleaner;
  if (!config || config.mode === "none")
    return text;
  const tokens = String(text ?? "").split(",").map((token) => token.trim()).filter(Boolean);
  if (tokens.length <= 1)
    return text;
  if (config.mode === "all") {
    const seen = new Set;
    const unique = [];
    for (const token of tokens) {
      const key = token.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(token);
      }
    }
    return unique.join(", ");
  }
  const watchList = new Set(String(config.tags ?? "").split(",").map((token) => token.trim().toLowerCase()).filter(Boolean));
  if (watchList.size === 0)
    return text;
  const seenWatched = new Set;
  const result = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (watchList.has(key)) {
      if (!seenWatched.has(key)) {
        seenWatched.add(key);
        result.push(token);
      }
    } else {
      result.push(token);
    }
  }
  return result.join(", ");
}
function applyDuplicateLoraCleaner(text, settings) {
  if (settings.loraCleaner === false)
    return text;
  const seen = new Set;
  return String(text ?? "").replace(/<lora\s*:\s*([^:>]+)\s*:\s*([^>]+)>/gi, (full, name, weight) => {
    const key = `${String(name).trim().toLowerCase()}:${String(weight).trim().toLowerCase()}`;
    if (seen.has(key))
      return "";
    seen.add(key);
    return full;
  });
}
function processPrompt(prompt, negative, ctx) {
  const settings = ctx.settings;
  let p = String(prompt ?? "");
  let n = String(negative ?? "");
  const lead = joinPrefixStack([ctx.presetPrefix, ctx.globalPrefix, ctx.charPrefix]);
  if (lead)
    p = joinRaw(lead, p);
  if (settings.invertProcessingOrder) {
    const filtered = applyFiltersToPrompt(p, n, ctx);
    p = applyReplacements(filtered.prompt, ctx);
    n = filtered.negative;
  } else {
    p = applyReplacements(p, ctx);
    const filtered = applyFiltersToPrompt(p, n, ctx);
    p = filtered.prompt;
    n = filtered.negative;
  }
  p = applyDuplicateLoraCleaner(p, settings);
  n = applyDuplicateLoraCleaner(n, settings);
  p = applyDoubleCleaner(p, settings);
  n = applyDoubleCleaner(n, settings);
  return { prompt: p, negative: n };
}

// src/identity.ts
function groupKey(groupId) {
  return `group_${groupId}`;
}
function avatarKey(avatar) {
  return `avatar_${avatar}`;
}
function idKey(characterId) {
  return `id_${characterId}`;
}
function bareCharacterKey(value) {
  return String(value ?? "").replace(/^avatar_/i, "").replace(/^id_/i, "").replace(/^group_/i, "").replace(/\.(png|jpe?g|webp|json)$/i, "").trim().toLowerCase();
}
function pickAvatarName(value) {
  const raw = String(value ?? "").trim();
  if (!raw)
    return null;
  const clean = raw.split(/[?#]/)[0];
  const segment = clean.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (!segment)
    return null;
  return /\.[a-z0-9]{2,5}$/i.test(segment) ? segment : `${segment}.png`;
}
function characterKeyCandidates(source) {
  const keys = [];
  if (source.groupId) {
    keys.push(groupKey(source.groupId));
    return keys;
  }
  if (source.characterId)
    keys.push(idKey(source.characterId), source.characterId);
  const avatar = pickAvatarName(source.avatarUrl);
  if (avatar)
    keys.push(avatarKey(avatar), avatar);
  const name = String(source.characterName ?? "").trim();
  if (name)
    keys.push(name);
  return [...new Set(keys)];
}
function pickByKeys(map, candidates) {
  if (!map)
    return;
  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(map, key))
      return map[key];
  }
  return;
}

// src/standalone.ts
var IMAGE_LIMIT_MIN = 1;
function clampImageCount(value) {
  const number = Math.floor(Number(value) || IMAGE_LIMIT_MIN);
  return Math.max(IMAGE_LIMIT_MIN, number);
}

// src/presets.ts
function newPresetId() {
  return `ik_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
function createPreset(name, injection) {
  return {
    id: newPresetId(),
    name: String(name).trim(),
    prompt: injection.prompt,
    regex: injection.regex,
    position: injection.position,
    depth: injection.depth
  };
}
function savePreset(settings, name) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed)
    return { settings, preset: null };
  const preset = createPreset(trimmed, settings.promptInjection);
  return {
    settings: { ...settings, presets: [...settings.presets, preset], activePresetId: preset.id },
    preset
  };
}
function loadPreset(settings, presetId) {
  if (!presetId) {
    return {
      ...settings,
      activePresetId: "",
      promptInjection: {
        ...settings.promptInjection,
        prompt: DEFAULT_PROMPT,
        position: "deep_system",
        depth: 0
      }
    };
  }
  const preset = settings.presets.find((entry) => entry.id === presetId);
  if (!preset)
    return settings;
  return {
    ...settings,
    activePresetId: presetId,
    promptInjection: {
      ...settings.promptInjection,
      prompt: preset.prompt,
      regex: preset.regex,
      position: preset.position,
      depth: preset.depth
    }
  };
}
function deletePreset(settings, presetId) {
  if (!presetId)
    return settings;
  const presets = settings.presets.filter((entry) => entry.id !== presetId);
  const wasActive = settings.activePresetId === presetId;
  return {
    ...settings,
    presets,
    ...wasActive ? loadPreset({ ...settings, presets }, "") : {}
  };
}
function newPrefixPresetId() {
  return `pfx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
function ensurePrefixSettings(value) {
  const raw = value ?? {};
  const presets = Array.isArray(raw.presets) ? raw.presets.filter((entry) => Boolean(entry) && typeof entry === "object") : [];
  return {
    presets,
    activePresetId: typeof raw.activePresetId === "string" ? raw.activePresetId : "",
    positive: typeof raw.positive === "string" ? raw.positive : "",
    negative: typeof raw.negative === "string" ? raw.negative : ""
  };
}
function activePrefixes(prefixes) {
  const safe = ensurePrefixSettings(prefixes);
  const positive = safe.positive.trim();
  const negative = safe.negative.trim();
  if (positive || negative)
    return { positive, negative };
  const active = safe.presets.find((entry) => entry.id === safe.activePresetId);
  return { positive: String(active?.positive ?? "").trim(), negative: String(active?.negative ?? "").trim() };
}
function savePrefixPreset(settings, name, pair) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed)
    return { settings, preset: null };
  const live = pair ?? activePrefixes(settings.prefixes);
  const preset = {
    id: newPrefixPresetId(),
    name: trimmed,
    positive: String(live.positive ?? "").trim(),
    negative: String(live.negative ?? "").trim()
  };
  const prefixes = ensurePrefixSettings(settings.prefixes);
  return {
    settings: {
      ...settings,
      prefixes: { ...prefixes, presets: [...prefixes.presets, preset], activePresetId: preset.id }
    },
    preset
  };
}
function updatePrefixPreset(settings, presetId, pair) {
  const prefixes = ensurePrefixSettings(settings.prefixes);
  if (!presetId || !prefixes.presets.some((entry) => entry.id === presetId))
    return settings;
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      presets: prefixes.presets.map((entry) => entry.id === presetId ? { ...entry, positive: String(pair.positive ?? "").trim(), negative: String(pair.negative ?? "").trim() } : entry)
    }
  };
}
function applyPrefixPreset(settings, presetId) {
  const prefixes = ensurePrefixSettings(settings.prefixes);
  if (!presetId) {
    return { ...settings, prefixes: { ...prefixes, activePresetId: "", positive: "", negative: "" } };
  }
  const preset = prefixes.presets.find((entry) => entry.id === presetId);
  if (!preset)
    return settings;
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      activePresetId: preset.id,
      positive: String(preset.positive ?? "").trim(),
      negative: String(preset.negative ?? "").trim()
    }
  };
}
function deletePrefixPreset(settings, presetId) {
  const prefixes = ensurePrefixSettings(settings.prefixes);
  if (!presetId)
    return settings;
  return {
    ...settings,
    prefixes: {
      ...prefixes,
      presets: prefixes.presets.filter((entry) => entry.id !== presetId),
      activePresetId: prefixes.activePresetId === presetId ? "" : prefixes.activePresetId
    }
  };
}

// src/zoom.ts
var ZOOM_STEP = 2.5;
var ZOOM_MIN = 1;
var ZOOM_MAX = 6;
var ZOOM_FIT = { scale: 1, nx: 0, ny: 0 };
function clampScale(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed))
    return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, parsed));
}
function maxOffset(scale) {
  const s = clampScale(scale);
  return Math.max(0, 1 - 1 / s);
}
function clampZoom(state) {
  const scale = clampScale(state?.scale);
  if (scale <= 1)
    return { ...ZOOM_FIT };
  const limit = maxOffset(scale);
  const nx = Math.min(limit, Math.max(0, Number(state?.nx) || 0));
  const ny = Math.min(limit, Math.max(0, Number(state?.ny) || 0));
  return { scale, nx, ny };
}
function zoomAtPoint(state, px, py, width, height, targetScale = ZOOM_STEP) {
  const from = clampZoom(state);
  const scale = clampScale(targetScale);
  const w = Number(width) > 0 ? Number(width) : 0;
  const h = Number(height) > 0 ? Number(height) : 0;
  if (!w || !h || scale === from.scale)
    return from;
  const fx = Math.min(1, Math.max(0, Number(px) / w || 0));
  const fy = Math.min(1, Math.max(0, Number(py) / h || 0));
  const nx = from.nx + fx * (1 / from.scale - 1 / scale);
  const ny = from.ny + fy * (1 / from.scale - 1 / scale);
  return clampZoom({ scale, nx, ny });
}
function panBy(state, dx, dy, width, height) {
  const from = clampZoom(state);
  if (from.scale <= 1)
    return from;
  const w = Number(width) > 0 ? Number(width) : 1;
  const h = Number(height) > 0 ? Number(height) : 1;
  const nx = from.nx - Number(dx || 0) / (w * from.scale);
  const ny = from.ny - Number(dy || 0) / (h * from.scale);
  return clampZoom({ scale: from.scale, nx, ny });
}
function stepZoom(state, direction) {
  const from = clampZoom(state);
  if (direction === 0)
    return { ...ZOOM_FIT };
  const scale = clampScale(Number((from.scale + direction * 0.5).toFixed(2)));
  if (scale <= 1)
    return { ...ZOOM_FIT };
  const centreX = from.nx + 0.5 / from.scale;
  const centreY = from.ny + 0.5 / from.scale;
  return clampZoom({ scale, nx: centreX - 0.5 / scale, ny: centreY - 0.5 / scale });
}
function zoomTransform(state, width, height) {
  const { scale, nx, ny } = clampZoom(state);
  if (scale <= 1)
    return { translateX: 0, translateY: 0, scale: 1, css: "" };
  const w = Number(width) > 0 ? Number(width) : 0;
  const h = Number(height) > 0 ? Number(height) : 0;
  const translateX = Math.round(-nx * w * scale);
  const translateY = Math.round(-ny * h * scale);
  return {
    translateX,
    translateY,
    scale,
    css: `translate(${translateX}px, ${translateY}px) scale(${scale})`
  };
}
function parseZoom(raw) {
  if (!raw)
    return { ...ZOOM_FIT };
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.scale !== "number")
      return { ...ZOOM_FIT };
    if (typeof parsed.nx !== "number" || typeof parsed.ny !== "number")
      return { ...ZOOM_FIT };
    return clampZoom({ scale: parsed.scale, nx: parsed.nx, ny: parsed.ny });
  } catch {
    return { ...ZOOM_FIT };
  }
}
function isZoomed(state) {
  return clampZoom(state).scale > 1;
}
function zoomLabel(state) {
  const { scale } = clampZoom(state);
  if (scale <= 1)
    return "fit";
  return `${Number(scale.toFixed(1))}×`;
}

// src/image-stage.ts
function nextSlideshowIndex(current, count) {
  if (count <= 0)
    return null;
  if (current > 0)
    return current - 1;
  return null;
}
function hasNewArrival(seenCount, count) {
  return count > seenCount;
}
function createStage(host, options) {
  const { createEl: el, createButton: button } = options;
  let index = 0;
  let current = null;
  let readerPinned = false;
  let zoom = options.restoreZoom?.() ?? true ? options.getZoom?.() ?? { ...ZOOM_FIT } : { ...ZOOM_FIT };
  let slideshow = false;
  let timer = null;
  let lastSeenCount = 0;
  let resizeCleanup = null;
  let destroyed = false;
  function entries() {
    return options.getEntries() ?? [];
  }
  function stopTimer() {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  }
  function schedule() {
    stopTimer();
    if (!slideshow || destroyed)
      return;
    const list = entries();
    const hasNext = nextSlideshowIndex(index, list.length) !== null;
    const waitMs = Math.max(1, Number(options.getCooldown()) || 5) * 1000;
    if (hasNext) {
      timer = window.setTimeout(() => {
        if (!slideshow || destroyed)
          return;
        const next = nextSlideshowIndex(index, entries().length);
        if (next !== null)
          index = next;
        render();
        schedule();
      }, waitMs);
      return;
    }
    timer = window.setTimeout(() => {
      if (!slideshow || destroyed)
        return;
      const now = entries();
      if (hasNewArrival(lastSeenCount, now.length)) {
        lastSeenCount = now.length;
        index = 0;
        render();
      }
      schedule();
    }, 1000);
  }
  function toggleSlideshow() {
    slideshow = !slideshow;
    lastSeenCount = entries().length;
    if (slideshow) {
      const list = entries();
      if (list.length)
        index = 0;
      render();
      schedule();
    } else {
      stopTimer();
      render();
    }
  }
  function applyZoom(img) {
    const width = img.clientWidth || img.naturalWidth;
    const height = img.clientHeight || img.naturalHeight;
    const out = zoomTransform(zoom, width, height);
    img.style.transform = out.css;
    const stage = img.parentElement;
    if (stage) {
      stage.classList.toggle("zoomed", out.scale > 1);
      const badge = stage.querySelector(".iav-zoom-badge");
      if (badge)
        badge.textContent = zoomLabel(zoom);
    }
  }
  function refitStage(img) {
    const stage = img.parentElement;
    if (!stage)
      return;
    if (zoom.scale > 1) {
      stage.style.width = "";
      stage.style.height = "";
      return;
    }
    const box = stage.parentElement?.getBoundingClientRect();
    if (!box || !box.width || !box.height || !img.naturalWidth || !img.naturalHeight)
      return;
    const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
    stage.style.width = `${Math.max(1, Math.round(img.naturalWidth * scale))}px`;
    stage.style.height = `${Math.max(1, Math.round(img.naturalHeight * scale))}px`;
  }
  function commitZoom(next, img) {
    zoom = next;
    if (img) {
      refitStage(img);
      applyZoom(img);
    }
    options.setZoom?.(zoom);
  }
  function wireStage(stage, img) {
    let pointer = null;
    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0)
        return;
      if (event.target.closest("button"))
        return;
      pointer = { x: event.clientX, y: event.clientY, start: { ...zoom }, moved: false };
      stage.classList.toggle("panning", isZoomed(zoom));
      try {
        img.setPointerCapture(event.pointerId);
      } catch {}
      event.preventDefault();
    });
    img.addEventListener("pointermove", (event) => {
      if (!pointer)
        return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (Math.abs(dx) + Math.abs(dy) > 4)
        pointer.moved = true;
      if (!pointer.moved || !isZoomed(zoom))
        return;
      const width = img.clientWidth || img.naturalWidth || 1;
      const height = img.clientHeight || img.naturalHeight || 1;
      zoom = panBy(pointer.start, dx, dy, width, height);
      applyZoom(img);
    });
    const end = (event) => {
      const active = pointer;
      pointer = null;
      stage.classList.remove("panning");
      try {
        img.releasePointerCapture(event.pointerId);
      } catch {}
      if (!active || active.moved || event.type === "pointercancel") {
        if (active?.moved)
          options.setZoom?.(zoom);
        return;
      }
      const width = img.clientWidth || img.naturalWidth || 0;
      const height = img.clientHeight || img.naturalHeight || 0;
      const next = isZoomed(zoom) ? { ...ZOOM_FIT } : zoomAtPoint(zoom, event.clientX - img.getBoundingClientRect().left, event.clientY - img.getBoundingClientRect().top, width, height, Math.max(ZOOM_STEP, zoom.scale));
      commitZoom(next, img);
    };
    img.addEventListener("pointerup", end);
    img.addEventListener("pointercancel", end);
  }
  function copyPrompt(text, node) {
    (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"))).catch(() => {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } catch {}
      area.remove();
    });
    node.textContent = "✓";
    window.setTimeout(() => {
      node.textContent = "⧉";
    }, 1200);
  }
  function goTo(at) {
    const list = entries();
    if (list.length === 0)
      return;
    index = Math.min(Math.max(0, at), list.length - 1);
    current = list[index] ?? null;
    readerPinned = true;
    render();
    schedule();
  }
  function render() {
    if (destroyed)
      return;
    if (resizeCleanup)
      window.removeEventListener("resize", resizeCleanup);
    resizeCleanup = null;
    const list = entries();
    current = list[Math.min(index, Math.max(0, list.length - 1))] ?? null;
    host.textContent = "";
    host.classList.toggle("iav-pinned", slideshow);
    if (list.length === 0) {
      const stage = el("div", "iav-stage");
      stage.appendChild(el("div", "iav-count", "No images in this chat yet."));
      host.appendChild(stage);
      return;
    }
    index = Math.max(0, Math.min(index, list.length - 1));
    const item = list[index];
    const stage = el("div", "iav-stage");
    const img = el("img", "iav-img");
    img.src = item.url;
    img.alt = item.prompt || "generated image";
    img.style.objectFit = "contain";
    const fitStageToImage = () => {
      if (zoom.scale > 1) {
        stage.style.width = "";
        stage.style.height = "";
        return;
      }
      if (!img.naturalWidth || !img.naturalHeight)
        return;
      const box = stage.parentElement?.getBoundingClientRect();
      if (!box || !box.width || !box.height)
        return;
      const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      stage.style.width = `${w}px`;
      stage.style.height = `${h}px`;
    };
    const syncZoom = () => {
      fitStageToImage();
      applyZoom(img);
    };
    if (img.complete)
      window.requestAnimationFrame(syncZoom);
    else
      img.addEventListener("load", syncZoom, { once: true });
    const onResize = () => applyZoom(img);
    window.addEventListener("resize", onResize);
    resizeCleanup = onResize;
    const badge = button(zoomLabel(zoom), "iav-zoom-badge", "Click the image to zoom where you click, drag to move, click again to fit");
    badge.addEventListener("click", (event) => {
      event.stopPropagation();
      commitZoom({ ...ZOOM_FIT }, img);
    });
    stage.appendChild(img);
    stage.appendChild(badge);
    wireStage(stage, img);
    const older = button("‹", "iav-nav iav-prev", "Older image");
    older.disabled = index >= list.length - 1;
    older.addEventListener("click", () => {
      if (index < list.length - 1)
        goTo(index + 1);
    });
    const newer = button("›", "iav-nav iav-next", "Newer image");
    newer.disabled = index <= 0;
    newer.addEventListener("click", () => {
      if (index > 0)
        goTo(index - 1);
    });
    const play = button(slideshow ? "■" : "▶", `iav-play${slideshow ? " playing" : ""}`, slideshow ? "Stop slideshow" : "Play slideshow");
    play.addEventListener("click", toggleSlideshow);
    stage.append(older, newer, play);
    const foot = el("div", "iav-foot");
    const zoomOut = button("−", "", "Zoom out");
    zoomOut.addEventListener("click", () => commitZoom(stepZoom(zoom, -1), img));
    const zoomFit = button(zoomLabel(zoom), "", "Reset zoom to fit");
    zoomFit.addEventListener("click", () => commitZoom({ ...ZOOM_FIT }, img));
    const zoomIn = button("+", "", "Zoom in");
    zoomIn.addEventListener("click", () => commitZoom(stepZoom(zoom, 1), img));
    const open = button("↗", "", "Open original");
    open.addEventListener("click", () => window.open(item.url, "_blank"));
    const copy = button("⧉", "", "Copy prompt");
    copy.addEventListener("click", () => copyPrompt(item.prompt ?? "", copy));
    const prompt = el("span", "iav-count", (item.prompt ?? "").slice(0, 90) || "no prompt stored");
    prompt.title = item.prompt ?? "";
    foot.append(zoomOut, zoomFit, zoomIn, open, copy, prompt);
    host.append(stage, foot);
  }
  const api = {
    show(at) {
      index = Math.max(0, at);
      readerPinned = true;
      current = entries()[index] ?? null;
      lastSeenCount = entries().length;
      render();
    },
    refresh() {
      const list = entries();
      if (list.length === 0) {
        render();
        return;
      }
      if (readerPinned) {
        const wanted = current?.id ?? current?.url ?? "";
        const found = wanted ? list.findIndex((entry) => (entry.id ?? entry.url) === wanted) : -1;
        index = found >= 0 ? found : Math.min(Math.max(0, index), list.length - 1);
        lastSeenCount = list.length;
        render();
        return;
      }
      if (slideshow && hasNewArrival(lastSeenCount, list.length)) {
        lastSeenCount = list.length;
        index = 0;
      }
      index = Math.min(index, list.length - 1);
      render();
    },
    index: () => index,
    playing: () => slideshow,
    toggleSlideshow,
    current: () => entries()[index] ?? null,
    unpin() {
      readerPinned = false;
      lastSeenCount = entries().length;
    },
    destroy() {
      destroyed = true;
      stopTimer();
      if (resizeCleanup)
        window.removeEventListener("resize", resizeCleanup);
      resizeCleanup = null;
      host.textContent = "";
    }
  };
  render();
  return api;
}
function stageCounter(index, count) {
  if (!count)
    return "waiting for an image";
  return `${Math.min(index + 1, count)} / ${count}`;
}

// src/viewer.ts
var MIN_W = 360;
var MIN_H = 300;
var DEFAULT_W_RATIO = 0.7;
var DEFAULT_H_RATIO = 0.86;
var DEFAULT_MAX_W = 1180;
var DEFAULT_MAX_H = 820;
function defaultViewerSize(viewport, drawerWidth = 0) {
  const usableWidth = Math.max(320, viewport.width - Math.max(0, drawerWidth));
  return {
    width: Math.max(MIN_W, Math.min(DEFAULT_MAX_W, Math.round(usableWidth * DEFAULT_W_RATIO))),
    height: Math.max(MIN_H, Math.min(DEFAULT_MAX_H, Math.round(viewport.height * DEFAULT_H_RATIO)))
  };
}
var STYLE = `
.iav-root {
  position: relative; display: flex; flex-direction: column;
  width: 100%; height: 100%; min-height: 0;
  background: #0b0b0b; color: #e8e8e8; overflow: hidden;
  border-radius: 10px; box-sizing: border-box;
}
.iav-head {
  display: flex; align-items: center; gap: 8px; padding: 7px 10px;
  background: linear-gradient(90deg, #1b1410, #12100d);
  border-bottom: 1px solid rgba(255,255,255,.1); flex: 0 0 auto;
  opacity: 0; transition: opacity .18s;
}
.iav-root:hover .iav-head, .iav-root.iav-pinned .iav-head { opacity: 1; }
.iav-title { flex: 1; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iav-count { font-size: 10px; color: #a7a7a7; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iav-head button {
  background: #2a1d14; border: 1px solid #6d4c2a; color: #f0d3ac;
  border-radius: 6px; padding: 3px 8px; font-size: 11px; cursor: pointer;
}
.iav-head button:hover { background: #3a2718; }

/* Stage: black surround + contain, so wide art is letterboxed, never stretched.
   The stage takes the PICTURE's aspect ratio (set from JS as an inline
   aspect-ratio), capped by the box, so a portrait image does not sit in a
   landscape frame with black bars on both sides. The buttons live on the
   stage, so they end up on the picture's own band. */
.iav-stage {
  position: relative;
  /* JS sets an explicit width/height for the contained picture, so the stage is
     exactly the image's shape and nothing is wasted around it. flex must not
     grow it: 0 0 auto keeps the JS size, or the picture sits in a taller box. */
  flex: 0 0 auto;
  align-self: center;
  margin: auto;
  max-width: 100%;
  max-height: 100%;
  display: flex; align-items: center; justify-content: center;
  background: #000; overflow: hidden;
}
/* While zoomed the crop is arbitrary, so the stage returns to the full box.
   The inline width/height JS sets while fitted need !important to be beaten. */
.iav-stage.zoomed { flex: 1 1 auto; width: 100% !important; height: auto !important; align-self: stretch; aspect-ratio: auto; }
.iav-img {
  max-width: 100%; max-height: 100%; width: auto; height: auto;
  object-fit: contain; display: block; cursor: zoom-in;
  transform-origin: 0 0; user-select: none; -webkit-user-drag: none;
  touch-action: none;
}
.iav-stage.zoomed .iav-img { cursor: grab; }
.iav-stage.panning .iav-img { cursor: grabbing; }
.iav-nav {
  position: absolute; top: 50%; transform: translateY(-50%);
  width: 34px; height: 54px; display: flex; align-items: center; justify-content: center;
  background: rgba(20,16,12,.72); border: 1px solid rgba(255,255,255,.16);
  color: #f0d3ac; font-size: 22px; line-height: 1; cursor: pointer;
  border-radius: 8px; opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-nav { opacity: 1; }
.iav-nav:disabled { opacity: .18; cursor: default; }
.iav-prev { left: 8px; }
.iav-next { right: 8px; }
.iav-play {
  position: absolute; right: 8px; bottom: 8px;
  width: 34px; height: 34px; border-radius: 50%; cursor: pointer;
  background: rgba(20,16,12,.8); border: 1px solid rgba(255,255,255,.2);
  color: #f0d3ac; font-size: 15px; line-height: 1; opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-play, .iav-play.playing { opacity: 1; }
.iav-play.playing { border-color: #b3383a; color: #ff8f8f; }
.iav-zoom-badge {
  position: absolute; left: 8px; bottom: 8px; padding: 2px 8px;
  font-size: 10px; border-radius: 999px; cursor: pointer;
  background: rgba(20,16,12,.8); border: 1px solid rgba(255,255,255,.2); color: #f0d3ac;
  opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-zoom-badge, .iav-stage.zoomed .iav-zoom-badge { opacity: 1; }
.iav-foot {
  display: flex; align-items: center; gap: 6px; padding: 5px 8px;
  background: #12100d; border-top: 1px solid rgba(255,255,255,.1); flex: 0 0 auto;
  min-height: 26px;
}
.iav-foot button {
  background: #241a12; border: 1px solid #4e3823; color: #e9d3b3;
  border-radius: 5px; padding: 1px 7px; font-size: 11px; cursor: pointer;
}
.iav-foot button:hover { background: #35251a; }
.iav-root.details-hidden .iav-foot { display: none; }
.iav-grip {
  position: absolute; right: 0; bottom: 0; width: 16px; height: 16px;
  cursor: nwse-resize; z-index: 5;
  background: linear-gradient(135deg, transparent 45%, rgba(240,211,172,.5) 45%, rgba(240,211,172,.5) 55%, transparent 55%);
}
`;
function createViewer(deps) {
  const removeStyle = deps.addStyle(STYLE);
  let widget = null;
  let root = null;
  let stage = null;
  let size = { w: DEFAULT_MAX_W, h: DEFAULT_MAX_H };
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls)
      node.className = cls;
    if (text !== undefined)
      node.textContent = text;
    return node;
  };
  function button(label, cls, title) {
    const node = el("button", cls, label);
    node.title = title;
    node.type = "button";
    return node;
  }
  function ensureWidget() {
    if (widget)
      return;
    const drawer = typeof deps.getDrawerWidth === "function" ? deps.getDrawerWidth() : 0;
    const fitted = defaultViewerSize({ width: window.innerWidth, height: window.innerHeight }, drawer);
    size = { w: fitted.width, h: fitted.height };
    widget = deps.createFloatWidget({
      width: size.w,
      height: size.h,
      initialPosition: {
        x: Math.max(20, Math.round((window.innerWidth - drawer - size.w) / 2)),
        y: Math.max(20, Math.round((window.innerHeight - size.h) / 2))
      },
      snapToEdge: false,
      tooltip: "Image viewer"
    });
    widget.root.style.height = "100%";
    widget.root.style.display = "flex";
    widget.root.style.minHeight = "0";
    root = el("div", "iav-root");
    widget.root.appendChild(root);
  }
  function buildHead() {
    const head = el("div", "iav-head");
    const title = el("span", "iav-title", "Image");
    const count = el("span", "iav-count", "waiting for an image");
    const closeBtn = button("✕", "", "Close viewer");
    closeBtn.addEventListener("click", () => api.close());
    head.append(title, count, closeBtn);
    return head;
  }
  function syncHead() {
    if (!root)
      return;
    const head = root.querySelector(".iav-head");
    if (!head)
      return;
    const list = deps.getEntries() ?? [];
    const at = stage?.index() ?? 0;
    const title = head.querySelector(".iav-title");
    const count = head.querySelector(".iav-count");
    if (title)
      title.textContent = list.length ? `Image ${Math.min(at + 1, list.length)}` : "Image";
    if (count)
      count.textContent = stageCounter(at, list.length);
  }
  function mount() {
    if (!root || stage)
      return;
    const head = buildHead();
    const body = el("div", "iav-body");
    const grip = buildGrip();
    root.append(head, body, grip);
    body.style.cssText = "flex:1 1 auto;min-height:0;display:flex;flex-direction:column;";
    stage = createStage(body, {
      getEntries: () => deps.getEntries() ?? [],
      getCooldown: () => deps.getCooldown(),
      getZoom: () => deps.getZoom?.() ?? { ...ZOOM_FIT },
      restoreZoom: () => true,
      setZoom: (state) => deps.setZoom?.(state),
      onClose: () => api.close(),
      createButton: button,
      createEl: el
    });
    body.addEventListener("click", () => window.setTimeout(syncHead, 0));
    syncHead();
  }
  function buildGrip() {
    const grip = el("div", "iav-grip");
    grip.title = "Drag to resize";
    grip.setAttribute("data-spindle-float-resize-handle", "");
    grip.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startY = event.clientY;
      const startW = size.w;
      const startH = size.h;
      try {
        grip.setPointerCapture(event.pointerId);
      } catch {}
      let pending = { w: startW, h: startH };
      let frame = 0;
      const paint = () => {
        frame = 0;
        try {
          widget.setSize(pending.w, pending.h);
        } catch {}
      };
      const onMove = (move) => {
        pending = {
          w: Math.max(MIN_W, Math.min(window.innerWidth - 40, startW + (move.clientX - startX))),
          h: Math.max(MIN_H, Math.min(window.innerHeight - 40, startH + (move.clientY - startY)))
        };
        if (!frame)
          frame = window.requestAnimationFrame(paint);
      };
      const onUp = () => {
        if (frame)
          window.cancelAnimationFrame(frame);
        frame = 0;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        try {
          grip.releasePointerCapture(event.pointerId);
        } catch {}
        size = pending;
        try {
          widget.setSize(pending.w, pending.h);
        } catch {}
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
    return grip;
  }
  const api = {
    open(at) {
      ensureWidget();
      mount();
      stage?.show(Math.max(0, at));
      syncHead();
      try {
        widget.setVisible(true);
      } catch {}
    },
    close() {
      try {
        widget?.setVisible(false);
      } catch {}
    },
    isOpen() {
      try {
        return Boolean(widget?.isVisible?.());
      } catch {
        return false;
      }
    },
    refresh() {
      if (!widget || !stage)
        return;
      stage.refresh();
      syncHead();
    },
    destroy() {
      stage?.destroy();
      stage = null;
      try {
        widget?.destroy();
      } catch {}
      widget = null;
      root = null;
      removeStyle();
    }
  };
  return api;
}

// src/comfy.ts
var BUILTIN_TOKENS = [
  "prompt",
  "negative",
  "width",
  "height",
  "rotation",
  "steps",
  "cfg",
  "sampler",
  "scheduler",
  "model",
  "vae",
  "seed"
];

// src/sidebar-gallery.ts
function createSidebarGallery(deps) {
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls)
      node.className = cls;
    if (text !== undefined)
      node.textContent = text;
    return node;
  };
  function button(label, cls, title) {
    const node = el("button", cls, label);
    node.title = title;
    node.type = "button";
    return node;
  }
  const root = el("div", "iasg-root");
  const head = el("div", "iasg-head");
  const titleNode = el("span", "iasg-title", "Gallery");
  const countNode = el("span", "iasg-count", "");
  const backBtn = button("‹ Grid", "iasg-btn", "Back to the thumbnails");
  const floatBtn = button("⧉", "iasg-btn", "Open in the floating viewer");
  const closeBtn = button("✕", "iasg-btn", "Close the image");
  const refreshBtn = button("⟳", "iasg-btn", "Re-read this chat's images");
  refreshBtn.addEventListener("click", () => {
    deps.onRequestRefresh?.();
    refreshBtn.classList.add("iasg-spin");
    window.setTimeout(() => refreshBtn.classList.remove("iasg-spin"), 600);
  });
  const autoWrap = el("label", "iasg-auto");
  autoWrap.title = "Auto image generation: when on, every new assistant reply automatically produces its images, in story order. Same switch as the studio's Auto checkbox.";
  const autoBox = el("input");
  autoBox.type = "checkbox";
  autoBox.className = "iasg-auto-box";
  autoBox.checked = Boolean(deps.getAuto?.());
  autoBox.addEventListener("change", () => {
    deps.setAuto?.(autoBox.checked);
    paintHead();
  });
  const autoPill = el("span", "iasg-auto-on", "on");
  autoWrap.append(autoBox, document.createTextNode(" Auto"), autoPill);
  head.append(titleNode, countNode, autoWrap, refreshBtn, backBtn, floatBtn, closeBtn);
  root.appendChild(head);
  const body = el("div", "iasg-body");
  root.appendChild(body);
  let stage = null;
  let showingStage = false;
  function entries() {
    return deps.getEntries() ?? [];
  }
  function paintHead() {
    const list = entries();
    titleNode.textContent = deps.getTitle() || "Gallery";
    countNode.textContent = showingStage ? stageCounter(stage?.index() ?? 0, list.length) : `${list.length} image${list.length === 1 ? "" : "s"}`;
    backBtn.style.display = showingStage ? "" : "none";
    floatBtn.style.display = showingStage ? "" : "none";
    closeBtn.style.display = showingStage ? "" : "none";
    const autoOn = Boolean(deps.getAuto?.());
    if (autoBox.checked !== autoOn)
      autoBox.checked = autoOn;
    autoPill.style.display = autoOn ? "" : "none";
  }
  function paintGrid() {
    showingStage = false;
    stage?.destroy();
    stage = null;
    body.textContent = "";
    body.classList.remove("iasg-stage-body");
    body.classList.add("iasg-grid");
    const list = entries();
    if (!list.length) {
      body.appendChild(el("div", "iai-hint", "No images in this chat yet. Generate one to see it here."));
      paintHead();
      return;
    }
    list.forEach((entry, at) => {
      const figure = el("figure", "iai-studio-cell");
      const img = el("img", "iai-thumb");
      img.src = entry.url;
      img.loading = "lazy";
      img.alt = entry.prompt || "generated image";
      img.addEventListener("click", () => api.show(at));
      const caption = el("figcaption");
      const del = button("✕", "iai-btn danger", "Delete image");
      del.addEventListener("click", (event) => {
        event.stopPropagation();
        deps.onDelete?.(entry.url);
      });
      caption.append(del);
      figure.append(img, caption);
      body.appendChild(figure);
    });
    paintHead();
  }
  function paintStage(at) {
    showingStage = true;
    body.textContent = "";
    body.classList.remove("iasg-grid");
    body.classList.add("iasg-stage-body");
    stage = createStage(body, {
      getEntries: entries,
      getCooldown: () => deps.getCooldown(),
      getZoom: () => deps.getZoom?.() ?? { ...ZOOM_FIT },
      restoreZoom: () => false,
      setZoom: (state) => deps.setZoom?.(state),
      onClose: () => deps.onClose(),
      createButton: button,
      createEl: el
    });
    stage.show(at);
    paintHead();
    body.addEventListener("click", () => window.setTimeout(paintHead, 0));
  }
  backBtn.addEventListener("click", () => paintGrid());
  closeBtn.addEventListener("click", () => paintGrid());
  floatBtn.addEventListener("click", () => {
    const at = stage?.index() ?? 0;
    deps.onOpenFloat?.(at);
  });
  const api = {
    root,
    show(at) {
      paintStage(at);
    },
    showGrid() {
      paintGrid();
    },
    refresh() {
      if (!showingStage) {
        paintGrid();
        return;
      }
      stage?.refresh();
      paintHead();
    },
    activate() {
      paintGrid();
    },
    destroy() {
      stage?.destroy();
      stage = null;
      showingStage = false;
      root.remove();
    }
  };
  paintGrid();
  return api;
}

// src/ai-editor.ts
var AI_EDITOR_MODES = {
  tags: { label: "Tags only", fields: ["replacement"] },
  caption: { label: "Caption only", fields: ["caption"] },
  krea2: { label: "Krea 2 only", fields: ["krea2"] },
  all: { label: "Tags + Caption + Krea 2", fields: ["replacement", "caption", "krea2"] }
};
var AI_EDITOR_FIELD_KEYS = {
  replacement: "tags",
  caption: "caption",
  krea2: "krea2"
};
var AI_EDITOR_GROUP_MODES = ["OR", "AND", "XOR", "NOR", "CHILD"];
var AI_EDITOR_PARENT_KEYS = [
  "parent",
  "parentName",
  "parent_name",
  "parentId",
  "parent_id",
  "parentFilter",
  "parent_filter"
];
var aiEditorMode = (value) => AI_EDITOR_MODES[value] ? value : "all";
var aiEditorKey = (value) => String(value ?? "").trim().toLowerCase();
function aiEditorCharacterRules(replacements, charId, includeChildren = false) {
  if (!charId)
    return [];
  const wanted = bareKey(charId);
  const own = (replacements ?? []).filter((rule) => {
    const scope = String(rule.scope ?? "");
    if (scope !== "char" && scope !== "character")
      return false;
    if (rule.enabled === false)
      return false;
    const char = String(rule.charId ?? "");
    return Boolean(char) && bareKey(char) === wanted;
  });
  const parents = own.filter((rule) => !rule.parentId);
  if (!includeChildren)
    return parents;
  const parentIds = new Set(parents.map((rule) => rule.id));
  return parents.concat(own.filter((rule) => rule.parentId && parentIds.has(rule.parentId)));
}
function bareKey(value) {
  return String(value ?? "").replace(/^avatar_/i, "").replace(/^id_/i, "").trim().toLowerCase();
}
function parseAiEditorFlags(text) {
  const raw = String(text ?? "");
  const out = {
    remove: new Set,
    create: new Set,
    createAll: false,
    createRequested: /(?:^|\s)--create(?:\s|$)/i.test(raw)
  };
  const regex = /--(remove|create)(?:\s+([^\n]*?))?(?=\s--(?:remove|create)\b|\n|$)/gi;
  for (const match of raw.matchAll(regex)) {
    const kind = match[1].toLowerCase();
    if (kind === "create")
      out.createRequested = true;
    for (let name of String(match[2] ?? "").split(",")) {
      name = name.trim().replace(/^[("'\[]+|[)"'\]]+$/g, "").trim().toLowerCase();
      if (!name)
        continue;
      if (kind === "create" && (name === "*" || name === "all"))
        out.createAll = true;
      else if (kind === "create")
        out.create.add(name);
      else
        out.remove.add(name);
    }
  }
  return out;
}
function parseAiEditorJson(raw) {
  const text = String(raw ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const candidates = [text];
  const obj = text.match(/\{[\s\S]*\}/);
  if (obj)
    candidates.push(obj[0]);
  const arr = text.match(/\[[\s\S]*\]/);
  if (arr)
    candidates.push(arr[0]);
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (Array.isArray(value))
        return value;
      const operations = value?.operations;
      if (Array.isArray(operations))
        return operations;
    } catch {}
  }
  return null;
}
function aiEditorText(value) {
  if (Array.isArray(value))
    return value.map((entry) => String(entry).trim()).filter(Boolean).join(", ");
  return typeof value === "string" ? value.trim() : "";
}
function aiEditorGroups(value) {
  if (!Array.isArray(value))
    return null;
  const out = [];
  for (const entry of value) {
    const isObject = entry && typeof entry === "object" && !Array.isArray(entry);
    const record = entry;
    const trigger = aiEditorText(isObject ? record.trigger ?? record.triggers ?? record.words : entry);
    if (!trigger)
      continue;
    let mode = String(isObject && (record.mode ?? record.matchMode ?? record.type) || "OR").trim().toUpperCase().split(/[\s(]/)[0];
    if (!AI_EDITOR_GROUP_MODES.includes(mode))
      mode = "OR";
    out.push({ trigger, matchMode: mode });
  }
  return out;
}
function aiEditorFixGroups(groups, isChild) {
  return groups.map((group, index) => ({
    trigger: group.trigger,
    matchMode: group.matchMode === "CHILD" && (index > 0 || !isChild) ? "OR" : group.matchMode
  }));
}
function aiEditorReplaceMode(value) {
  const key = aiEditorKey(value).replace(/[\s,-]+/g, "_");
  if (key === "first" || key === "first_occurrence")
    return "first";
  if (key === "all" || key === "all_occurrences")
    return "all";
  if (key.startsWith("first_full"))
    return "first_full";
  return "";
}
function normalizeGroups(rule) {
  if (Array.isArray(rule.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups.map((group) => ({ trigger: group.trigger, matchMode: group.matchMode }));
  }
  return rule.trigger ? [{ trigger: rule.trigger, matchMode: rule.matchMode || "OR" }] : [];
}
function aiEditorVisibleRule(rule, mode, ultimate, byId) {
  const out = { id: rule.id, name: rule.name };
  if (ultimate) {
    out.parent = rule.parentId ? byId.get(rule.parentId)?.name || rule.parentId : null;
    out.triggerGroups = normalizeGroups(rule).map((group) => ({
      trigger: group.trigger,
      mode: group.matchMode
    }));
    out.replaceMode = rule.replaceMode || "first";
    out.priority = rule.priority || 0;
    if (rule.replaceMode === "first_full" || rule.shortTag)
      out.shortTag = rule.shortTag || "";
  } else {
    out.triggers = rule.trigger;
  }
  for (const field of AI_EDITOR_MODES[mode].fields) {
    out[AI_EDITOR_FIELD_KEYS[field]] = rule[field] || "";
  }
  return out;
}
function aiEditorPickFields(op, mode, ultimate) {
  const fields = {};
  const groups = ultimate ? aiEditorGroups(op.triggerGroups ?? op.trigger_groups) : null;
  if (groups?.length)
    fields.triggerGroups = groups;
  else {
    const trigger = aiEditorText(op.triggers ?? op.trigger);
    if (trigger)
      fields.trigger = trigger;
  }
  const allowed = AI_EDITOR_MODES[mode].fields;
  const texts = {
    replacement: op.tags ?? op.replacement,
    caption: op.caption,
    krea2: op.krea2
  };
  for (const field of allowed) {
    const value = aiEditorText(texts[field]);
    if (value)
      fields[field] = value;
  }
  if (ultimate) {
    const replaceMode = aiEditorReplaceMode(op.replaceMode ?? op.replace_mode);
    if (replaceMode)
      fields.replaceMode = replaceMode;
    if (op.shortTag !== undefined || op.short_tag !== undefined) {
      fields.shortTag = aiEditorText(op.shortTag ?? op.short_tag);
    }
    const priority = op.priority;
    if (priority !== undefined && priority !== null && priority !== "" && Number.isFinite(Number(priority))) {
      fields.priority = Math.trunc(Number(priority));
    }
    const newName = String(op.newName ?? op.rename ?? "").trim();
    if (newName)
      fields.name = newName;
    if (op.enabled === false)
      fields.enabled = false;
  }
  return fields;
}
function aiEditorParentRef(op, ultimate) {
  if (!ultimate || !op || typeof op !== "object")
    return;
  for (const key of AI_EDITOR_PARENT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(op, key)) {
      const value = op[key];
      return value === null || value === undefined ? "" : String(value).trim();
    }
  }
  return;
}
function buildAiEditorPlan(raw, mode, flags, rules, ultimate = false) {
  const resolvedMode = aiEditorMode(mode);
  const operations = parseAiEditorJson(raw);
  if (!operations)
    return { plan: [], ignored: ["The AI response was not valid JSON."] };
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const nameCount = new Map;
  for (const rule of rules) {
    nameCount.set(aiEditorKey(rule.name), (nameCount.get(aiEditorKey(rule.name)) || 0) + 1);
  }
  const byName = new Map(rules.filter((rule) => nameCount.get(aiEditorKey(rule.name)) === 1).map((rule) => [aiEditorKey(rule.name), rule]));
  const hasChildren = new Set(rules.filter((rule) => rule.parentId).map((rule) => rule.parentId));
  const plan = [];
  const ignored = [];
  const touched = new Set;
  const removed = new Set;
  const creates = [];
  const updates = [];
  for (const op of operations) {
    if (!op || typeof op !== "object")
      continue;
    const action = aiEditorKey(op.action || "update");
    const isCreateAction = action === "create" || action === "add" || action === "new" || action.startsWith("create_") || action.startsWith("add_");
    const target = byId.get(String(op.id ?? "")) || byName.get(aiEditorKey(op.name));
    const label = String(op.name || op.id || "(unnamed)");
    if (action === "remove" || action === "delete") {
      if (!target) {
        ignored.push(`Remove "${label}": replacement not found`);
        continue;
      }
      const parent = target.parentId ? byId.get(target.parentId) : null;
      const allowed = flags.remove.has(aiEditorKey(target.name)) || parent && flags.remove.has(aiEditorKey(parent.name));
      if (!allowed) {
        ignored.push(`Remove "${target.name}": missing --remove ${target.name}`);
        continue;
      }
      if (touched.has(target.id))
        continue;
      touched.add(target.id);
      removed.add(target.id);
      plan.push({ type: "remove", target });
      continue;
    }
    const fields = aiEditorPickFields(op, resolvedMode, ultimate);
    const parentRef = aiEditorParentRef(op, ultimate);
    if (isCreateAction && !target) {
      const name = String(op.name || "").trim();
      if (!name) {
        ignored.push("Create: missing name");
        continue;
      }
      if (creates.some((entry) => aiEditorKey(entry.name) === aiEditorKey(name)))
        continue;
      delete fields.name;
      creates.push({ name, fields, parentRef: parentRef || "" });
      continue;
    }
    if (!target) {
      ignored.push(`Update "${label}": replacement not found (ignored)`);
      continue;
    }
    if (touched.has(target.id))
      continue;
    touched.add(target.id);
    updates.push({ target, fields, parentRef });
  }
  const willBeChild = new Set(updates.filter((entry) => entry.parentRef).map((entry) => entry.target.id));
  const createdNames = new Map;
  const resolveParent = (ref, selfId) => {
    const existing = byId.get(ref) || byName.get(aiEditorKey(ref));
    if (existing) {
      if (existing.id === selfId)
        return { error: "cannot be its own parent" };
      if (existing.parentId || willBeChild.has(existing.id)) {
        return { error: `"${existing.name}" is a child and cannot have children` };
      }
      if (removed.has(existing.id))
        return { error: `"${existing.name}" is being removed` };
      return { id: existing.id, name: existing.name };
    }
    const created = createdNames.get(aiEditorKey(ref));
    if (created)
      return { createName: created.name, name: created.name };
    if (creates.some((entry) => entry.parentRef && aiEditorKey(entry.name) === aiEditorKey(ref))) {
      return { error: `"${ref}" is a child and cannot have children` };
    }
    return { error: `parent "${ref}" not found` };
  };
  const ordered = [...creates.filter((entry) => !entry.parentRef), ...creates.filter((entry) => entry.parentRef)];
  for (const creation of ordered) {
    let parent = null;
    if (creation.parentRef) {
      const resolved = resolveParent(creation.parentRef, null);
      if (resolved.error) {
        ignored.push(`Create "${creation.name}": ${resolved.error}`);
        continue;
      }
      parent = { id: resolved.id, name: resolved.name ?? resolved.createName ?? creation.parentRef, createName: resolved.createName };
    }
    const allowed = ultimate || flags.createAll || flags.createRequested || flags.create.has(aiEditorKey(creation.name)) || parent && flags.create.has(aiEditorKey(parent.name));
    if (!allowed) {
      ignored.push(`Create "${creation.name}": missing --create ${parent ? parent.name : creation.name}`);
      continue;
    }
    if (!creation.fields.krea2 && !creation.fields.replacement && !creation.fields.caption) {
      ignored.push(`Create "${creation.name}": no replacement text`);
      continue;
    }
    if (creation.fields.triggerGroups) {
      creation.fields.triggerGroups = aiEditorFixGroups(creation.fields.triggerGroups, Boolean(parent));
    }
    if (!parent)
      createdNames.set(aiEditorKey(creation.name), creation);
    plan.push({ type: "create", name: creation.name, fields: creation.fields, parent });
  }
  for (const update of updates) {
    const { target, fields } = update;
    let effectiveChild = Boolean(target.parentId);
    if (update.parentRef !== undefined) {
      if (update.parentRef === "") {
        if (target.parentId) {
          fields.parent = null;
          effectiveChild = false;
        }
      } else if (hasChildren.has(target.id)) {
        ignored.push(`Update "${target.name}": has children, so it cannot become a child`);
      } else {
        const parent = resolveParent(update.parentRef, target.id);
        if (parent.error)
          ignored.push(`Update "${target.name}": ${parent.error}`);
        else if (parent.id !== target.parentId) {
          fields.parent = { id: parent.id, name: parent.name };
          effectiveChild = true;
        }
      }
    }
    const current = normalizeGroups(target);
    if (fields.triggerGroups) {
      fields.triggerGroups = aiEditorFixGroups(fields.triggerGroups, effectiveChild);
    } else if (!effectiveChild && current[0]?.matchMode === "CHILD") {
      fields.triggerGroups = aiEditorFixGroups(fields.trigger ? [{ ...current[0], trigger: fields.trigger }, ...current.slice(1)] : current, false);
    }
    if (fields.triggerGroups)
      delete fields.trigger;
    if (fields.triggerGroups && JSON.stringify(fields.triggerGroups) === JSON.stringify(current)) {
      delete fields.triggerGroups;
    }
    if (fields.trigger && fields.trigger === target.trigger)
      delete fields.trigger;
    const textFields = [
      "name",
      "replacement",
      "caption",
      "krea2",
      "replaceMode",
      "shortTag"
    ];
    for (const key of textFields) {
      if (key in fields) {
        const currentValue = target[key] ?? (key === "replaceMode" ? "first" : "");
        if (fields[key] === currentValue)
          delete fields[key];
      }
    }
    if ("priority" in fields && fields.priority === (target.priority || 0))
      delete fields.priority;
    if (!Object.keys(fields).length) {
      ignored.push(`Update "${target.name}": no allowed fields changed`);
      continue;
    }
    plan.push({ type: "update", target, fields });
  }
  return { plan, ignored };
}
function aiEditorAssignFields(rule, fields) {
  if (fields.name)
    rule.name = fields.name;
  if (fields.triggerGroups) {
    rule.triggerGroups = fields.triggerGroups.map((group) => ({ ...group }));
    rule.trigger = fields.triggerGroups[0].trigger;
    rule.matchMode = fields.triggerGroups[0].matchMode;
  } else if (fields.trigger) {
    const groups = normalizeGroups(rule);
    if (groups.length)
      groups[0].trigger = fields.trigger;
    else
      groups.push({ trigger: fields.trigger, matchMode: rule.matchMode || "OR" });
    rule.triggerGroups = groups;
    rule.trigger = fields.trigger;
  }
  if (fields.replacement)
    rule.replacement = fields.replacement;
  if (fields.caption)
    rule.caption = fields.caption;
  if (fields.krea2)
    rule.krea2 = fields.krea2;
  if (fields.replaceMode)
    rule.replaceMode = fields.replaceMode;
  if ("shortTag" in fields)
    rule.shortTag = fields.shortTag;
  if ("priority" in fields)
    rule.priority = fields.priority;
  if (fields.enabled === false)
    rule.enabled = false;
}
function aiEditorSystemPrompt(mode, ultimate) {
  const fieldList = AI_EDITOR_MODES[mode].fields.map((field) => ({
    replacement: '"tags" (danbooru-style comma-separated tags)',
    caption: '"caption" (natural-language description)',
    krea2: '"krea2" (Krea 2 description)'
  })[field]);
  const fieldRule = `Mode: ${AI_EDITOR_MODES[mode].label}. Replacement text fields allowed: ${fieldList.join(", ")}. Any other replacement text field will be discarded.`;
  const textKey = AI_EDITOR_FIELD_KEYS[AI_EDITOR_MODES[mode].fields[0]];
  if (!ultimate) {
    return `You edit image-prompt replacement rules for characters of one roleplay card. Return strict JSON only, with no Markdown or commentary, using this schema:
{"operations":[{"action":"update","id":"existing id","triggers":"comma-separated trigger words","${textKey}":"..."},{"action":"create","name":"New Character","triggers":"...","${textKey}":"..."},{"action":"remove","id":"existing id"}]}
Rules:
- "update" must reference an existing id from the current list. Include only fields you change.
- "triggers" replaces the full trigger list; keep useful existing triggers when adding new ones.
- Use "create" only for characters the user wants added. Use "remove" only when the user explicitly asks.
- Never invent ids.
${fieldRule}`;
  }
  return `You edit image-prompt replacement rules of one roleplay card. A rule finds trigger words in an image prompt and replaces them with its replacement text. Return strict JSON only, with no Markdown or commentary, using this schema:
{"operations":[
 {"action":"update","id":"existing id", "...only the fields you change..."},
 {"action":"create","name":"Erza Scarlet","triggerGroups":[{"trigger":"erza, erza scarlet","mode":"OR"}],"replaceMode":"all","priority":0,"${textKey}":"..."},
 {"action":"create","name":"Erza Heaven's Wheel Armor","parent":"Erza Scarlet","triggerGroups":[{"trigger":"armor","mode":"CHILD"},{"trigger":"swords, blades","mode":"OR"}],"replaceMode":"all","priority":5,"${textKey}":"..."},
 {"action":"remove","id":"existing id"}
]}
Fields:
- "name": name of a new rule. To rename an existing rule use "newName".
- "triggerGroups": ordered list that replaces ALL trigger groups of the rule. Group 1 holds the comma-separated words that get replaced in the prompt. Every additional group is a condition that must also be true for the rule to fire. "mode" per group: "OR" (any word present), "AND" (all words present), "XOR" (exactly one word present), "NOR" (no word present). "CHILD" is allowed only on group 1 of a child rule and means "fire only when the parent rule fired".
- "parent": name or id of a top-level rule (existing, or created in this same response) that makes this rule its child. Children cannot have children. Use "parent": null to turn an existing child into a top-level rule. Operations may appear in any order; a child may be listed far from its parent.
- "replaceMode": "first" (first occurrence), "all" (all occurrences), or "first_full" (first occurrence gets the full text, later ones get "shortTag").
- "shortTag": short text used by "first_full" for repeated occurrences.
- "priority": integer, higher runs first. Among CHILD rules sharing a trigger word, only the highest priority fires.
- "enabled": false disables a rule.
Rules:
- "update" must reference an existing id from the current list. Include only fields you change. Never invent ids.
- All replacement triggers and conditions are checked against the original prompt. Inserted replacement text is protected and cannot trigger or be rewritten by another replacement. CHILD rules also require their parent to have replaced an original match.
- Use "create" only for rules the user wants added. Use "remove" only when the user explicitly asks.
${fieldRule}`;
}
function buildAiEditorUserPrompt(cardName, visible, request, searchBlock = "") {
  return `Card: ${cardName}

Current replacement list:
${visible.length ? JSON.stringify(visible, null, 2) : "No character replacements exist yet."}${searchBlock}

User request:
${request}`;
}
function macroSourceField(field) {
  if (field === "replacement")
    return "replacement";
  if (field === "krea2")
    return "krea2";
  return "caption";
}
function buildMacroList(rules, field) {
  const source = macroSourceField(field);
  const lines = [];
  for (const rule of rules ?? []) {
    const text = String(rule?.[source] ?? "").trim() || String(rule?.replacement ?? "").trim();
    if (text)
      lines.push(text);
  }
  return lines.join(`
`);
}
function applyMacroPrompt(template, values) {
  return String(template ?? "").replace(/\{\{\s*list\s*(?::\s*(caption|replacement|tags|krea2)\s*)?\}\}/gi, (_m, source) => {
    const key = String(source ?? "").toLowerCase();
    if (key === "replacement" || key === "tags")
      return values.listReplacement ?? values.list;
    if (key === "krea2")
      return values.listKrea2 ?? values.list;
    return values.list;
  }).replace(/\{\{\s*card\s*\}\}/gi, values.card);
}
function parseMacroOutput(raw) {
  const out = [];
  const seen = new Set;
  const body = String(raw ?? "").replace(/```[a-z]*\s*/gi, "").replace(/```/g, "");
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[-*\u2022]\s*|\d+[.)]\s+)/, "").trim();
    if (!line)
      continue;
    const match = line.match(/^([^()\n]{1,80}?)\(([\s\S]*)\)\s*,?$/);
    if (!match)
      continue;
    const name = match[1].replace(/^["'`]+|["'`]+$/g, "").trim();
    const inner = match[2].trim();
    if (!name || /[{}[\]]/.test(line))
      continue;
    const key = aiEditorKey(name);
    if (!key || seen.has(key))
      continue;
    seen.add(key);
    out.push({ name, text: `${name}(${inner})` });
  }
  return out;
}
function buildAiEditorPlanFromMacro(raw, preset, rules) {
  const lines = parseMacroOutput(raw);
  const byKey = new Map;
  const leadingName = (text) => {
    const raw = String(text ?? "").trim();
    const paren = raw.match(/^([^()\n|,]{2,80}?)\s*\(/);
    if (paren)
      return paren[1].trim();
    const first = raw.split(",")[0]?.replace(/\(.*$/, "").trim() ?? "";
    return first.length <= 60 ? first : "";
  };
  for (const rule of rules ?? []) {
    const keys = [
      rule.name,
      rule.shortTag,
      rule.trigger,
      leadingName(rule.caption ?? ""),
      leadingName(rule.replacement ?? ""),
      rule.caption
    ].map((value) => aiEditorKey(String(value ?? "").split(",")[0])).filter(Boolean);
    for (const key of keys)
      if (!byKey.has(key))
        byKey.set(key, rule);
  }
  const field = String(preset.field ?? "caption").toLowerCase();
  const replaceMode = String(preset.replaceMode ?? "first_full") || "first_full";
  const plan = [];
  const ignored = [];
  for (const line of lines) {
    const rule = byKey.get(aiEditorKey(line.name));
    if (!rule) {
      ignored.push(`"${line.name}" is not in the list`);
      continue;
    }
    const fields = {};
    if (field === "all") {
      fields.caption = line.text;
      fields.replacement = line.text;
      fields.krea2 = line.text;
    } else if (field === "replacement") {
      fields.replacement = line.text;
    } else if (field === "krea2") {
      fields.krea2 = line.text;
    } else {
      fields.caption = line.text;
    }
    const changed = Object.entries(fields).some(([key, value]) => String(rule[key] ?? "") !== value);
    if (!changed)
      continue;
    fields.replaceMode = replaceMode;
    fields.shortTag = line.name;
    plan.push({ type: "update", target: rule, fields });
  }
  return { plan, ignored };
}
var MACRO_SYSTEM_PROMPT = "You are a careful text editor for anime image-prompt captions. Follow the user’s instructions exactly. " + "Reply with the results only — one entry per line in the requested format, no commentary, no Markdown fences.";

// src/manager-ui.ts
var CSS = `
.iam-root { display: flex; flex-direction: column; gap: 10px; padding: 10px; color: var(--lumiverse-text); font-size: 13px; }
.iam-body { display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 10px; min-height: 380px; }
.iam-side { display: flex; flex-direction: column; gap: 6px; border-right: 1px solid var(--lumiverse-border); padding-right: 8px; overflow-y: auto; }
.iam-main { display: flex; flex-direction: column; gap: 8px; min-width: 0; overflow-y: auto; }
.iam-label { font-size: 10px; letter-spacing: .08em; font-weight: 700; color: var(--lumiverse-text-muted); padding: 6px 2px 2px; }
.iam-item { display: flex; align-items: center; gap: 6px; padding: 5px 7px; border-radius: var(--lumiverse-radius); cursor: pointer; border: 1px solid transparent; }
.iam-item:hover { background: var(--lumiverse-fill); }
.iam-item.active { border-color: var(--lumiverse-primary); color: var(--lumiverse-primary); }
.iam-item > span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iam-item small { font-size: 10px; color: var(--lumiverse-text-muted); }
.iam-card { display: flex; flex-direction: column; gap: 5px; padding: 8px; border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius); background: var(--lumiverse-fill-subtle); }
.iam-card.disabled { opacity: .55; }
.iam-card-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.iam-card-name { flex: 1; font-weight: 600; min-width: 90px; }
.iam-meta { font-size: 11px; color: var(--lumiverse-text-muted); }
.iam-input, .iam-select, .iam-area {
  padding: 5px 8px; color: var(--lumiverse-text); background: var(--lumiverse-fill);
  border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius);
  font-family: inherit; font-size: 12px; min-width: 0;
}
.iam-area { min-height: 90px; resize: vertical; font-family: var(--lumiverse-font-mono); }
.iam-btn { padding: 4px 9px; cursor: pointer; color: var(--lumiverse-text); background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius); font-size: 12px; }
.iam-btn:hover { background: var(--lumiverse-bg-elevated); }
.iam-btn.primary { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
.iam-btn.danger { color: var(--lumiverse-danger); border-color: var(--lumiverse-danger); }
.iam-btn:disabled { opacity: .45; cursor: default; }
.iam-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.iam-hint { font-size: 11px; color: var(--lumiverse-text-muted); line-height: 1.4; }
.iam-ok { color: var(--lumiverse-success); }
.iam-err { color: var(--lumiverse-danger); }
.iam-plan { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow-y: auto; }
.iam-plan-row { padding: 6px 8px; border-left: 3px solid var(--lumiverse-border); background: var(--lumiverse-fill-subtle); font-size: 12px; }
.iam-plan-row.create { border-left-color: var(--lumiverse-success); }
.iam-plan-row.update { border-left-color: var(--lumiverse-warning); }
.iam-plan-row.remove { border-left-color: var(--lumiverse-danger); }
`;
function createManager(deps) {
  const removeStyle = deps.addStyle(CSS);
  const painters = new Set;
  function registerPainter(paint) {
    painters.add(paint);
    return () => {
      painters.delete(paint);
    };
  }
  const offSettings = deps.onSettingsChanged(() => {
    for (const paint of [...painters]) {
      try {
        paint();
      } catch {}
    }
  });
  const isLocal = (rule) => {
    const scope = String(rule.scope ?? "");
    return scope === "char" || scope === "character";
  };
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls)
      node.className = cls;
    if (text !== undefined)
      node.textContent = text;
    return node;
  };
  const button = (label, onClick, cls = "iam-btn") => {
    const node = el("button", cls, label);
    node.addEventListener("click", onClick);
    return node;
  };
  function openGlobal() {
    const modal = deps.showModal({ title: "\uD83D\uDCC1 Global Replacements Manager", width: 880, maxHeight: 640 });
    const root = el("div", "iam-root");
    const closeBar = el("div", "iam-row");
    closeBar.style.justifyContent = "flex-end";
    closeBar.appendChild(button("✕ Close", () => modal.dismiss(), "iam-btn danger"));
    root.appendChild(closeBar);
    const body = el("div", "iam-body");
    const side = el("div", "iam-side");
    const main = el("div", "iam-main");
    body.append(side, main);
    root.appendChild(body);
    modal.root.appendChild(root);
    let activeFolder = null;
    let query = "";
    let managerKind = "replacements";
    function renderSide() {
      side.textContent = "";
      const library = el("div", "iam-item");
      library.append(el("span", undefined, "Character Library"), el("small", undefined, "reusable casts"));
      library.addEventListener("click", () => {
        modal.dismiss();
        openLibrary();
      });
      side.appendChild(library);
      side.appendChild(el("div", "iam-label", "GLOBAL REPLACEMENTS"));
      const all = el("div", `iam-item${activeFolder === null ? " active" : ""}`, "All");
      all.addEventListener("click", () => {
        activeFolder = null;
        renderSide();
        renderCards();
      });
      side.appendChild(all);
      const unfiled = el("div", `iam-item${activeFolder === "" ? " active" : ""}`, "\uD83D\uDCC4 Unfiled");
      unfiled.addEventListener("click", () => {
        activeFolder = "";
        renderSide();
        renderCards();
      });
      side.appendChild(unfiled);
      const folders = deps.getFolders();
      const categories = deps.getCategories();
      const folderCategories = deps.getFolderCategories();
      for (const category of categories) {
        const header = el("div", "iam-label", `\uD83D\uDCDA ${category}`);
        side.appendChild(header);
        for (const folder of folders.filter((entry) => folderCategories[entry] === category)) {
          const node = el("div", `iam-item${activeFolder === folder ? " active" : ""}`);
          node.append(el("span", undefined, `\uD83D\uDCC1 ${folder}`));
          const del = button("✕", () => {
            deps.savePatch({ repFolders: deps.getFolders().filter((entry) => entry !== folder) });
            renderSide();
            renderCards();
          }, "iam-btn danger");
          node.appendChild(del);
          node.addEventListener("click", () => {
            activeFolder = folder;
            renderSide();
            renderCards();
          });
          side.appendChild(node);
        }
      }
      const uncategorised = folders.filter((folder) => !folderCategories[folder] || !categories.includes(folderCategories[folder]));
      if (uncategorised.length) {
        side.appendChild(el("div", "iam-label", "\uD83D\uDCCC Uncategorized"));
        for (const folder of uncategorised) {
          const node = el("div", `iam-item${activeFolder === folder ? " active" : ""}`);
          node.append(el("span", undefined, `\uD83D\uDCC1 ${folder}`));
          const del = button("✕", () => {
            deps.savePatch({ repFolders: deps.getFolders().filter((entry) => entry !== folder) });
            renderSide();
            renderCards();
          }, "iam-btn danger");
          node.appendChild(del);
          node.addEventListener("click", () => {
            activeFolder = folder;
            renderSide();
            renderCards();
          });
          side.appendChild(node);
        }
      }
      const folderInput = el("input", "iam-input");
      folderInput.placeholder = "New folder…";
      const addFolder = button("+", () => {
        const name = folderInput.value.trim();
        if (!name)
          return;
        if (deps.getFolders().includes(name)) {
          deps.toast("warning", "Folder already exists");
          return;
        }
        deps.savePatch({ repFolders: [...deps.getFolders(), name] });
        folderInput.value = "";
        renderSide();
      });
      side.append(folderInput, addFolder);
      const catInput = el("input", "iam-input");
      catInput.placeholder = "New category…";
      const addCat = button("+", () => {
        const name = catInput.value.trim();
        if (!name)
          return;
        if (deps.getCategories().includes(name)) {
          deps.toast("warning", "Category already exists");
          return;
        }
        deps.savePatch({ repCategories: [...deps.getCategories(), name] });
        catInput.value = "";
        renderSide();
      });
      side.append(catInput, addCat);
    }
    function renderCards() {
      main.textContent = "";
      const kinds = el("div", "iam-row");
      for (const kind of ["replacements", "filters"]) {
        const label = kind === "replacements" ? "Replacements" : "Filters";
        const count = kind === "replacements" ? deps.getReplacements().filter((r) => String(r.scope) === "global").length : deps.getFilters().filter((f) => String(f.scope) === "global").length;
        const tab = button(`${label} (${count})`, () => {
          managerKind = kind;
          renderCards();
        }, managerKind === kind ? "iam-btn primary" : "iam-btn");
        kinds.appendChild(tab);
      }
      main.appendChild(kinds);
      const toolbar = el("div", "iam-row");
      const search = el("input", "iam-input");
      search.placeholder = "Search by name or trigger…";
      search.value = query;
      search.style.flex = "1";
      search.addEventListener("input", () => {
        query = search.value;
        renderCards();
        const again = main.querySelector("input");
        again?.focus();
      });
      toolbar.append(search, button("Add new", () => managerKind === "filters" ? addFilter() : addRule(), "iam-btn primary"));
      if (managerKind === "replacements") {
        toolbar.appendChild(button("Bulk import JSON", () => bulkImport()));
      }
      main.appendChild(toolbar);
      if (managerKind === "filters") {
        renderFilterCards();
        return;
      }
      const folders = deps.getFolders();
      const lower = query.toLowerCase();
      const rules = deps.getReplacements().filter((rule) => {
        if (rule.scope !== "global" || rule.parentId)
          return false;
        if (lower && !(rule.name || "").toLowerCase().includes(lower) && !(rule.trigger || "").toLowerCase().includes(lower)) {
          return false;
        }
        if (activeFolder === null)
          return true;
        if (activeFolder === "")
          return !rule.folder;
        return rule.folder === activeFolder;
      });
      if (rules.length === 0) {
        main.appendChild(el("div", "iam-hint", "No replacements found."));
        return;
      }
      for (const rule of rules) {
        const record = rule;
        const card = el("div", `iam-card${rule.enabled === false ? " disabled" : ""}`);
        const top = el("div", "iam-card-top");
        top.appendChild(el("span", "iam-card-name", rule.name || "Unnamed"));
        const folderSelect = el("select", "iam-select");
        const unfiledOpt = el("option");
        unfiledOpt.value = "";
        unfiledOpt.textContent = "Unfiled";
        folderSelect.appendChild(unfiledOpt);
        for (const folder of folders) {
          const opt = el("option");
          opt.value = folder;
          opt.textContent = folder;
          folderSelect.appendChild(opt);
        }
        folderSelect.value = String(record.folder ?? "");
        folderSelect.addEventListener("change", () => updateRule(rule.id, { folder: folderSelect.value }));
        top.appendChild(folderSelect);
        top.appendChild(button(rule.enabled === false ? "⬜" : "✅", () => {
          updateRule(rule.id, { enabled: rule.enabled === false });
          renderCards();
        }));
        top.appendChild(button("\uD83D\uDC64", () => {
          const charId = deps.getCharId();
          if (!charId) {
            deps.toast("warning", "Open a character first");
            return;
          }
          updateRule(rule.id, { scope: "character", charId });
          renderCards();
          renderSide();
        }));
        top.appendChild(button("➕", () => {
          const child = {
            ...JSON.parse(JSON.stringify(rule)),
            id: deps.newId(),
            name: `${rule.name || "Rule"} (child)`,
            parentId: rule.id,
            priority: Number(record.priority ?? 0) - 1
          };
          deps.savePatch({ replacements: [...deps.getReplacements(), child] });
          renderCards();
        }));
        top.appendChild(button("✏️", () => editRule(rule), "iam-btn"));
        top.appendChild(button("\uD83D\uDDD1", () => {
          deps.savePatch({
            replacements: deps.getReplacements().filter((entry) => entry.id !== rule.id && entry.parentId !== rule.id)
          });
          renderCards();
          renderSide();
        }, "iam-btn danger"));
        card.appendChild(top);
        card.appendChild(el("div", "iam-meta", `Find: ${rule.trigger} (${rule.matchMode || "OR"})`));
        if (rule.replacement)
          card.appendChild(el("div", "iam-meta", `Tags: ${String(rule.replacement).slice(0, 140)}`));
        main.appendChild(card);
      }
    }
    function renderFilterCards() {
      const lower = query.toLowerCase();
      const filters = deps.getFilters().filter((rule) => {
        if (String(rule.scope) !== "global")
          return false;
        if (lower && !(rule.name || "").toLowerCase().includes(lower) && !(rule.trigger || "").toLowerCase().includes(lower)) {
          return false;
        }
        return true;
      });
      if (!filters.length) {
        main.appendChild(el("div", "iam-hint", "No global filters."));
        return;
      }
      for (const rule of filters) {
        const card = el("div", `iam-card${rule.enabled === false ? " disabled" : ""}`);
        const top = el("div", "iam-card-top");
        top.appendChild(el("span", "iam-card-name", rule.name || "Unnamed"));
        top.appendChild(el("span", "iam-meta", rule.action));
        top.appendChild(button(rule.enabled === false ? "⬜" : "✅", () => {
          updateFilter(rule.id, { enabled: rule.enabled === false });
          renderCards();
        }));
        top.appendChild(button("\uD83D\uDC64", () => {
          updateFilter(rule.id, { scope: "character", charId: deps.getCharId() });
          renderCards();
        }));
        top.appendChild(button("✏️", () => editFilter(rule), "iam-btn"));
        top.appendChild(button("\uD83D\uDDD1", () => {
          deps.savePatch({ filters: deps.getFilters().filter((entry) => entry.id !== rule.id) });
          renderCards();
        }, "iam-btn danger"));
        card.appendChild(top);
        const groupsText = (rule.triggerGroups ?? []).map((group) => `${group.trigger} (${group.matchMode})`).join(" AND ");
        card.appendChild(el("div", "iam-meta", `When: ${groupsText || rule.trigger || "(no trigger)"}`));
        card.appendChild(el("div", "iam-meta", `${rule.action}: ${(rule.actionText || "").slice(0, 140)}`));
        main.appendChild(card);
      }
    }
    function updateFilter(id, patch) {
      deps.savePatch({
        filters: deps.getFilters().map((rule) => rule.id === id ? { ...rule, ...patch } : rule)
      });
    }
    function editFilter(rule) {
      const modalEdit = deps.showModal({ title: `Edit filter — ${rule.name || "unnamed"}`, width: 560 });
      const wrap = el("div", "iam-root");
      const draft = { ...rule };
      draft.triggerGroups = draft.triggerGroups?.length ? draft.triggerGroups : [{ trigger: draft.trigger ?? "", matchMode: draft.matchMode ?? "OR" }];
      const name = el("input", "iam-input");
      name.value = draft.name ?? "";
      name.placeholder = "Name";
      name.addEventListener("change", () => {
        draft.name = name.value;
      });
      wrap.appendChild(name);
      const groupsHost = el("div", "iam-list");
      const paintGroups = () => {
        groupsHost.textContent = "";
        draft.triggerGroups.forEach((group, index) => {
          const row = el("div", "iam-row");
          const triggerInput = el("input", "iam-input");
          triggerInput.value = group.trigger;
          triggerInput.placeholder = index === 0 ? "trigger words" : "condition";
          triggerInput.addEventListener("change", () => {
            group.trigger = triggerInput.value;
            if (index === 0)
              draft.trigger = triggerInput.value;
          });
          row.appendChild(triggerInput);
          const modeSelect = el("select", "iam-select");
          for (const mode of ["OR", "AND", "XOR", "NOR"]) {
            const opt = el("option");
            opt.value = mode;
            opt.textContent = mode;
            if (group.matchMode === mode)
              opt.selected = true;
            modeSelect.appendChild(opt);
          }
          modeSelect.addEventListener("change", () => {
            group.matchMode = modeSelect.value;
            if (index === 0)
              draft.matchMode = modeSelect.value;
          });
          row.appendChild(modeSelect);
          if (index === 0) {
            row.appendChild(button("+ condition", () => {
              draft.triggerGroups.push({ trigger: "", matchMode: "AND" });
              paintGroups();
            }));
          } else {
            row.appendChild(button("✕", () => {
              draft.triggerGroups.splice(index, 1);
              paintGroups();
            }, "iam-btn danger"));
          }
          groupsHost.appendChild(row);
        });
      };
      paintGroups();
      wrap.appendChild(el("div", "iam-hint", "First row is the trigger; extra rows must also hold."));
      wrap.appendChild(groupsHost);
      const action = el("select", "iam-select");
      for (const value of ["remove", "append", "replace"]) {
        const opt = el("option");
        opt.value = value;
        opt.textContent = value;
        if (draft.action === value)
          opt.selected = true;
        action.appendChild(opt);
      }
      action.addEventListener("change", () => {
        draft.action = action.value;
      });
      wrap.appendChild(action);
      const find = el("input", "iam-input");
      find.value = draft.findText ?? "";
      find.placeholder = "Find (replace action only)";
      find.addEventListener("change", () => {
        draft.findText = find.value;
      });
      wrap.appendChild(find);
      const actionText = el("textarea", "iam-area");
      actionText.value = draft.actionText ?? "";
      actionText.placeholder = "Action text";
      actionText.addEventListener("change", () => {
        draft.actionText = actionText.value;
      });
      wrap.appendChild(actionText);
      const target = el("select", "iam-select");
      for (const value of ["positive", "negative", "both"]) {
        const opt = el("option");
        opt.value = value;
        opt.textContent = value;
        if (draft.target === value)
          opt.selected = true;
        target.appendChild(opt);
      }
      target.addEventListener("change", () => {
        draft.target = target.value;
      });
      wrap.appendChild(target);
      const saveRow = el("div", "iam-row");
      saveRow.appendChild(button("Save", () => {
        deps.savePatch({
          filters: deps.getFilters().map((entry) => entry.id === rule.id ? draft : entry)
        });
        modalEdit.dismiss();
        renderCards();
      }, "iam-btn primary"));
      saveRow.appendChild(button("Cancel", () => modalEdit.dismiss()));
      wrap.appendChild(saveRow);
      modalEdit.root.appendChild(wrap);
    }
    function addFilter() {
      const blank = {
        id: deps.newId(),
        name: "New filter",
        scope: "global",
        charId: null,
        trigger: "",
        matchMode: "OR",
        triggerGroups: [{ trigger: "", matchMode: "OR" }],
        action: "remove",
        actionText: "",
        findText: "",
        target: "positive",
        enabled: true
      };
      editFilter(blank);
    }
    function updateRule(id, patch) {
      deps.savePatch({
        replacements: deps.getReplacements().map((rule) => rule.id === id ? { ...rule, ...patch } : rule)
      });
    }
    function editRule(rule) {
      const modalEdit = deps.showModal({ title: `Edit replacement — ${rule.name || "unnamed"}`, width: 560 });
      const wrap = el("div", "iam-root");
      const draft = { ...rule };
      const record = draft;
      draft.triggerGroups = draft.triggerGroups?.length ? draft.triggerGroups : [{ trigger: draft.trigger ?? "", matchMode: draft.matchMode ?? "OR" }];
      const name = el("input", "iam-input");
      name.value = draft.name ?? "";
      name.placeholder = "Name";
      name.addEventListener("change", () => {
        draft.name = name.value;
      });
      wrap.appendChild(name);
      const groupsHost = el("div", "iam-list");
      const paintGroups = () => {
        groupsHost.textContent = "";
        draft.triggerGroups.forEach((group, index) => {
          const row = el("div", "iam-row");
          const triggerInput = el("input", "iam-input");
          triggerInput.value = group.trigger;
          triggerInput.placeholder = index === 0 ? "trigger words (comma separated)" : "condition";
          triggerInput.addEventListener("change", () => {
            group.trigger = triggerInput.value;
            if (index === 0)
              draft.trigger = triggerInput.value;
          });
          row.appendChild(triggerInput);
          const modeSelect = el("select", "iam-select");
          for (const mode of ["OR", "AND", "XOR", "NOR", "CHILD"]) {
            const opt = el("option");
            opt.value = mode;
            opt.textContent = mode;
            if (group.matchMode === mode)
              opt.selected = true;
            modeSelect.appendChild(opt);
          }
          modeSelect.addEventListener("change", () => {
            group.matchMode = modeSelect.value;
            if (index === 0)
              draft.matchMode = modeSelect.value;
          });
          row.appendChild(modeSelect);
          if (index === 0) {
            row.appendChild(button("+ condition", () => {
              draft.triggerGroups.push({ trigger: "", matchMode: "AND" });
              paintGroups();
            }));
          } else {
            row.appendChild(button("✕", () => {
              draft.triggerGroups.splice(index, 1);
              paintGroups();
            }, "iam-btn danger"));
          }
          groupsHost.appendChild(row);
        });
      };
      paintGroups();
      wrap.appendChild(el("div", "iam-hint", "First row is the trigger (aliases comma-separated). Extra rows must also hold."));
      wrap.appendChild(groupsHost);
      const tags = el("textarea", "iam-area");
      tags.value = String(record.replacement ?? "");
      tags.placeholder = "Danbooru-style replacement tags";
      tags.addEventListener("change", () => {
        draft.replacement = tags.value;
      });
      wrap.appendChild(tags);
      const caption = el("textarea", "iam-area");
      caption.value = String(record.caption ?? "");
      caption.placeholder = "Caption (natural language)";
      caption.addEventListener("change", () => {
        record.caption = caption.value;
      });
      wrap.appendChild(caption);
      const krea2 = el("textarea", "iam-area");
      krea2.value = String(record.krea2 ?? "");
      krea2.placeholder = "Krea 2 tags";
      krea2.addEventListener("change", () => {
        record.krea2 = krea2.value;
      });
      wrap.appendChild(krea2);
      const options = el("div", "iam-row");
      const modeEl = el("select", "iam-select");
      for (const value of ["all", "first", "first_full"]) {
        const opt = el("option");
        opt.value = value;
        opt.textContent = `replace: ${value}`;
        if (String(record.replaceMode ?? "first") === value)
          opt.selected = true;
        modeEl.appendChild(opt);
      }
      modeEl.addEventListener("change", () => {
        record.replaceMode = modeEl.value;
      });
      options.appendChild(modeEl);
      const folderEl = el("select", "iam-select");
      const unfiled = el("option");
      unfiled.value = "";
      unfiled.textContent = "Unfiled";
      folderEl.appendChild(unfiled);
      for (const folder of deps.getFolders()) {
        const opt = el("option");
        opt.value = folder;
        opt.textContent = folder;
        folderEl.appendChild(opt);
      }
      folderEl.value = String(record.folder ?? "");
      folderEl.addEventListener("change", () => {
        record.folder = folderEl.value;
      });
      options.appendChild(folderEl);
      const priority = el("input", "iam-input");
      priority.type = "number";
      priority.value = String(Number(record.priority ?? 0));
      priority.title = "Priority (higher runs first)";
      priority.style.width = "80px";
      priority.addEventListener("change", () => {
        record.priority = Number(priority.value) || 0;
      });
      options.appendChild(priority);
      wrap.appendChild(options);
      const saveRow = el("div", "iam-row");
      saveRow.appendChild(button("Save", () => {
        deps.savePatch({
          replacements: deps.getReplacements().map((entry) => entry.id === rule.id ? draft : entry)
        });
        modalEdit.dismiss();
        renderCards();
        renderSide();
      }, "iam-btn primary"));
      saveRow.appendChild(button("Cancel", () => modalEdit.dismiss()));
      wrap.appendChild(saveRow);
      modalEdit.root.appendChild(wrap);
    }
    function addRule() {
      const modalAdd = deps.showModal({ title: "New global replacement", width: 480 });
      const wrap = el("div", "iam-root");
      const name = el("input", "iam-input");
      name.placeholder = "Name";
      const trigger = el("input", "iam-input");
      trigger.placeholder = "Trigger words (comma separated)";
      const tags = el("textarea", "iam-area");
      tags.placeholder = "Danbooru-style replacement tags";
      const caption = el("textarea", "iam-area");
      caption.placeholder = "Caption (natural language)";
      const save = button("Add", () => {
        if (!name.value.trim() || !trigger.value.trim()) {
          deps.toast("warning", "Name and trigger are required");
          return;
        }
        const rule = {
          id: deps.newId(),
          name: name.value.trim(),
          scope: "global",
          charId: null,
          trigger: trigger.value.trim(),
          matchMode: "OR",
          replacement: tags.value.trim() || caption.value.trim(),
          caption: caption.value.trim() || tags.value.trim(),
          krea2: caption.value.trim() || tags.value.trim(),
          replaceMode: "first",
          priority: 0,
          parentId: null,
          enabled: true,
          folder: activeFolder && activeFolder !== "" ? activeFolder : ""
        };
        deps.savePatch({ replacements: [...deps.getReplacements(), rule] });
        modalAdd.dismiss();
        renderCards();
      }, "iam-btn primary");
      wrap.append(name, trigger, tags, caption, save);
      modalAdd.root.appendChild(wrap);
    }
    function bulkImport() {
      const modalBulk = deps.showModal({ title: "Bulk import replacements", width: 560 });
      const wrap = el("div", "iam-root");
      wrap.appendChild(el("div", "iam-hint", "Paste a JSON array of rules. Each needs at least a name and a trigger."));
      const area = el("textarea", "iam-area");
      area.style.minHeight = "220px";
      const status = el("div", "iam-hint");
      const confirm = button("Import", () => {
        let parsed;
        try {
          parsed = JSON.parse(area.value);
        } catch {
          status.className = "iam-hint iam-err";
          status.textContent = "That is not valid JSON.";
          return;
        }
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.replacements) ? parsed.replacements : null;
        if (!list) {
          status.className = "iam-hint iam-err";
          status.textContent = "Expected an array of rules.";
          return;
        }
        const incoming = [];
        let skipped = 0;
        for (const item of list) {
          const record = item;
          if (!record || typeof record.name !== "string" || typeof record.trigger !== "string") {
            skipped += 1;
            continue;
          }
          incoming.push({
            id: deps.newId(),
            name: record.name,
            scope: "global",
            charId: null,
            trigger: record.trigger,
            matchMode: typeof record.matchMode === "string" ? record.matchMode : "OR",
            replacement: typeof record.replacement === "string" ? record.replacement : "",
            caption: typeof record.caption === "string" ? record.caption : "",
            replaceMode: typeof record.replaceMode === "string" ? record.replaceMode : "first",
            priority: typeof record.priority === "number" ? record.priority : 0,
            parentId: null,
            enabled: record.enabled !== false,
            folder: activeFolder && activeFolder !== "" ? activeFolder : ""
          });
        }
        deps.savePatch({ replacements: [...deps.getReplacements(), ...incoming] });
        deps.toast("success", `Imported ${incoming.length} rule(s)${skipped ? `, skipped ${skipped}` : ""}`);
        modalBulk.dismiss();
        renderCards();
      }, "iam-btn primary");
      wrap.append(area, confirm, status);
      modalBulk.root.appendChild(wrap);
    }
    renderSide();
    renderCards();
    const unregisterGlobal = registerPainter(() => {
      renderSide();
      renderCards();
    });
    modal.onDismiss?.(() => unregisterGlobal());
  }
  function openLibrary() {
    const modal = deps.showModal({ title: "\uD83D\uDCDA Independent Character Library", width: 880, maxHeight: 640 });
    const root = el("div", "iam-root");
    const closeBar = el("div", "iam-row");
    closeBar.style.justifyContent = "flex-end";
    closeBar.appendChild(button("✕ Close", () => modal.dismiss(), "iam-btn danger"));
    root.appendChild(closeBar);
    const body = el("div", "iam-body");
    const side = el("div", "iam-side");
    const main = el("div", "iam-main");
    body.append(side, main);
    root.appendChild(body);
    modal.root.appendChild(root);
    let selectedId = deps.getLibraries()[0]?.id ?? null;
    const unregisterLibrary = registerPainter(() => {
      if (!deps.getLibraries().some((entry) => entry.id === selectedId)) {
        selectedId = deps.getLibraries()[0]?.id ?? null;
      }
      renderSide();
      renderDetails();
    });
    function renderSide() {
      side.textContent = "";
      const back = button("← Back to Global Manager", () => {
        modal.dismiss();
        openGlobal();
      });
      side.appendChild(back);
      side.appendChild(el("div", "iam-label", "CHARACTER FOLDERS"));
      const libraries = deps.getLibraries();
      if (libraries.length === 0)
        side.appendChild(el("div", "iam-hint", "No saved character folders."));
      for (const folder of libraries) {
        const node = el("div", `iam-item${folder.id === selectedId ? " active" : ""}`);
        node.append(el("span", undefined, `\uD83D\uDC64 ${folder.name}`));
        const del = button("✕", () => {
          if (!window.confirm(`Delete library folder "${folder.name}"? This does not affect any character card.`))
            return;
          deps.savePatch({ characterLibrary: { folders: deps.getLibraries().filter((entry) => entry.id !== folder.id) } });
          selectedId = deps.getLibraries()[0]?.id ?? null;
          renderSide();
          renderDetails();
        }, "iam-btn danger");
        node.appendChild(del);
        node.addEventListener("click", () => {
          selectedId = folder.id;
          renderSide();
          renderDetails();
        });
        side.appendChild(node);
      }
      const input = el("input", "iam-input");
      input.placeholder = "e.g. Naruto universe";
      const create = button("+", () => {
        const name = input.value.trim();
        if (!name) {
          deps.toast("warning", "Enter a folder name");
          return;
        }
        if (deps.getLibraries().some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
          deps.toast("warning", "Folder already exists");
          return;
        }
        const folder = {
          id: deps.newId(),
          name,
          createdAt: new Date().toISOString(),
          prefix: "",
          prompt: null,
          replacements: [],
          filters: []
        };
        deps.savePatch({ characterLibrary: { folders: [...deps.getLibraries(), folder] } });
        selectedId = folder.id;
        input.value = "";
        renderSide();
        renderDetails();
      });
      side.append(input, create);
      side.appendChild(el("div", "iam-hint", "One folder can hold an entire reusable cast."));
    }
    function renderDetails() {
      main.textContent = "";
      const folder = deps.getLibraries().find((entry) => entry.id === selectedId);
      if (!folder) {
        main.appendChild(el("div", "iam-hint", "Create a universe or project folder on the left, then add reusable characters."));
        return;
      }
      const charId = deps.getCharId();
      const charName = deps.getCharName();
      const title = el("div", "iam-row");
      title.appendChild(el("b", undefined, folder.name));
      title.appendChild(el("span", "iam-meta", `${folder.replacements.length} character(s) · ${folder.filters.length} filter(s)`));
      main.appendChild(title);
      const actions = el("div", "iam-row");
      const importBtn = button(`Import all into ${charId ? charName : "current card"}`, () => importBundle(folder), "iam-btn primary");
      importBtn.disabled = !charId;
      actions.appendChild(importBtn);
      const overwrite = button("Replace folder with current card", () => {
        if (!charId)
          return;
        if (!window.confirm(`Replace saved contents of "${folder.name}" with ${charName}'s current local rules?`))
          return;
        const bundle = {
          id: folder.id,
          name: folder.name,
          createdAt: new Date().toISOString(),
          prefix: deps.getCharPrefix(),
          prompt: deps.getCharPrompts(),
          replacements: deps.getReplacements().filter((rule) => isLocal(rule) && rule.charId === charId).map((rule) => ({ ...rule })),
          filters: deps.getFilters().filter((rule) => isLocal(rule) && rule.charId === charId).map((rule) => ({ ...rule }))
        };
        deps.savePatch({
          characterLibrary: { folders: deps.getLibraries().map((entry) => entry.id === folder.id ? bundle : entry) }
        });
        renderDetails();
        deps.toast("success", `Updated "${folder.name}"`);
      });
      overwrite.disabled = !charId;
      actions.appendChild(overwrite);
      main.appendChild(actions);
      const addForm = el("div", "iam-card");
      addForm.appendChild(el("div", "iam-card-name", "Add a character to this folder"));
      const name = el("input", "iam-input");
      name.placeholder = "Character name (e.g. Naruto Uzumaki)";
      const trigger = el("input", "iam-input");
      trigger.placeholder = "Trigger words (e.g. naruto, naruto uzumaki)";
      const tags = el("textarea", "iam-area");
      tags.placeholder = "Danbooru-style tags";
      const caption = el("textarea", "iam-area");
      caption.placeholder = "Caption (natural language)";
      const add = button("Add character", () => {
        if (!name.value.trim()) {
          deps.toast("warning", "Character name is required");
          return;
        }
        if (!trigger.value.trim()) {
          deps.toast("warning", "Trigger words are required");
          return;
        }
        if (!tags.value.trim() && !caption.value.trim()) {
          deps.toast("warning", "Enter tags or a caption");
          return;
        }
        const entry = {
          id: deps.newId(),
          name: name.value.trim(),
          trigger: trigger.value.trim(),
          matchMode: "OR",
          replacement: tags.value.trim() || caption.value.trim(),
          caption: caption.value.trim() || tags.value.trim(),
          krea2: caption.value.trim() || tags.value.trim(),
          shortTag: "",
          replaceMode: "first",
          priority: 0,
          parentId: null,
          enabled: true
        };
        deps.savePatch({
          characterLibrary: {
            folders: deps.getLibraries().map((existing) => existing.id === folder.id ? { ...existing, replacements: [...existing.replacements, entry] } : existing)
          }
        });
        renderDetails();
        deps.toast("success", `Added ${entry.name}`);
      }, "iam-btn primary");
      addForm.append(name, trigger, tags, caption, add);
      main.appendChild(addForm);
      for (const entry of folder.replacements) {
        const card = el("div", "iam-card");
        const top = el("div", "iam-card-top");
        top.appendChild(el("span", "iam-card-name", entry.name || "Unnamed character"));
        top.appendChild(button("\uD83D\uDDD1", () => {
          if (!window.confirm(`Remove "${entry.name}" from "${folder.name}"?`))
            return;
          deps.savePatch({
            characterLibrary: {
              folders: deps.getLibraries().map((existing) => existing.id === folder.id ? {
                ...existing,
                replacements: existing.replacements.filter((row) => row.id !== entry.id && row.parentId !== entry.id)
              } : existing)
            }
          });
          renderDetails();
        }, "iam-btn danger"));
        card.appendChild(top);
        card.appendChild(el("div", "iam-meta", `Trigger: ${entry.trigger}`));
        if (entry.replacement)
          card.appendChild(el("div", "iam-meta", `Tags: ${entry.replacement.slice(0, 150)}`));
        main.appendChild(card);
      }
    }
    function importBundle(folder) {
      const charId = deps.getCharId();
      if (!charId) {
        deps.toast("warning", "Select a character first");
        return;
      }
      const idMap = new Map;
      const rules = folder.replacements.map((entry) => ({ ...entry }));
      for (const rule of rules)
        idMap.set(rule.id, deps.newId());
      for (const rule of rules) {
        rule.id = idMap.get(rule.id);
        rule.parentId = rule.parentId ? idMap.get(rule.parentId) ?? null : null;
      }
      const local = rules.map((rule) => ({
        ...rule,
        scope: "char",
        charId,
        folder: ""
      }));
      const localFilters = folder.filters.map((filter) => ({
        ...filter,
        id: deps.newId(),
        scope: "char",
        charId
      }));
      const patch = {
        replacements: [...deps.getReplacements(), ...local],
        filters: [...deps.getFilters(), ...localFilters]
      };
      if (folder.prefix) {
        patch.charPrefixes = { ...deps.getCharPrefix() ? {} : {}, [charId]: folder.prefix };
      }
      deps.savePatch(patch);
      deps.toast("success", `Imported ${local.length} replacement(s) and ${localFilters.length} filter(s) into ${deps.getCharName()}`);
      modal.dismiss();
    }
    renderSide();
    renderDetails();
    modal.onDismiss?.(() => unregisterLibrary());
  }
  function openAiEditor() {
    const charId = deps.getCharId();
    if (!charId) {
      deps.toast("warning", "No character detected. Open a character chat, then retry the AI editor.");
      return;
    }
    const charName = deps.getCharName() ?? "character";
    const modal = deps.showModal({ title: `AI Character Replacement Editor — ${charName}`, width: 780, maxHeight: 760 });
    const root = el("div", "iam-root");
    const closeBar = el("div", "iam-row");
    closeBar.style.justifyContent = "flex-end";
    closeBar.appendChild(button("✕ Close", () => modal.dismiss(), "iam-btn danger"));
    root.appendChild(closeBar);
    modal.root.appendChild(root);
    let mode = "all";
    let ultimate = true;
    let pending = [];
    root.appendChild(el("div", "iam-hint", "Edits only this character’s replacements. Global and disabled rules are invisible to the AI and never changed. " + "This is a plain API call to the model you pick below — no roleplay context, no preset, no world book; only the task and the list are sent."));
    const editor = () => deps.getAiEditor();
    const connRow = el("div", "iam-row");
    const connSelect = el("select", "iam-select");
    const paintConnections = () => {
      const current = editor().connectionId;
      connSelect.textContent = "";
      const defaultConn = el("option");
      defaultConn.value = "";
      defaultConn.textContent = "Active chat connection";
      connSelect.appendChild(defaultConn);
      const connections = deps.getConnections();
      for (const connection of connections) {
        const opt = el("option");
        opt.value = connection.id;
        opt.textContent = `${connection.name} (${connection.provider})`;
        connSelect.appendChild(opt);
      }
      if (current && !connections.some((c) => c.id === current)) {
        const stale = el("option");
        stale.value = current;
        stale.textContent = "(missing connection — reselect)";
        connSelect.appendChild(stale);
      }
      connSelect.value = current;
    };
    paintConnections();
    connSelect.addEventListener("change", () => {
      deps.saveAiEditor({ connectionId: connSelect.value, model: "" });
      paintModels();
    });
    connRow.appendChild(connSelect);
    const modelSelect = el("select", "iam-select");
    const paintModels = () => {
      modelSelect.textContent = "";
      const chosen = deps.getConnections().find((c) => c.id === editor().connectionId);
      const models = chosen?.models?.length ? chosen.models : chosen?.model ? [chosen.model] : [];
      const blank = el("option");
      blank.value = "";
      blank.textContent = chosen?.model ? `Connection default (${chosen.model})` : "Connection default";
      modelSelect.appendChild(blank);
      for (const model of models) {
        const opt = el("option");
        opt.value = model;
        opt.textContent = model;
        modelSelect.appendChild(opt);
      }
      modelSelect.value = editor().model;
    };
    paintModels();
    modelSelect.addEventListener("change", () => deps.saveAiEditor({ model: modelSelect.value }));
    connRow.appendChild(modelSelect);
    root.appendChild(connRow);
    const controls = el("div", "iam-row");
    const modeSelect = el("select", "iam-select");
    for (const key of Object.keys(AI_EDITOR_MODES)) {
      const opt = el("option");
      opt.value = key;
      opt.textContent = AI_EDITOR_MODES[key].label;
      modeSelect.appendChild(opt);
    }
    modeSelect.value = mode;
    modeSelect.addEventListener("change", () => {
      mode = aiEditorMode(modeSelect.value);
      reset();
    });
    controls.appendChild(modeSelect);
    const ultimateLabel = el("label", "iam-row");
    const ultimateBox = el("input");
    ultimateBox.type = "checkbox";
    ultimateBox.checked = ultimate;
    ultimateBox.addEventListener("change", () => {
      ultimate = ultimateBox.checked;
      reset();
    });
    ultimateLabel.append(ultimateBox, el("span", "iam-hint", "Ultimate control"));
    controls.appendChild(ultimateLabel);
    root.appendChild(controls);
    const SAFETY_FLAGS_HINT = "Safety flags: --create Natsu, Gray allows creating those (--create * allows any). --remove Juvia allows removing that rule and its children. Without a flag, creations and removals are ignored.";
    const sourceRow = el("div", "iam-row");
    sourceRow.appendChild(el("span", "iam-hint", "Instruction:"));
    const requestTab = button("My request", () => setUsePreset(false), "iam-btn");
    const presetTab = button("Saved preset", () => setUsePreset(true), "iam-btn");
    sourceRow.append(requestTab, presetTab);
    root.appendChild(sourceRow);
    const requestWrap = el("div", "iam-card");
    const request = el("textarea", "iam-area");
    request.placeholder = "e.g. Create Erza's armour variants as children of Erza. --create Erza";
    const requestHint = el("div", "iam-hint", SAFETY_FLAGS_HINT);
    requestWrap.append(el("div", "iam-label", "Your request"), request, requestHint);
    root.appendChild(requestWrap);
    const presetsBox = el("div", "iam-card");
    presetsBox.appendChild(el("div", "iam-label", "Saved preset (macro)"));
    const presetRow = el("div", "iam-row");
    const presetSelect = el("select", "iam-select");
    presetRow.appendChild(presetSelect);
    presetsBox.appendChild(presetRow);
    const presetEmpty = el("div", "iam-hint");
    const presetEditor = el("div", "iam-card");
    presetEditor.style.border = "none";
    presetEditor.style.padding = "0";
    presetEditor.style.background = "transparent";
    const presetText = el("textarea", "iam-area");
    presetText.style.minHeight = "120px";
    presetEditor.appendChild(presetText);
    const presetHint = el("div", "iam-hint", "{{list}} = every caption in this card’s list, {{card}} = the character name. The reply is read back as " + "name(tags…) lines. Replace mode and short tag set below make the first occurrence full and later ones the name only.");
    presetEditor.appendChild(presetHint);
    const presetFieldRow = el("div", "iam-row");
    const presetFieldSelect = el("select", "iam-select");
    for (const [value, label] of [
      ["caption", "Writes the caption column"],
      ["replacement", "Writes the tags column"],
      ["krea2", "Writes the Krea 2 column"],
      ["all", "Writes all three columns"]
    ]) {
      const opt = el("option");
      opt.value = value;
      opt.textContent = label;
      presetFieldSelect.appendChild(opt);
    }
    const presetModeSelect = el("select", "iam-select");
    for (const [value, label] of [
      ["first_full", "First full, rest dedupe (name only)"],
      ["first", "Replace first occurrence only"],
      ["all", "Replace every occurrence"]
    ]) {
      const opt = el("option");
      opt.value = value;
      opt.textContent = label;
      presetModeSelect.appendChild(opt);
    }
    presetFieldRow.append(presetFieldSelect, presetModeSelect);
    presetEditor.appendChild(presetFieldRow);
    const presetButtons = el("div", "iam-row");
    presetButtons.appendChild(button("Save preset", () => saveActivePreset()));
    presetButtons.appendChild(button("New preset", () => createPreset()));
    presetButtons.appendChild(button("Delete preset", () => deleteActivePreset(), "iam-btn danger"));
    presetEditor.appendChild(presetButtons);
    presetsBox.append(presetEmpty, presetEditor);
    root.appendChild(presetsBox);
    let activePreset = null;
    function rawPresetList() {
      return Array.isArray(editor().presets) ? editor().presets : [];
    }
    let usePresetNow = false;
    function macroPreset() {
      const list = rawPresetList();
      const preset = list.find((p) => p.id === presetSelect.value) ?? list.find((p) => p.id === editor().activePresetId) ?? list[0] ?? null;
      const viewPreset = usePresetNow === true;
      const active = viewPreset && !!preset && String(preset.prompt ?? "").trim().length > 0;
      return { list, preset, viewPreset, active };
    }
    function setUsePreset(on) {
      const { list } = macroPreset();
      usePresetNow = on === true;
      deps.saveAiEditor({ usePreset: usePresetNow, activePresetId: usePresetNow ? presetSelect.value || list[0]?.id || "" : editor().activePresetId });
      paintSource();
    }
    function paintSource() {
      const { list, preset, viewPreset, active } = macroPreset();
      for (const [tab, on] of [[requestTab, !viewPreset], [presetTab, viewPreset]]) {
        tab.classList.toggle("primary", on);
        tab.setAttribute("aria-pressed", on ? "true" : "false");
      }
      requestWrap.style.display = viewPreset ? "none" : "";
      presetsBox.style.display = viewPreset ? "" : "none";
      request.disabled = active;
      requestHint.textContent = active ? "Using a saved preset as the instruction." : SAFETY_FLAGS_HINT;
      if (viewPreset) {
        presetEditor.style.display = "";
        const empty = !preset || String(preset.prompt ?? "").trim().length === 0;
        presetEmpty.style.display = empty ? "" : "none";
        presetEmpty.textContent = empty ? list.length ? "This preset is empty — write its text and Save preset, or switch to “My request”." : "No saved preset yet. Click “New preset” to write one." : "";
      }
    }
    function paintPresets() {
      const list = rawPresetList();
      presetSelect.textContent = "";
      for (const preset of list) {
        const opt = el("option");
        opt.value = preset.id;
        opt.textContent = `${preset.name || "(unnamed)"}${String(preset.prompt ?? "").trim() ? "" : " (empty)"}`;
        presetSelect.appendChild(opt);
      }
      activePreset = list.find((p) => p.id === editor().activePresetId) ?? list[0] ?? null;
      if (activePreset) {
        presetSelect.value = activePreset.id;
        presetText.value = activePreset.prompt ?? "";
        presetFieldSelect.value = activePreset.field || "caption";
        presetModeSelect.value = activePreset.replaceMode || "first_full";
      } else {
        presetText.value = "";
        presetFieldSelect.value = "caption";
        presetModeSelect.value = "first_full";
      }
      paintSource();
    }
    function saveActivePreset() {
      const list = rawPresetList();
      const current = list.find((p) => p.id === presetSelect.value) ?? list[0] ?? null;
      if (!current)
        return;
      const updated = {
        ...current,
        prompt: presetText.value,
        field: presetFieldSelect.value,
        replaceMode: presetModeSelect.value
      };
      const next = list.map((p) => p.id === current.id ? updated : p);
      deps.saveAiEditor({ presets: next, activePresetId: current.id });
      deps.toast("success", `Saved preset “${updated.name}”.`);
      paintPresets();
    }
    function createPreset() {
      const list = rawPresetList();
      const id = deps.newId();
      const preset = {
        id,
        name: `Preset ${list.length + 1}`,
        prompt: "",
        field: "caption",
        replaceMode: "first_full"
      };
      deps.saveAiEditor({ presets: [...list, preset], activePresetId: id });
      paintPresets();
      presetText.focus();
    }
    function deleteActivePreset() {
      const list = rawPresetList();
      const current = list.find((p) => p.id === presetSelect.value);
      if (!current)
        return;
      const next = list.filter((p) => p.id !== current.id);
      deps.saveAiEditor({ presets: next, activePresetId: next[0]?.id ?? "", usePreset: next.length ? usePresetNow : false });
      paintPresets();
    }
    presetSelect.addEventListener("change", () => {
      deps.saveAiEditor({ activePresetId: presetSelect.value });
      paintPresets();
    });
    presetFieldSelect.addEventListener("change", () => saveActivePreset());
    presetModeSelect.addEventListener("change", () => saveActivePreset());
    paintPresets();
    const unregisterEditorPainters = registerPainter(() => {
      paintConnections();
      paintModels();
      paintPresets();
    });
    modal.onDismiss?.(() => unregisterEditorPainters());
    const actions = el("div", "iam-row");
    const status = el("span", "iam-hint");
    const ask = button("Ask AI", () => void run(), "iam-btn primary");
    const apply = button("Apply changes", () => doApply(), "iam-btn");
    apply.disabled = true;
    actions.append(ask, apply, status);
    root.appendChild(actions);
    const preview = el("div", "iam-plan");
    root.appendChild(preview);
    function reset() {
      pending = [];
      apply.disabled = true;
      preview.textContent = "";
      status.textContent = "";
      status.className = "iam-hint";
    }
    function currentRules() {
      return aiEditorCharacterRules(deps.getReplacements(), charId, ultimate);
    }
    async function run() {
      const { preset: chosen, active: macro } = macroPreset();
      const text = request.value.trim();
      const preset = macro ? chosen : null;
      if (!preset && !text) {
        if (usePresetNow)
          deps.toast("warning", "This saved preset is empty — write it, or type a request");
        else
          deps.toast("warning", "Describe what the AI should change");
        return;
      }
      ask.disabled = true;
      apply.disabled = true;
      status.className = "iam-hint";
      status.textContent = "Waiting for AI…";
      try {
        const rules = currentRules();
        let raw = "";
        let result;
        if (preset) {
          const field = preset.field || "caption";
          const listText = buildMacroList(rules, field);
          const userText = applyMacroPrompt(preset.prompt, {
            card: charName,
            list: listText,
            listReplacement: buildMacroList(rules, "replacement"),
            listKrea2: buildMacroList(rules, "krea2")
          });
          const reply = await deps.askModel([
            { role: "system", content: MACRO_SYSTEM_PROMPT },
            { role: "user", content: userText }
          ]);
          raw = reply.text;
          const turnsNote = reply.turns.length > 1 ? ` (${reply.turns.length} turns)` : "";
          result = buildAiEditorPlanFromMacro(raw, preset, rules);
          pending = result.plan;
          renderPreview(result.plan, result.ignored);
          apply.disabled = result.plan.length === 0;
          const preview = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
          status.textContent = result.plan.length ? `${result.plan.length} change(s) ready${turnsNote} — review, then apply.` : preview ? `No applicable changes${turnsNote}. Reply began: "${preview}"` : `No applicable changes${turnsNote}. The model returned an empty reply.`;
          return;
        }
        const byId = new Map(rules.map((rule) => [rule.id, rule]));
        const visible = rules.map((rule) => aiEditorVisibleRule(rule, mode, ultimate, byId));
        const system = aiEditorSystemPrompt(mode, ultimate);
        const user = buildAiEditorUserPrompt(charName, visible, text);
        const reply = await deps.askModel([
          { role: "system", content: system },
          { role: "user", content: user }
        ]);
        raw = reply.text;
        const flags = parseAiEditorFlags(text);
        result = buildAiEditorPlan(raw, mode, flags, rules, ultimate);
        const turnsNote = reply.turns.length > 1 ? ` (${reply.turns.length} turns)` : "";
        pending = result.plan;
        renderPreview(result.plan, result.ignored);
        apply.disabled = result.plan.length === 0;
        status.textContent = result.plan.length ? `${result.plan.length} change(s) ready${turnsNote} — review, then apply.` : `No applicable changes${turnsNote}.`;
      } catch (err) {
        status.className = "iam-hint iam-err";
        status.textContent = String(err?.message ?? err);
      } finally {
        ask.disabled = false;
      }
    }
    function renderPreview(plan, ignored) {
      preview.textContent = "";
      for (const item of plan) {
        const row = el("div", `iam-plan-row ${item.type}`);
        if (item.type === "create") {
          row.textContent = `+ Create "${item.name}"${item.parent ? ` under ${item.parent.name}` : ""}`;
        } else if (item.type === "update") {
          row.textContent = `~ Update "${item.target.name}": ${Object.keys(item.fields).join(", ")}`;
        } else {
          row.textContent = `− Remove "${item.target.name}"`;
        }
        preview.appendChild(row);
      }
      for (const note of ignored) {
        const row = el("div", "iam-plan-row");
        row.style.opacity = "0.65";
        row.textContent = `· ${note}`;
        preview.appendChild(row);
      }
    }
    function doApply() {
      if (!pending.length)
        return;
      const replacements = [...deps.getReplacements()];
      const createdIds = new Map;
      const creates = pending.filter((item) => item.type === "create");
      const updates = pending.filter((item) => item.type === "update");
      const removals = pending.filter((item) => item.type === "remove");
      let created = 0;
      let updated = 0;
      let removed = 0;
      for (const item of creates) {
        const fields = item.fields;
        const text = fields.krea2 || fields.caption || fields.replacement || "";
        const groups = fields.triggerGroups?.length ? fields.triggerGroups : [{ trigger: fields.trigger || item.name, matchMode: "OR" }];
        const rule = {
          id: deps.newId(),
          name: item.name,
          scope: "char",
          charId,
          trigger: groups[0].trigger,
          matchMode: groups[0].matchMode,
          triggerGroups: groups.map((group) => ({ ...group })),
          replacement: fields.replacement || text,
          caption: fields.caption || text,
          krea2: fields.krea2 || text,
          shortTag: fields.shortTag || "",
          replaceMode: fields.replaceMode || "first",
          priority: fields.priority || 0,
          parentId: null,
          enabled: fields.enabled !== false,
          folder: ""
        };
        if (!item.parent)
          createdIds.set(item.name.toLowerCase(), rule.id);
        else if (item.parent.createName) {
          rule.parentId = createdIds.get(item.parent.createName.toLowerCase()) ?? null;
        } else if (item.parent.id) {
          rule.parentId = item.parent.id;
        }
        replacements.push(rule);
        created += 1;
      }
      for (const item of updates) {
        const target = replacements.find((rule) => rule.id === item.target.id);
        if (!target)
          continue;
        const fields = { ...item.fields };
        if (fields.parent !== undefined) {
          target.parentId = fields.parent ? fields.parent.id : null;
          delete fields.parent;
        }
        aiEditorAssignFields(target, fields);
        updated += 1;
      }
      for (const item of removals) {
        const id = item.target.id;
        const index = replacements.findIndex((rule) => rule.id === id);
        if (index === -1)
          continue;
        replacements.splice(index, 1);
        for (let i = replacements.length - 1;i >= 0; i--) {
          if (replacements[i].parentId === id)
            replacements.splice(i, 1);
        }
        removed += 1;
      }
      deps.savePatch({ replacements });
      deps.toast("success", `${created} created, ${updated} updated, ${removed} removed`);
      modal.dismiss();
    }
  }
  return {
    openGlobal,
    openLibrary,
    openAiEditor,
    refresh: () => {
      for (const paint of [...painters]) {
        try {
          paint();
        } catch {}
      }
    },
    destroy: () => {
      painters.clear();
      offSettings();
      removeStyle();
    }
  };
}

// src/st-data.ts
var ST_DATA = {};

// src/st-autoimport.ts
var cachedData = null;
async function loadEmbeddedData() {
  if (!cachedData)
    cachedData = ST_DATA ?? {};
  return cachedData;
}
function seedStData(data) {
  if (!data || typeof data !== "object")
    return;
  cachedData = data;
}
var normalizeName = (value) => String(value ?? "").toLowerCase().replace(/\.(png|jpg|jpeg|webp|json)$/i, "").replace(/[\s_-]+/g, " ").trim();
function stKeyToName(key) {
  const bare = String(key ?? "").replace(/^avatar_/i, "").replace(/^id_/i, "").replace(/^group_/i, "");
  return normalizeName(bare);
}
function embeddedData() {
  return cachedData ?? ST_DATA ?? {};
}
function characterSnapshot(cardName) {
  const data = embeddedData();
  const wanted = normalizeName(cardName);
  if (!wanted)
    return null;
  const findIn = (map) => {
    if (!map)
      return null;
    for (const [key, value] of Object.entries(map)) {
      if (stKeyToName(key) === wanted)
        return { key, value };
    }
    return null;
  };
  const promptHit = findIn(data.charPrompts);
  const prefixHit = findIn(data.charPrefixes);
  const slotHit = findIn(data.activeCharSlot);
  const ruleKeys = new Set([promptHit?.key, prefixHit?.key].filter(Boolean).map((key) => stKeyToName(key)));
  ruleKeys.add(wanted);
  const ownsCharacter = (rule) => {
    const scope = String(rule.scope ?? "");
    if (scope !== "char" && scope !== "character")
      return false;
    const raw = String(rule.charId ?? "");
    return ruleKeys.has(stKeyToName(raw));
  };
  const replacements = (data.replacements ?? []).filter((rule) => Boolean(rule) && ownsCharacter(rule));
  const filters = (data.filters ?? []).filter((rule) => Boolean(rule) && ownsCharacter(rule));
  if (!promptHit && !prefixHit && replacements.length === 0 && filters.length === 0)
    return null;
  const rawPrompts = promptHit?.value;
  let prompts = null;
  if (Array.isArray(rawPrompts))
    prompts = rawPrompts.map((entry) => String(entry ?? ""));
  else if (typeof rawPrompts === "string" && rawPrompts.trim())
    prompts = [rawPrompts];
  else if (rawPrompts && typeof rawPrompts === "object") {
    const slot = rawPrompts.slots;
    if (Array.isArray(slot))
      prompts = slot.map((entry) => String(entry ?? ""));
  }
  return {
    name: cardName,
    stKey: promptHit?.key ?? prefixHit?.key ?? slotHit?.key ?? null,
    prompts,
    activeSlot: Number(slotHit?.value ?? 0) || 0,
    prefix: typeof prefixHit?.value === "string" ? prefixHit.value : null,
    replacements,
    filters
  };
}

// src/frontend.ts
var pendingCharacters = new Map;
function requestIdSafe() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
var STYLES = `
.iai-root { display: flex; flex-direction: column; gap: 10px; padding: 12px; color: var(--lumiverse-text); }
.iai-general { display: flex; flex-direction: column; gap: 10px; }
.iai-tabstrip { display: flex; gap: 6px; flex-wrap: wrap; }.iai-tab {
  padding: 5px 10px; cursor: pointer; font-size: 12px;
  background: var(--lumiverse-fill); color: var(--lumiverse-text-muted);
  border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius);
}
.iai-tab.active { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
/* In-panel name dialog. Window.prompt is suppressed inside the host shell, so
   saving a preset needed a real dialog rather than a browser one. */
.iai-modalback { position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; padding: 20px; }
.iai-modal { width: min(380px, 100%); display: flex; flex-direction: column; gap: 9px; padding: 13px; box-sizing: border-box; background: var(--lumiverse-bg-elevated,#1c1c1f); border: 1px solid var(--lumiverse-border); border-radius: calc(var(--lumiverse-radius) + 2px); box-shadow: 0 16px 48px rgba(0,0,0,.55); }

/* ---- the sidebar gallery tab ----
   A drawer tab is inside the layout, so the chat column makes room for it and
   the image never has to hover over the text. Nothing here sets a width: the
   drawer does, and the stage fills it. */
.iasg-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: #0b0b0b; color: #e8e8e8; }
.iasg-head { display: flex; align-items: center; gap: 8px; padding: 7px 10px; flex: 0 0 auto;
  background: linear-gradient(90deg, #1b1410, #12100d); border-bottom: 1px solid rgba(255,255,255,.1); }
.iasg-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iasg-count { font-size: 10px; color: #a7a7a7; flex: 0 0 auto; }
.iasg-btn { background: #2a1d14; border: 1px solid #6d4c2a; color: #f0d3ac; border-radius: 6px;
  padding: 3px 8px; font-size: 11px; cursor: pointer; flex: 0 0 auto; }
.iasg-btn:hover { background: #3a2718; }
.iasg-auto { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: #f0d3ac; cursor: pointer; white-space: nowrap; flex: 0 0 auto; user-select: none; }
.iasg-auto .iasg-auto-box { margin: 0; accent-color: #c2803c; cursor: pointer; }
.iasg-auto-on { font-size: 9px; padding: 0 5px; border-radius: 999px; color: #0b0b0b; background: #c2803c; font-weight: 700; }
.iasg-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* Grid mode scrolls; stage mode must not, or the image gets a scrollbar it can
   never use. */
.iasg-body.iasg-grid { overflow-y: auto; display: grid; align-content: start;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; padding: 8px; }
.iasg-body.iasg-stage-body { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
/* The stage sizes itself from the picture (see viewer.ts); the sidebar only has
   to give it a box to be centred in. Do not set flex here: forcing it to grow
   put a landscape picture in a taller black frame, which is the wasted space. */
.iasg-stage-body .iav-stage { min-height: 0; }
/* In the drawer the chrome is always visible: there is no window to hover into,
   and the arrows are the main way through the set. */
.iasg-root .iav-head { display: none; }
.iasg-root .iav-nav, .iasg-root .iav-play, .iasg-root .iav-zoom-badge { opacity: 1; }
.iasg-root .iav-foot { flex-wrap: wrap; }
.iasg-root .iav-foot .iav-count { flex: 1 1 100%; white-space: normal; }
.iai-card {
  display: flex; flex-direction: column; gap: 10px; padding: 12px;
  background: var(--lumiverse-fill-subtle); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius);
}
.iai-title { font-weight: 600; }
.iai-row { display: flex; align-items: center; gap: 8px; }
.iai-row > label { flex: 1; }
.iai-field { display: flex; flex-direction: column; gap: 4px; }
.iai-field > span { font-size: 12px; color: var(--lumiverse-text-muted); }
.iai-input, .iai-select, .iai-area {
  width: 100%; padding: 6px 10px; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius); font-family: inherit;
}
.iai-area { min-height: 90px; resize: vertical; font-family: var(--lumiverse-font-mono); font-size: 12px; }
.iai-btn {
  padding: 5px 10px; cursor: pointer; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius);
}
.iai-btn:hover { background: var(--lumiverse-bg-elevated); }
.iai-btn.primary { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
.iai-btn.danger { color: var(--lumiverse-danger); border-color: var(--lumiverse-danger); }
.iai-hint { font-size: 12px; color: var(--lumiverse-text-muted); }
.iai-scope-section { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
.iai-scope-head {
  display: flex; align-items: center; gap: 8px; padding: 5px 2px;
  border-bottom: 1px solid var(--lumiverse-border);
}
.iai-scope-head > b { font-size: 12px; }
.iai-scope-head > .iai-hint { flex: 1; min-width: 0; text-align: right; }
/* Icon action buttons on a rule card, like the SillyTavern originals. */
.iai-actions { display: flex; align-items: center; gap: 3px; margin-left: auto; }
.iai-icon {
  width: 26px; height: 24px; padding: 0; display: inline-flex;
  align-items: center; justify-content: center; cursor: pointer;
  font-size: 13px; line-height: 1; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-icon:hover { background: var(--lumiverse-bg-elevated); border-color: var(--lumiverse-primary); }
.iai-icon.danger:hover { border-color: var(--lumiverse-danger); }
.iai-item.off { opacity: .55; }
.iai-item.off .name { text-decoration: line-through; }
/* Per-message generate button injected into the host's action row. */
.iai-msg-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0; margin: 0 2px; cursor: pointer;
  font-size: 12px; line-height: 1; color: var(--lumiverse-text-muted);
  background: transparent; border: 1px solid transparent; border-radius: 4px;
}
.iai-msg-btn:hover { color: var(--lumiverse-primary); border-color: var(--lumiverse-border); background: var(--lumiverse-fill); }
.iai-list { display: flex; flex-direction: column; gap: 6px; }
.iai-item {
  display: flex; flex-direction: column; gap: 4px; padding: 8px;
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-item .head { display: flex; align-items: center; gap: 8px; }
.iai-item .head .name { flex: 1; font-weight: 600; font-size: 13px; }
/* A collapsible group in the scene library: 50 outfits under one character must
   not turn the list into a wall of text. The summary line stays visible when
   collapsed and carries the character's own definition. It is built as stacked
   layers - name on its own full-width line, then the meta pills, then the
   definition - because one long row crushed the name to "Ko..." on a narrow
   drawer. */
.iai-group { display: flex; flex-direction: column; gap: 6px; }
.iai-group-head {
  display: flex; flex-direction: column; gap: 5px; padding: 7px 8px; cursor: pointer;
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-group-head:hover { border-color: var(--lumiverse-primary); }
.iai-group-top { display: flex; align-items: center; gap: 6px; }
.iai-group-top .caret { flex: 0 0 auto; width: 12px; text-align: center; font-size: 10px; color: var(--lumiverse-text-muted); }
.iai-group-top .name { flex: 1 1 auto; min-width: 0; font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iai-group-top .iai-actions { margin-left: 0; flex: 0 0 auto; }
.iai-group-top .iai-btn { padding: 2px 7px; font-size: 11px; white-space: nowrap; }
.iai-group-top .iai-icon { width: 24px; height: 22px; }
.iai-group-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; padding-left: 18px; }
.iai-group-meta .brief { flex: 1 1 100%; min-width: 0; font-size: 11px; color: var(--lumiverse-text-muted); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.iai-group-body { display: flex; flex-direction: column; gap: 6px; padding-left: 14px; border-left: 1px solid var(--lumiverse-border); margin-left: 6px; }
.iai-scene-head { display: flex; gap: 6px; align-items: center; }
.iai-scene-head > input { flex: 1 1 auto; min-width: 0; }
.iai-scene-head > button { flex: 0 0 auto; white-space: nowrap; }
.iai-item .triggers { font-size: 11px; }
.iai-item .meta { font-size: 11px; color: var(--lumiverse-text-muted); }
.iai-pill {
  font-size: 10px; padding: 1px 6px; border-radius: 999px;
  border: 1px solid var(--lumiverse-border); color: var(--lumiverse-text-muted);
}
.iai-ok { color: var(--lumiverse-success); }
.iai-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
.iai-cell { position: relative; aspect-ratio: 1 / 1; overflow: hidden; border-radius: calc(var(--lumiverse-radius) - 2px); border: 1px solid var(--lumiverse-border); }
.iai-thumb { width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; display: block; }
.iai-cell-x {
  position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0;
  font-size: 11px; line-height: 16px; cursor: pointer; color: var(--lumiverse-danger);
  background: var(--lumiverse-bg-elevated); border: 1px solid var(--lumiverse-border); border-radius: 999px;
}
.iai-viewer { display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; padding: 8px; color: var(--lumiverse-text); }
.iai-stage {
  flex: 1; min-height: 0; overflow: auto; display: flex; align-items: center; justify-content: center;
  background: var(--lumiverse-fill-subtle); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-full { max-width: 100%; max-height: 100%; transition: transform .12s ease; transform-origin: center center; }
.iai-studio { display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; min-height: 0; padding: 10px; color: var(--lumiverse-text); box-sizing: border-box; }
/* The host mounts our root inside its own content box, which does not stretch
   its children — without an explicit 100% the panel collapses to content height. */
.iai-studio, .its-player { align-self: stretch; }
.iai-studio-head { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.iai-studio-head > b { flex: 1; }
.iai-studio-tabs { display: flex; gap: 6px; flex: 0 0 auto; }
.iai-studio-tabs .iai-tab { flex: 1; text-align: center; }
.iai-studio-bar { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; font-size: 12px; }
.iai-studio-bar > button { margin-left: auto; }
.iai-studio-gallery { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; align-content: start; }
.iai-studio-cell { margin: 0; display: flex; flex-direction: column; gap: 3px; }
.iai-studio-cell .iai-thumb { height: 110px; }
.iai-studio-cell figcaption { display: flex; gap: 4px; justify-content: flex-end; }
.iai-studio-cell figcaption button { padding: 0 6px; font-size: 11px; }
.iai-studio-chat { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.iai-studio-line { padding: 6px 8px; border-radius: calc(var(--lumiverse-radius) - 2px); }
.iai-studio-line.user { background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border); }
.iai-studio-line.assistant { color: var(--lumiverse-text-muted); }
.iai-studio-foot { display: flex; gap: 6px; align-items: stretch; flex: 0 0 auto; }
.iai-studio-foot > textarea { flex: 1; min-width: 0; min-height: 46px; }
.iai-studio-foot > button { align-self: stretch; }
.iai-err { color: var(--lumiverse-danger); }
`;
var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4 4 3 3-2 4 3"/></svg>';
var GALLERY_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="14" height="12" rx="2"/><path d="M7 4h12a2 2 0 0 1 2 2v10"/><circle cx="7.5" cy="11" r="1.3"/><path d="m3.5 17 4-3 3 2 2-1.5 4.5 3"/></svg>';
var REPLACE_MODES = ["first", "all", "first_full"];
var MATCH_MODES = ["OR", "AND", "XOR", "NOR", "CHILD"];
function setup(ctx) {
  const removeStyle = ctx.dom.addStyle(STYLES);
  const tab = ctx.ui.registerDrawerTab({
    id: "ikarus_auto_image_tab",
    title: "Ikarus Auto Image",
    shortName: "AutoImg",
    description: "Pic-tag prompts, replacements, filters and per-character prompts",
    keywords: ["image", "sd", "pic", "prompt", "danbooru", "tags"],
    iconSvg: ICON
  });
  const root = document.createElement("div");
  root.className = "iai-root";
  tab.root.appendChild(root);
  const viewerTab = ctx.ui.registerDrawerTab({
    id: "ikarus_auto_image_gallery",
    title: "Ikarus Image Gallery",
    shortName: "Gallery",
    headerTitle: "Gallery",
    description: "Full-size image viewer for this chat, inside the sidebar",
    keywords: ["gallery", "image", "viewer", "slideshow", "zoom", "preview"],
    iconSvg: GALLERY_ICON
  });
  const viewerTabRoot = document.createElement("div");
  viewerTabRoot.className = "iai-root";
  viewerTab.root.appendChild(viewerTabRoot);
  let state = {
    settings: structuredClone(DEFAULT_SETTINGS),
    chatId: null,
    charId: null,
    charName: null,
    charAvatar: null,
    imageConnections: [],
    textConnections: [],
    presetOptions: [],
    gallery: []
  };
  let activeTab = "global";
  let ruleView = "replacements";
  let sceneExpanded = new Set;
  let sceneSearch = "";
  let notice = "";
  let busy = false;
  let directNotice = "";
  let catalogKey = "";
  let catalogKind = "";
  let catalogLoading = false;
  let catalogRequestKey = "";
  let catalogError = "";
  let directDraft = null;
  let directDraftSource = "";
  const catalog = {
    models: [],
    vaes: [],
    samplers: [],
    schedulers: [],
    presets: [],
    textEncoders: [],
    loras: [],
    checkpoints: [],
    unets: [],
    currentModel: "",
    error: ""
  };
  const editing = { replacement: null, filter: null };
  let repFilter = "";
  let sceneEntries = [];
  let sceneLastPrompts = [];
  let sceneManual = false;
  let testerPrompt = "";
  let testerNegative = "";
  let testerOutput = null;
  let testerNegativeOutput = "";
  const s = () => state.settings;
  const settingsListeners = new Set;
  function onSettingsChanged(listener) {
    settingsListeners.add(listener);
    return () => settingsListeners.delete(listener);
  }
  function notifySettingsChanged() {
    for (const listener of [...settingsListeners]) {
      try {
        listener();
      } catch {}
    }
  }
  function mergeSettings(base, patch) {
    const out = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      const current = out[key];
      const bothObjects = value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object" && !Array.isArray(current);
      out[key] = bothObjects ? mergeSettings(current, value) : value;
    }
    return out;
  }
  function reloadState() {
    ctx.sendToBackend({ type: "hello", chatId: state.chatId });
  }
  const pendingSaves = new Map;
  let saveRevision = 0;
  let saveError = "";
  function save(patch) {
    state.settings = mergeSettings(state.settings, patch);
    const revision = ++saveRevision;
    pendingSaves.set(revision, { patch, resolve: () => {
      return;
    } });
    window.setTimeout(() => pendingSaves.delete(revision), 30000);
    ctx.sendToBackend({
      type: "save_settings",
      patch,
      revision,
      requestId: requestIdSafe()
    });
    notifySettingsChanged();
  }
  function persistScene() {
    if (!state.chatId)
      return;
    ctx.sendToBackend({
      type: "scene_save",
      chatId: state.chatId,
      entries: sceneEntries,
      lastPrompts: sceneLastPrompts,
      manual: sceneManual
    });
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls)
      node.className = cls;
    if (text !== undefined)
      node.textContent = text;
    return node;
  }
  function askName(title, initial, confirmLabel) {
    return new Promise((resolve) => {
      const back = el("div", "iai-modalback");
      const box = el("div", "iai-modal");
      box.appendChild(el("div", "iai-title", title));
      const input = el("input", "iai-input");
      input.value = initial;
      input.placeholder = "Name";
      box.appendChild(input);
      const foot = el("div", "iai-row");
      const done = (value) => {
        back.remove();
        resolve(value);
      };
      foot.append(button(confirmLabel, () => done(input.value.trim() || null), "primary"), button("Cancel", () => done(null)));
      box.appendChild(foot);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          done(input.value.trim() || null);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          done(null);
        }
      });
      back.appendChild(box);
      back.addEventListener("click", (event) => {
        if (event.target === back)
          done(null);
      });
      document.body.appendChild(back);
      input.focus();
      input.select();
    });
  }
  function askTokenValue(title, initial, allowDelete) {
    return new Promise((resolve) => {
      const back = el("div", "iai-modalback");
      const box = el("div", "iai-modal");
      box.appendChild(el("div", "iai-title", title));
      const input = el("input", "iai-input");
      input.value = initial;
      input.placeholder = "Value";
      box.appendChild(input);
      const foot = el("div", "iai-row");
      foot.style.flexWrap = "wrap";
      const done = (value) => {
        back.remove();
        resolve(value);
      };
      foot.appendChild(button("Set", () => done({ value: input.value.trim() }), "primary"));
      if (allowDelete)
        foot.appendChild(button("Delete", () => done({ remove: true }), "danger"));
      foot.appendChild(button("Cancel", () => done(null)));
      box.appendChild(foot);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          done({ value: input.value.trim() });
        }
        if (event.key === "Escape") {
          event.preventDefault();
          done(null);
        }
      });
      back.appendChild(box);
      back.addEventListener("click", (event) => {
        if (event.target === back)
          done(null);
      });
      document.body.appendChild(back);
      input.focus();
      input.select();
    });
  }
  function optionFor(value, label) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    return opt;
  }
  function shortPath(path) {
    const parts = String(path ?? "").split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(path ?? "");
  }
  function blankDirectPreset() {
    return {
      id: `direct_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: "",
      apiUrl: catalog.currentModel ? s().direct.browseUrl : s().direct.presets[0]?.apiUrl ?? "",
      kind: "sdapi",
      model: "",
      forgePreset: "",
      vae: "",
      modules: [],
      width: 1024,
      height: 1024,
      steps: 24,
      cfg: 4.5,
      dcfg: 0,
      sampler: "",
      scheduler: "",
      clipSkip: 1,
      positiveHead: "",
      negativeHead: "",
      negative: "",
      options: {},
      workflow: "",
      vars: {}
    };
  }
  function card(titleText) {
    const node = el("div", "iai-card");
    if (titleText)
      node.appendChild(el("div", "iai-title", titleText));
    return node;
  }
  function field(label, node, hint) {
    const wrap = el("div", "iai-field");
    wrap.appendChild(el("span", undefined, label));
    wrap.appendChild(node);
    if (hint)
      wrap.appendChild(el("div", "iai-hint", hint));
    return wrap;
  }
  function textInput(value, commit, mono = false) {
    const input = el("input", mono ? "iai-input mono" : "iai-input");
    input.value = value;
    input.addEventListener("change", () => commit(input.value));
    return input;
  }
  function area(value, commit) {
    const node = el("textarea", "iai-area");
    node.value = value;
    node.addEventListener("change", () => commit(node.value));
    return node;
  }
  function numberInput(value, commit, min = 0, max) {
    const input = el("input", "iai-input");
    input.type = "number";
    input.min = String(min);
    if (typeof max === "number")
      input.max = String(max);
    input.value = String(value);
    input.addEventListener("change", () => {
      const next = Number(input.value);
      if (!Number.isFinite(next)) {
        commit(value);
        return;
      }
      const floored = Math.max(min, next);
      commit(typeof max === "number" ? Math.min(max, floored) : floored);
    });
    return input;
  }
  function fieldModePicker(value, commit) {
    const FieldModes = ["tags", "caption", "krea2"];
    const wrap = el("div", "iai-row");
    for (const mode of FieldModes) {
      const active = mode === value;
      const node = el("button", `iai-tab${active ? " active" : ""}`, mode);
      node.title = mode === "tags" ? "Use each rule’s Replacement column" : mode === "caption" ? "Use each rule’s Caption variant column" : "Use each rule’s Krea variant column";
      node.addEventListener("click", () => commit(mode));
      wrap.appendChild(node);
    }
    wrap.appendChild(el("span", "iai-pill", `active: ${value}`));
    return wrap;
  }
  function selectInput(value, options, commit) {
    const node = el("select", "iai-select");
    for (const option of options) {
      const opt = el("option");
      opt.value = option;
      opt.textContent = option;
      node.appendChild(opt);
    }
    node.value = value;
    node.addEventListener("change", () => commit(node.value));
    return node;
  }
  function toggleRow(label, checked, commit) {
    const row = el("div", "iai-row");
    row.appendChild(el("label", undefined, label));
    const box = el("input");
    box.type = "checkbox";
    box.checked = checked;
    box.addEventListener("change", () => commit(box.checked));
    row.appendChild(box);
    return row;
  }
  function button(label, onClick, variant) {
    const node = el("button", variant ? `iai-btn ${variant}` : "iai-btn", label);
    node.addEventListener("click", onClick);
    return node;
  }
  function renderTabStrip() {
    const wrap = el("div");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;";
    const strip = el("div", "iai-tabstrip");
    const tabs = [
      ["global", "Global"],
      ["character", state.charName ? state.charName : "Character"]
    ];
    for (const [key, label] of tabs) {
      const node = el("button", key === activeTab ? "iai-tab active" : "iai-tab", label);
      if (key === "character" && !state.charId)
        node.title = "Open a chat to edit this card’s rules and prompt";
      node.addEventListener("click", () => {
        activeTab = key;
        render();
      });
      strip.appendChild(node);
    }
    wrap.appendChild(strip);
    return wrap;
  }
  function clearCatalog() {
    catalog.models = [];
    catalog.vaes = [];
    catalog.samplers = [];
    catalog.schedulers = [];
    catalog.presets = [];
    catalog.textEncoders = [];
    catalog.loras = [];
    catalog.checkpoints = [];
    catalog.unets = [];
    catalog.currentModel = "";
    catalog.error = "";
  }
  function renderDirectCard() {
    const direct = s().direct;
    const wrap = card("Image backend (direct)");
    function ensureCatalog(preset, urlOverride) {
      const kind = preset?.kind === "comfy" ? "comfy" : "sdapi";
      const url = urlOverride ?? preset?.apiUrl ?? s().direct.browseUrl ?? "";
      if (!url)
        return;
      const key = `${kind}|${url}`;
      if (key === catalogKey)
        return;
      if (catalogKind && catalogKind !== kind)
        clearCatalog();
      catalogLoading = true;
      catalogKind = kind;
      catalogKey = key;
      catalogError = "";
      catalogRequestKey = requestId();
      ctx.sendToBackend({
        type: "direct_catalog",
        requestId: catalogRequestKey,
        url,
        kind
      });
    }
    const toggle = el("input");
    toggle.type = "checkbox";
    toggle.checked = direct.enabled;
    toggle.addEventListener("change", () => {
      save({ direct: { ...s().direct, enabled: toggle.checked } });
      render();
    });
    const toggleRow = el("div", "iai-row");
    toggleRow.append(toggle, el("span", undefined, "Bypass Lumiverse and do image generation directly to the image backend"));
    wrap.appendChild(field("Direct generation", toggleRow, "Bypass Lumiverse image generation and talk straight to your own server (Forge Neo, ComfyUI). Each preset holds one server + its settings."));
    const pick = el("select", "iai-select");
    const none = el("option");
    none.value = "";
    none.textContent = direct.presets.length ? "-- Use the direct preset --" : "-- No presets yet --";
    pick.appendChild(none);
    for (const preset of direct.presets) {
      const opt = el("option");
      opt.value = preset.id;
      opt.textContent = `${preset.name}${preset.model ? ` · ${preset.model}` : ""}`;
      pick.appendChild(opt);
    }
    pick.value = direct.activePresetId;
    pick.addEventListener("change", () => {
      save({ direct: { ...s().direct, activePresetId: pick.value } });
      render();
    });
    wrap.appendChild(field("Preset in use", pick, "An “anima” preset, a “krea2” preset, etc. Each one carries its own checkpoint, sampler and steps."));
    const directNow = s().direct;
    const sizeRow = el("div", "iai-row");
    const sizeNumber = (value, commit) => {
      const input = el("input", "iai-input");
      input.type = "number";
      input.min = "64";
      input.max = "4096";
      input.step = "64";
      input.value = String(value);
      input.addEventListener("change", () => {
        const parsed = Number(input.value);
        commit(Number.isFinite(parsed) ? Math.min(4096, Math.max(64, parsed)) : 1024);
      });
      return input;
    };
    sizeRow.append(sizeNumber(directNow.width, (n) => {
      save({ direct: { ...s().direct, width: n } });
      render();
    }), el("span", undefined, "×"), sizeNumber(directNow.height, (n) => {
      save({ direct: { ...s().direct, height: n } });
      render();
    }));
    const presets1024 = el("div", "iai-row");
    for (const [label, w, h] of [["Portrait 832×1216", 832, 1216], ["Landscape 1216×832", 1216, 832], ["Square 1024×1024", 1024, 1024]]) {
      presets1024.appendChild(button(label, () => {
        save({ direct: { ...s().direct, width: w, height: h } });
        render();
      }));
    }
    const rotationSelect = selectInput(String(directNow.masterRotation ?? 0), ["0", "90", "180", "270"], (v) => save({ direct: { ...s().direct, masterRotation: Number(v) } }));
    sizeRow.appendChild(el("span", undefined, "rotation"));
    sizeRow.appendChild(rotationSelect);
    wrap.appendChild(field("Size (all presets)", sizeRow, "Shared by every preset, so changing it once changes the picture size everywhere. Presets keep their own size only as a fallback."));
    wrap.appendChild(presets1024);
    const active = direct.presets.find((preset) => preset.id === direct.activePresetId);
    const storedJson = active ? JSON.stringify(active) : "";
    if (!directDraft || directDraftSource !== storedJson || active && directDraft.id !== active.id) {
      directDraft = active ? JSON.parse(storedJson) : blankDirectPreset();
      directDraftSource = storedJson;
    }
    if (!active && directDraft && !directDraft.apiUrl) {
      directDraft.apiUrl = directDraft.kind === "comfy" ? s().direct.browseUrl || "" : s().direct.presets[0]?.apiUrl ?? s().direct.browseUrl ?? "";
    }
    const edit = directDraft;
    if (direct.enabled)
      ensureCatalog(edit);
    const nameInput = textInput(edit.name, (v) => {
      edit.name = v;
    });
    const urlInput = textInput(edit.apiUrl, (v) => {
      edit.apiUrl = v;
      ensureCatalog(edit, v);
    });
    urlInput.placeholder = "http://127.0.0.1:7860";
    const modelSelect = el("select", "iai-select");
    const modelCustom = textInput(edit.model, (v) => {
      edit.model = v;
    });
    modelCustom.placeholder = "unet_DeltaMix 3.8B V8";
    const vaeSelect = el("select", "iai-select");
    const teSelect = el("select", "iai-select");
    const note = el("div", "iai-hint");
    const samplerSelect = el("select", "iai-select");
    samplerSelect.appendChild(optionFor("", "(backend default)"));
    const schedulerSelect = el("select", "iai-select");
    schedulerSelect.appendChild(optionFor("", "(backend default)"));
    samplerSelect.value = edit.sampler;
    schedulerSelect.value = edit.scheduler;
    samplerSelect.addEventListener("change", () => {
      edit.sampler = samplerSelect.value;
    });
    schedulerSelect.addEventListener("change", () => {
      edit.scheduler = schedulerSelect.value;
    });
    function fillSamplers() {
      for (const [select, values, current] of [
        [samplerSelect, catalog.samplers, edit.sampler],
        [schedulerSelect, catalog.schedulers, edit.scheduler]
      ]) {
        select.textContent = "";
        select.appendChild(optionFor("", "(backend default)"));
        for (const name of values)
          select.appendChild(optionFor(name, name));
        if (current && !values.includes(current)) {
          select.appendChild(optionFor(current, `${current} (not listed)`));
        }
        select.value = current;
      }
    }
    fillSamplers();
    function fillCatalog() {
      modelSelect.textContent = "";
      modelSelect.appendChild(optionFor("", "(current / unchanged)"));
      for (const model of catalog.models) {
        modelSelect.appendChild(optionFor(model.value, model.title.replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, "")));
      }
      const known = catalog.models.find((model) => model.value === edit.model);
      modelSelect.value = known ? known.value : "";
      modelSelect.onchange = () => {
        edit.model = modelSelect.value;
        modelCustom.value = modelSelect.value;
      };
      vaeSelect.textContent = "";
      vaeSelect.appendChild(optionFor("", "(leave the server’s VAE)"));
      vaeSelect.appendChild(optionFor("Automatic", "Automatic (bake-in)"));
      for (const path of catalog.vaes)
        vaeSelect.appendChild(optionFor(path, shortPath(path)));
      if (edit.vae && edit.vae !== "Automatic" && !catalog.vaes.includes(edit.vae)) {
        vaeSelect.appendChild(optionFor(edit.vae, `${shortPath(edit.vae)} (not listed)`));
      }
      vaeSelect.value = edit.vae === "" ? "" : edit.vae;
      vaeSelect.onchange = () => {
        edit.vae = vaeSelect.value;
      };
      const current = edit.modules ?? [];
      teSelect.textContent = "";
      teSelect.appendChild(optionFor("", "(none — the model’s own)"));
      for (const path of catalog.textEncoders)
        teSelect.appendChild(optionFor(path, shortPath(path)));
      for (const path of current) {
        if (!catalog.textEncoders.includes(path)) {
          teSelect.appendChild(optionFor(path, `${shortPath(path)} (not listed)`));
        }
      }
      teSelect.multiple = false;
      teSelect.value = current[0] ?? "";
      teSelect.onchange = () => {
        const picked = teSelect.value;
        edit.modules = picked ? [picked, ...current.filter((m) => /vae/i.test(m))] : current.filter((m) => /vae/i.test(m));
      };
      const listed = catalog.models.length + catalog.samplers.length + catalog.schedulers.length + catalog.vaes.length;
      note.textContent = listed ? `Loaded ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers, ${catalog.schedulers.length} schedulers, ${catalog.vaes.length} VAEs, ${catalog.textEncoders.length} text encoders.` : "No lists loaded yet — press “Read backend” to fetch this server’s models, samplers, VAEs and text encoders.";
    }
    fillCatalog();
    const moduleList = el("div", "iai-hint");
    const paintModules = () => {
      const list = edit.modules.length ? edit.modules.map(shortPath).join(" + ") : "(none — the model’s own)";
      moduleList.textContent = `Modules: ${list}`;
    };
    paintModules();
    const number = (value, set, min, max) => {
      const input = el("input");
      input.type = "number";
      input.className = "iai-input";
      input.min = String(min);
      input.max = String(max);
      input.value = String(value);
      input.addEventListener("change", () => {
        const parsed = Number(input.value);
        set(Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : min);
      });
      return input;
    };
    const stepRow = el("div", "iai-row");
    stepRow.append(el("span", undefined, "steps"), number(edit.steps, (n) => {
      edit.steps = n;
    }, 1, 150), el("span", undefined, "cfg"), number(edit.cfg, (n) => {
      edit.cfg = n;
    }, 0, 30));
    if (edit.dcfg > 0 || /krea|anima|dpm/i.test(edit.sampler)) {
      stepRow.append(el("span", undefined, "dcfg"), number(edit.dcfg, (n) => {
        edit.dcfg = n;
      }, 0, 30));
    }
    if (edit.clipSkip > 1 || /krea|anima|illustrious|pony/i.test(edit.sampler + edit.model)) {
      stepRow.append(el("span", undefined, "clip"), number(edit.clipSkip, (n) => {
        edit.clipSkip = n;
      }, 1, 12));
    }
    const negativeInput = textInput(edit.negative, (v) => {
      edit.negative = v;
    });
    const browseBtn = button("Read backend", async () => {
      directNotice = "Reading backend…";
      catalogKey = "";
      catalogError = "";
      ensureCatalog(edit);
      render();
    });
    const testBtn = button("Test preset", () => {
      if (!active) {
        directNotice = "!Save the preset first.";
        render();
        return;
      }
      directNotice = "Testing…";
      render();
      ctx.sendToBackend({
        type: "direct_test",
        requestId: requestId(),
        id: active.id
      });
    });
    const saveBtn = button("Save preset", () => {
      if (!edit.name.trim()) {
        directNotice = "!Give the preset a name.";
        render();
        return;
      }
      const preset = { ...edit, name: edit.name.trim() };
      ctx.sendToBackend({ type: "direct_save_preset", preset });
      const list = (s().direct.presets ?? []).slice();
      const index = list.findIndex((item) => item.id === preset.id);
      if (index === -1)
        list.push(preset);
      else
        list[index] = preset;
      save({ direct: { ...s().direct, presets: list, activePresetId: preset.id } });
      directDraft = null;
      directDraftSource = "";
      directNotice = `Preset “${preset.name}” saved.`;
      render();
    }, "primary");
    const deleteBtn = button("Delete", () => {
      if (!active)
        return;
      ctx.sendToBackend({ type: "direct_delete_preset", id: active.id });
      save({
        direct: {
          ...s().direct,
          presets: (s().direct.presets ?? []).filter((item) => item.id !== active.id),
          activePresetId: ""
        }
      });
      directNotice = "Preset deleted.";
      render();
    }, "danger");
    const buttons = el("div", "iai-row");
    buttons.append(browseBtn, testBtn, saveBtn, deleteBtn);
    const providerSelect = el("select", "iai-select");
    for (const [value, label] of [
      ["sdapi", "Forge Neo / A1111"],
      ["fakeforgeneo", "FakeForgNeo (testing provider)"],
      ["comfy", "ComfyUI"]
    ]) {
      providerSelect.appendChild(optionFor(value, label));
    }
    providerSelect.value = edit.kind === "fakeforgeneo" ? "fakeforgeneo" : edit.kind === "comfy" ? "comfy" : "sdapi";
    providerSelect.addEventListener("change", () => {
      edit.kind = providerSelect.value;
      catalogKey = "";
      catalogError = "";
      ensureCatalog(edit);
      render();
    });
    const isComfy = edit.kind === "comfy";
    const body = el("div", "iai-direct");
    nameInput.placeholder = "Name for the preset";
    body.appendChild(field("Name", nameInput));
    body.appendChild(field("Provider", providerSelect));
    urlInput.placeholder = isComfy ? "http://127.0.0.1:8188" : "http://127.0.0.1:7860";
    body.appendChild(field("Backend URL", urlInput));
    if (isComfy) {
      const comfyPick = (options, current, set, placeholder = "") => {
        const row = el("div", "iai-row");
        const select = el("select", "iai-select");
        select.appendChild(optionFor("", options.length ? "(pick)" : "(none listed)"));
        for (const name of options)
          select.appendChild(optionFor(name, shortPath(name)));
        if (current && !options.includes(current))
          select.appendChild(optionFor(current, current));
        select.value = current;
        const input = textInput(current, (v) => {
          set(v);
          select.value = options.includes(v) ? v : "";
        });
        input.placeholder = placeholder;
        input.style.flex = "1 1 80px";
        select.style.flex = "1 1 110px";
        select.onchange = () => {
          if (!select.value)
            return;
          set(select.value);
          input.value = select.value;
        };
        row.append(select, input);
        return row;
      };
      const comfySampling = el("div", "iai-row");
      comfySampling.append(el("span", undefined, "steps"), number(edit.steps, (n) => {
        edit.steps = n;
      }, 1, 150), el("span", undefined, "cfg"), number(edit.cfg, (n) => {
        edit.cfg = n;
      }, 0, 30));
      body.appendChild(field("Model", comfyPick([...catalog.checkpoints, ...catalog.unets], edit.model, (v) => {
        edit.model = v;
      }, "%model% value")));
      body.appendChild(field("VAE", comfyPick(catalog.vaes, edit.vae, (v) => {
        edit.vae = v;
      }, "%vae% value")));
      body.appendChild(field("Sampling", comfySampling));
      body.appendChild(field("Sampler", comfyPick(catalog.samplers, edit.sampler, (v) => {
        edit.sampler = v;
      }, "%sampler% value")));
      body.appendChild(field("Scheduler", comfyPick(catalog.schedulers, edit.scheduler, (v) => {
        edit.scheduler = v;
      }, "%scheduler% value")));
      body.appendChild(field("Negative prompt", negativeInput));
      const workflowInput = area(String(edit.workflow ?? ""), (v) => {
        edit.workflow = v;
      });
      workflowInput.style.minHeight = "200px";
      workflowInput.placeholder = `{
  "3": { "class_type": "KSampler", "inputs": { "seed": "%seed%", "steps": "%steps%", "cfg": "%cfg%", "sampler_name": "%sampler%", "scheduler": "%scheduler%", "denoise": 1, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } },
  "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "%prompt%", "clip": ["4", 1] } },
  "7": { "class_type": "CLIPTextEncode", "inputs": { "text": "%negative%", "clip": ["4", 1] } },
  "5": { "class_type": "EmptyLatentImage", "inputs": { "width": "%width%", "height": "%height%", "batch_size": 1 } }
}`;
      body.appendChild(field("Workflow (API format)", workflowInput));
      const COMFY_TEMPLATE_CHECKPOINT = JSON.stringify({
        "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "%model%" } },
        "6": { class_type: "CLIPTextEncode", inputs: { text: "%prompt%", clip: ["4", 1] } },
        "7": { class_type: "CLIPTextEncode", inputs: { text: "%negative%", clip: ["4", 1] } },
        "5": { class_type: "EmptyLatentImage", inputs: { width: "%width%", height: "%height%", batch_size: 1 } },
        "3": { class_type: "KSampler", inputs: { seed: "%seed%", steps: "%steps%", cfg: "%cfg%", sampler_name: "%sampler%", scheduler: "%scheduler%", denoise: 1, model: ["4", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0] } },
        "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
        "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ikarus" } }
      });
      const COMFY_TEMPLATE_ANIMA = JSON.stringify({
        "1": { class_type: "UNETLoader", inputs: { unet_name: "%model%", weight_dtype: "default" } },
        "2": { class_type: "CLIPLoader", inputs: { clip_name: "%clip%", type: "stable_diffusion", device: "default" } },
        "3": { class_type: "VAELoader", inputs: { vae_name: "%vae%" } },
        "6": { class_type: "CLIPTextEncode", inputs: { text: "%prompt%", clip: ["2", 0] } },
        "7": { class_type: "CLIPTextEncode", inputs: { text: "%negative%", clip: ["2", 0] } },
        "5": { class_type: "EmptyLatentImage", inputs: { width: "%width%", height: "%height%", batch_size: 1 } },
        "4": { class_type: "KSampler", inputs: { seed: "%seed%", steps: "%steps%", cfg: "%cfg%", sampler_name: "%sampler%", scheduler: "%scheduler%", denoise: 1, model: ["1", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0] } },
        "8": { class_type: "VAEDecode", inputs: { samples: ["4", 0], vae: ["3", 0] } },
        "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ikarus" } }
      });
      const templateRow = el("div", "iai-row");
      templateRow.style.flexWrap = "wrap";
      const filePick = document.createElement("input");
      filePick.type = "file";
      filePick.accept = ".json,application/json";
      filePick.style.display = "none";
      filePick.addEventListener("change", () => {
        const file = filePick.files?.[0];
        if (!file)
          return;
        const reader = new FileReader;
        reader.onload = () => {
          workflowInput.value = String(reader.result ?? "");
          edit.workflow = workflowInput.value;
          filePick.value = "";
        };
        reader.readAsText(file);
      });
      templateRow.appendChild(button("Load file", () => filePick.click()));
      templateRow.appendChild(button("Checkpoint template", () => {
        workflowInput.value = COMFY_TEMPLATE_CHECKPOINT;
        edit.workflow = workflowInput.value;
      }));
      templateRow.appendChild(button("Anima template", () => {
        workflowInput.value = COMFY_TEMPLATE_ANIMA;
        edit.workflow = workflowInput.value;
        edit.vars = { clip: "qwen_3_06b_base.safetensors", ...edit.vars ?? {} };
        if (!edit.vae)
          edit.vae = "qwen_image_vae.safetensors";
      }));
      templateRow.appendChild(filePick);
      body.appendChild(templateRow);
      const tokenRow = el("div", "iai-row");
      tokenRow.style.flexWrap = "wrap";
      const insertToken = (token) => {
        const at = workflowInput.selectionStart ?? workflowInput.value.length;
        const end = workflowInput.selectionEnd ?? at;
        workflowInput.value = workflowInput.value.slice(0, at) + token + workflowInput.value.slice(end);
        edit.workflow = workflowInput.value;
        workflowInput.focus();
        workflowInput.setSelectionRange(at + token.length, at + token.length);
      };
      const customTokens = new Set(Object.keys(edit.vars ?? {}));
      for (const match of String(edit.workflow ?? "").matchAll(/%([a-zA-Z_][a-zA-Z0-9_]*)%/g)) {
        if (!BUILTIN_TOKENS.includes(match[1]))
          customTokens.add(match[1]);
      }
      for (const name of BUILTIN_TOKENS) {
        const chip = button(`%${name}%`, () => insertToken(`%${name}%`));
        chip.style.fontFamily = "monospace";
        tokenRow.appendChild(chip);
      }
      for (const name of customTokens) {
        const token = `%${name}%`;
        const value = (edit.vars ?? {})[name];
        const chip = button(value !== undefined ? `${token} = ${value}` : token, () => {
          (async () => {
            const answer = await askTokenValue(`Value for ${token}`, String((edit.vars ?? {})[name] ?? ""), value !== undefined);
            if (answer === null)
              return;
            if (answer.remove) {
              const next = { ...edit.vars ?? {} };
              delete next[name];
              edit.vars = next;
              render();
              return;
            }
            edit.vars = { ...edit.vars ?? {}, [name]: answer.value ?? "" };
            if (!String(workflowInput.value).includes(token))
              insertToken(token);
            render();
          })();
        });
        chip.style.fontFamily = "monospace";
        tokenRow.appendChild(chip);
      }
      body.appendChild(tokenRow);
      const addRow = el("div", "iai-row");
      addRow.style.flexWrap = "wrap";
      addRow.appendChild(button("+ custom token", () => {
        (async () => {
          const raw = await askName("Custom token name", "", "Add");
          if (!raw)
            return;
          const name = raw.replace(/%/g, "").trim();
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
            directNotice = "!Token names use letters, digits and _ only.";
            render();
            return;
          }
          const answer = await askTokenValue(`Value for %${name}%`, String((edit.vars ?? {})[name] ?? ""), (edit.vars ?? {})[name] !== undefined);
          if (answer === null)
            return;
          if (answer.remove) {
            const next = { ...edit.vars ?? {} };
            delete next[name];
            edit.vars = next;
            render();
            return;
          }
          edit.vars = { ...edit.vars ?? {}, [name]: answer.value ?? "" };
          insertToken(`%${name}%`);
          render();
        })();
      }));
      body.appendChild(addRow);
    } else {
      body.appendChild(note);
      body.appendChild(field("Checkpoint", modelSelect));
      body.appendChild(field("Checkpoint (exact name)", modelCustom, "Use this when the list is stale. Must match /sdapi/v1/sd-models exactly."));
      body.appendChild(field("VAE", vaeSelect, "“Automatic” keeps whatever the model bakes in."));
      body.appendChild(field("Text encoder", teSelect, "Forge Neo keeps text encoders and VAEs in the same module folder, so the names look alike. Pick the encoder the checkpoint expects, e.g. a Qwen one for Anima/Illustrious."));
      body.appendChild(field("Sampling", stepRow));
      body.appendChild(field("Sampler", samplerSelect));
      body.appendChild(field("Scheduler", schedulerSelect));
      body.appendChild(field("Positive head", area(edit.positiveHead, (v) => {
        edit.positiveHead = v;
      }), "Goes before the global prefix. Raw text, no comma is added: write your own, or a whole sentence."));
      body.appendChild(field("Negative head", area(edit.negativeHead, (v) => {
        edit.negativeHead = v;
      }), "Goes before the global negative prefix. Order: preset head, global, character."));
      body.appendChild(field("Negative prompt", negativeInput, "Added after the global negative prompt."));
      body.appendChild(el("div", "iai-hint", "Size is set above and applies to every preset."));
    }
    body.appendChild(buttons);
    if (directNotice)
      body.appendChild(el("div", directNotice.startsWith("!") ? "iai-hint iai-warn" : "iai-hint", directNotice.replace(/^!/, "")));
    if (catalog.error)
      body.appendChild(el("div", "iai-hint iai-warn", `Backend: ${catalog.error}`));
    if (catalog.currentModel)
      body.appendChild(el("div", "iai-hint", `Server currently has: ${catalog.currentModel}`));
    if (direct.enabled)
      wrap.appendChild(body);
    else
      wrap.appendChild(el("div", "iai-hint", "Enable direct generation to configure presets."));
    return wrap;
  }
  function renderGeneral() {
    const wrap = el("div", "iai-general");
    const behaviour = card("Behaviour");
    behaviour.appendChild(field("Insert mode", selectInput(s().insertType, Object.values(INSERT_TYPE), (v) => {
      save({ insertType: v });
      render();
    }), s().insertType === "disabled" ? "Disabled: tags are ignored and no prompt is injected." : s().insertType === "replace" ? "The pic tag is replaced by the generated image." : s().insertType === "new" ? "Images are appended below the message." : "Images are attached without rewriting the tag text."));
    behaviour.appendChild(toggleRow("Replace all images at once", s().insertAllAtOnce, (v) => {
      save({ insertAllAtOnce: v });
      render();
    }));
    behaviour.appendChild(el("div", "iai-hint", s().insertAllAtOnce ? "Images appear together when the message is finished, so the chat does not scroll while you read. Slower to show the first picture." : "Images appear one by one as each finishes. Every update makes the host re-render the message, which can scroll you to its end — enable this if that is jarring."));
    const conn = el("select", "iai-select");
    const none = el("option");
    none.value = "";
    none.textContent = "Default image connection";
    conn.appendChild(none);
    for (const connection of state.imageConnections ?? []) {
      const opt = el("option");
      opt.value = connection.id;
      opt.textContent = `${connection.name} (${connection.provider})`;
      conn.appendChild(opt);
    }
    conn.value = s().imageConnectionId;
    conn.addEventListener("change", () => save({ imageConnectionId: conn.value }));
    behaviour.appendChild(field("Image connection", conn));
    const chosenImage = (state.imageConnections ?? []).find((c) => c.id === s().imageConnectionId);
    const imageModels = chosenImage?.models?.length ? chosenImage.models : chosenImage?.model ? [chosenImage.model] : [];
    if (imageModels.length) {
      const modelPick = el("select", "iai-select");
      const inherit = el("option");
      inherit.value = "";
      inherit.textContent = chosenImage?.model ? `Connection default (${chosenImage.model})` : "Connection default";
      modelPick.appendChild(inherit);
      for (const model of imageModels) {
        const opt = el("option");
        opt.value = model;
        opt.textContent = model;
        modelPick.appendChild(opt);
      }
      if (s().imageModel && !imageModels.includes(s().imageModel)) {
        const stale = el("option");
        stale.value = s().imageModel;
        stale.textContent = `${s().imageModel} (not listed by this provider)`;
        modelPick.appendChild(stale);
      }
      modelPick.value = s().imageModel;
      modelPick.addEventListener("change", () => {
        save({ imageModel: modelPick.value });
        render();
      });
      behaviour.appendChild(field("Model", modelPick, `${imageModels.length} model(s) from ${chosenImage?.name ?? "the connection"}.`));
    } else {
      behaviour.appendChild(field("Model", textInput(s().imageModel, (v) => save({ imageModel: v.trim() }), true), chosenImage ? `${chosenImage.name} (${chosenImage.provider}) does not list its models; type one, or leave blank for its default.` : "Pick an image connection first to load its model list."));
    }
    if (imageModels.length) {
      behaviour.appendChild(field("Model (exact id)", textInput(s().imageModel, (v) => save({ imageModel: v.trim() }), true), "Only needed when the list above is out of date."));
    }
    const planner = card("Prompt planner");
    planner.appendChild(el("div", "iai-hint", "The text model that writes image prompts. Kept apart from the image connection: the picture always goes through Lumiverse native image generation, so your sampler, steps, CFG and resolution stay in charge."));
    const plannerConn = el("select", "iai-select");
    const plannerDefault = el("option");
    plannerDefault.value = "";
    plannerDefault.textContent = "Active chat connection";
    plannerConn.appendChild(plannerDefault);
    for (const connection of state.textConnections ?? []) {
      const opt = el("option");
      opt.value = connection.id;
      opt.textContent = `${connection.name} (${connection.provider})`;
      plannerConn.appendChild(opt);
    }
    if (s().planner.connectionId && !(state.textConnections ?? []).some((c) => c.id === s().planner.connectionId)) {
      const stale = el("option");
      stale.value = s().planner.connectionId;
      stale.textContent = "(missing connection — reselect)";
      plannerConn.appendChild(stale);
    }
    plannerConn.value = s().planner.connectionId;
    plannerConn.addEventListener("change", () => {
      save({ planner: { ...s().planner, connectionId: plannerConn.value, model: "" } });
    });
    planner.appendChild(field("Planner connection", plannerConn));
    const chosen = (state.textConnections ?? []).find((c) => c.id === s().planner.connectionId);
    const modelOptions = chosen?.models?.length ? chosen.models : chosen?.model ? [chosen.model] : [];
    if (modelOptions.length) {
      const plannerModel = el("select", "iai-select");
      const blank = el("option");
      blank.value = "";
      blank.textContent = chosen?.model ? `Connection default (${chosen.model})` : "Connection default";
      plannerModel.appendChild(blank);
      for (const model of modelOptions) {
        const opt = el("option");
        opt.value = model;
        opt.textContent = model;
        plannerModel.appendChild(opt);
      }
      plannerModel.value = s().planner.model;
      plannerModel.addEventListener("change", () => save({ planner: { ...s().planner, model: plannerModel.value } }));
      planner.appendChild(field("Planner model", plannerModel));
    } else {
      planner.appendChild(field("Planner model", textInput(s().planner.model, (v) => save({ planner: { ...s().planner, model: v.trim() } }), true), chosen ? "This provider does not list models; type one or leave blank for the connection default." : "Pick a connection first."));
    }
    const plannerPresetSelect = el("select", "iai-select");
    const presetDefault = el("option");
    presetDefault.value = "";
    presetDefault.textContent = "Active chat preset";
    plannerPresetSelect.appendChild(presetDefault);
    for (const preset of state.presetOptions ?? []) {
      const opt = el("option");
      opt.value = preset.id;
      opt.textContent = preset.provider ? `${preset.name} (${preset.provider})` : preset.name;
      plannerPresetSelect.appendChild(opt);
    }
    plannerPresetSelect.value = s().planner.presetId;
    plannerPresetSelect.addEventListener("change", () => save({ planner: { ...s().planner, presetId: plannerPresetSelect.value } }));
    planner.appendChild(field("Planner preset", plannerPresetSelect, "The preset’s system blocks and world info are assembled, then the planner instructions are appended last so the JSON format always wins."));
    if (state.presetOptionsNote) {
      planner.appendChild(el("div", "iai-hint iai-err", state.presetOptionsNote));
    } else if (!state.presetOptions.length) {
      planner.appendChild(el("div", "iai-hint", "No presets listed yet. Press Refresh; if it stays empty, check the Presets permission for this extension."));
    }
    const modeSelect = el("select", "iai-select");
    for (const value of PLANNER_MODES) {
      const opt = el("option");
      opt.value = value;
      opt.textContent = value === "custom" ? "Assemble with the chosen preset" : "Host default (no preset assembly)";
      modeSelect.appendChild(opt);
    }
    modeSelect.value = s().planner.mode;
    modeSelect.addEventListener("change", () => save({ planner: { ...s().planner, mode: modeSelect.value } }));
    planner.appendChild(field("Planner mode", modeSelect));
    const sampling = el("div", "iai-row");
    sampling.appendChild(field("Temperature", numberInput(s().planner.temperature, (v) => save({ planner: { ...s().planner, temperature: v } }), 0, 2)));
    sampling.appendChild(field("Max tokens", numberInput(s().planner.maxTokens, (v) => save({ planner: { ...s().planner, maxTokens: v } }), 0), "Empty or 0 = the connection's own limit. No upper cap is applied here."));
    planner.appendChild(sampling);
    planner.appendChild(button("Refresh connections & presets", () => {
      ctx.sendToBackend({ type: "planner_options", requestId: requestId() });
      notice = "Refreshing planner connections and presets…";
      render();
    }));
    if (chosen && !chosen.models.length) {
      planner.appendChild(el("div", "iai-hint", "Model list unavailable for this provider — the connection default will be used."));
    }
    behaviour.appendChild(planner);
    behaviour.appendChild(field("Negative prompt", textInput(s().negativePrompt, (v) => save({ negativePrompt: v })), "Applied to every generated prompt."));
    behaviour.appendChild(field("Max images per message", numberInput(s().maxPerMessage, (v) => save({ maxPerMessage: v }), 1)));
    behaviour.appendChild(toggleRow("Auto-fix malformed pic tags", s().autoFixPicFormat, (v) => save({ autoFixPicFormat: v })));
    behaviour.appendChild(toggleRow("Strip tags after generating", s().autoClean, (v) => save({ autoClean: v })));
    behaviour.appendChild(toggleRow("Hide toast notifications", s().hideToasts, (v) => save({ hideToasts: v })));
    behaviour.appendChild(toggleRow("Filter native /sd prompts", s().filterNativeSd, (v) => save({ filterNativeSd: v })));
    behaviour.appendChild(toggleRow("Wrap /imagine command", s().filterImagine, (v) => save({ filterImagine: v })));
    wrap.appendChild(behaviour);
    wrap.appendChild(renderPrefixCard());
    const mode = card("Generation mode");
    mode.appendChild(field("Mode", selectInput(s().generationMode, ["together", "separate", "standalone"], (v) => {
      save({ generationMode: v });
      render();
    }), s().generationMode === "together" ? 'Together: the roleplay prompt asks the model for [pic prompt="…"] tags, and they become images.' : s().generationMode === "separate" ? "Separate: a second pass scans the finished reply and fills its [image N] slots. The roleplay text is not otherwise touched." : "Standalone: nothing is injected into the roleplay. A separate director asks for prompts on demand and files them in this chat's gallery."));
    mode.appendChild(field("Replacement field", fieldModePicker(s().repFieldMode, (v) => {
      save({ repFieldMode: v });
      render();
    }), "Which column of each rule is written into the prompt. Strict: a rule whose chosen field is empty writes nothing at all, even if another field has text."));
    const presetRow = el("div", "iai-row");
    const presetSelect = el("select", "iai-select");
    const defaultOpt = el("option");
    defaultOpt.value = "";
    defaultOpt.textContent = "-- Default --";
    presetSelect.appendChild(defaultOpt);
    for (const preset of s().presets) {
      const opt = el("option");
      opt.value = preset.id;
      opt.textContent = preset.name;
      presetSelect.appendChild(opt);
    }
    presetSelect.value = s().activePresetId || "";
    presetSelect.addEventListener("change", () => {
      const next = loadPreset(s(), presetSelect.value);
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection });
      render();
    });
    presetRow.appendChild(presetSelect);
    const savePresetBtn = button("Save preset", async () => {
      const name = await askName("Save prompt preset", "", "Save");
      if (!name?.trim())
        return;
      const result = savePreset(s(), name);
      if (!result.preset)
        return;
      save({ presets: result.settings.presets, activePresetId: result.settings.activePresetId });
      notice = `Preset "${result.preset.name}" saved.`;
      render();
    });
    const deletePresetBtn = button("Delete", () => {
      if (!s().activePresetId) {
        notice = "!No preset selected.";
        render();
        return;
      }
      const next = deletePreset(s(), s().activePresetId);
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection });
      render();
    });
    presetRow.append(savePresetBtn, deletePresetBtn);
    mode.appendChild(field("Prompt preset", presetRow, "A preset stores the whole injection: prompt, regex, position and depth."));
    wrap.appendChild(mode);
    wrap.appendChild(renderDirectCard());
    if (s().generationMode === "standalone") {
      const studio = card("Standalone image studio");
      studio.appendChild(el("div", "iai-hint", "Isolated from the roleplay: it reads chat context on demand and never injects tags or rewrites messages."));
      studio.appendChild(field("Context messages", numberInput(s().standalone.contextSize, (v) => save({ standalone: { ...s().standalone, contextSize: v } }), 0), "0 = the entire chat, N = the last N messages."));
      studio.appendChild(field("Images per request", numberInput(s().standalone.imageCount, (v) => save({ standalone: { ...s().standalone, imageCount: v } }), 1)));
      studio.appendChild(field("Slideshow seconds", numberInput(s().standalone.slideshowSeconds, (v) => save({ standalone: { ...s().standalone, slideshowSeconds: v } }), 1)));
      studio.appendChild(field("Gallery viewer", selectInput(s().standalone.viewerPlacement ?? "float", ["float", "sidebar"], (v) => {
        save({ standalone: { ...s().standalone, viewerPlacement: v } });
      }), "Where clicking a thumbnail opens the image. Sidebar puts it in its own drawer tab, so the chat text makes room instead of the image hovering over it - and the image follows the width you drag the sidebar to."));
      studio.appendChild(field("Additional standalone prompt", area(s().standalone.systemPrompt, (v) => save({ standalone: { ...s().standalone, systemPrompt: v } })), "Appended to the director prompt. Use it to steer tone and avoid unwanted subjects."));
      studio.appendChild(toggleRow("Include the character card", s().standalone.includeCharacterCard, (v) => save({ standalone: { ...s().standalone, includeCharacterCard: v } })));
      studio.appendChild(toggleRow("Include the first message", s().standalone.includeFirstMessage, (v) => save({ standalone: { ...s().standalone, includeFirstMessage: v } })));
      const openRawOutput = openRawOutputModal;
      const launch = el("div", "iai-row");
      launch.appendChild(button("Open standalone studio", () => openStudio(), "primary"));
      launch.appendChild(button("Open gallery centered", () => openGalleryCentered()));
      launch.appendChild(button("Open last raw output", () => void openRawOutput()));
      studio.appendChild(launch);
      wrap.appendChild(studio);
    }
    const fragment = el("div");
    fragment.style.display = "flex";
    fragment.style.flexDirection = "column";
    fragment.style.gap = "10px";
    fragment.appendChild(wrap);
    return fragment;
  }
  function renderActionsCard() {
    const actions = card("Actions");
    const row = el("div", "iai-row");
    row.appendChild(button(busy ? "Working…" : "Generate for last reply", () => runOnLast(false), "primary"));
    row.appendChild(button("Rescan last 3", () => runRescan(3, true)));
    row.appendChild(button("Rescan last 10", () => runRescan(10, true)));
    actions.appendChild(row);
    if (studioBusy()) {
      const line = el("div", "iai-row");
      line.appendChild(el("div", "iai-hint iai-ok", studioProgress()));
      const stopAll = el("button", "iai-btn danger", "Stop");
      stopAll.addEventListener("click", () => {
        ctx.sendToBackend({
          type: "standalone_stop",
          chatId: studioJob?.chatId ?? state.chatId ?? null,
          jobId: studioJob?.id
        });
      });
      line.appendChild(stopAll);
      actions.appendChild(line);
      if (studioJob?.current) {
        actions.appendChild(el("div", "iai-hint", studioJob.current));
      }
    }
    if (state.chatId)
      actions.appendChild(el("div", "iai-hint", `Chat: ${state.chatId}`));
    else
      actions.appendChild(el("div", "iai-hint", "Open a chat to run generation."));
    if (notice) {
      actions.appendChild(el("div", notice.startsWith("!") ? "iai-hint iai-err" : "iai-hint iai-ok", notice.replace(/^!/, "")));
    }
    if (saveError) {
      actions.appendChild(el("div", "iai-hint iai-err", `A save was rejected: ${saveError}`));
    }
    return actions;
  }
  function renderPrefixCard() {
    const box = card("Global prompt prefix & presets");
    box.appendChild(el("div", "iai-hint", "Prepended to every prompt in every chat. The positive goes in first, then the character's own " + '"Appended prefix" from its card, so the character prefix is never replaced. A preset can hold only a ' + "negative or only a positive: the empty side simply adds nothing."));
    const prefixes = ensurePrefixSettings(s().prefixes);
    const live = activePrefixes(prefixes);
    const character = pickByKeys(s().charPrefixes, currentKeys()) ?? "";
    const order = [
      live.positive ? "global positive" : "",
      character.trim() ? "this character's prefix" : "",
      "your prompt"
    ].filter(Boolean).join(" → ");
    box.appendChild(el("div", "iai-hint", `Order: ${order}`));
    box.appendChild(field("Global positive prefix", area(prefixes.positive, (v) => save({ prefixes: { ...ensurePrefixSettings(s().prefixes), positive: v } })), "Joined in front of every prompt, before the character prefix."));
    box.appendChild(field("Global negative prefix", area(prefixes.negative, (v) => save({ prefixes: { ...ensurePrefixSettings(s().prefixes), negative: v } })), "Prepended to the negative above it. Both are kept — the prefix leads, your negative prompt follows."));
    const listHost = el("div", "iai-list");
    const paint = () => {
      listHost.textContent = "";
      const current = ensurePrefixSettings(s().prefixes);
      if (current.presets.length === 0) {
        listHost.appendChild(el("div", "iai-hint", "No prefix presets yet. Fill the boxes above, then save them as one below."));
        return;
      }
      for (const preset of current.presets) {
        const item = el("div", "iai-item");
        const head = el("div", "head");
        head.appendChild(el("span", "name", preset.name || "(unnamed)"));
        if (preset.id === current.activePresetId)
          head.appendChild(el("span", "iai-pill", "active"));
        const actions = el("div", "iai-actions");
        const use = el("button", "iai-btn", "Use");
        use.title = "Copy this preset into the boxes above";
        use.addEventListener("click", () => {
          save({ prefixes: applyPrefixPreset(s(), preset.id).prefixes });
          render();
        });
        actions.appendChild(use);
        head.appendChild(actions);
        item.appendChild(head);
        if (preset.positive.trim())
          item.appendChild(el("div", "meta", `+ ${preset.positive.slice(0, 160)}`));
        if (preset.negative.trim())
          item.appendChild(el("div", "meta", `− ${preset.negative.slice(0, 160)}`));
        listHost.appendChild(item);
      }
    };
    box.appendChild(field("Prefix presets", listHost));
    paint();
    const saveRow = el("div", "iai-row");
    saveRow.appendChild(button("Save current as preset", async () => {
      const name = await askName("Save prefix preset", "", "Save");
      if (!name?.trim())
        return;
      save({ prefixes: savePrefixPreset(s(), name, live).settings.prefixes });
      paint();
    }, "primary"));
    if (prefixes.activePresetId) {
      saveRow.appendChild(button("Update active preset", () => {
        save({ prefixes: updatePrefixPreset(s(), s().prefixes.activePresetId, live).prefixes });
        paint();
      }));
      saveRow.appendChild(button("Delete preset", () => {
        save({ prefixes: deletePrefixPreset(s(), s().prefixes.activePresetId).prefixes });
        paint();
      }, "danger"));
    }
    box.appendChild(saveRow);
    if (prefixes.activePresetId) {
      const active = prefixes.presets.find((entry) => entry.id === prefixes.activePresetId);
      box.appendChild(el("div", "iai-hint", active ? `Editing the boxes changes this generation only — press "Update active preset" to change "${active.name}" too.` : "The preset this pointed at no longer exists; the boxes are still applied."));
    }
    return box;
  }
  function renderPrompt(globalOnly = false) {
    const wrap = el("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.gap = "10px";
    const presets = card("Prompt presets");
    const presetRow = el("div", "iai-row");
    const presetSelect = el("select", "iai-select");
    const defaultOpt = el("option");
    defaultOpt.value = "";
    defaultOpt.textContent = `-- Default -- (${s().presets.length} preset(s) imported)`;
    presetSelect.appendChild(defaultOpt);
    for (const preset of s().presets) {
      const opt = el("option");
      opt.value = preset.id;
      opt.textContent = preset.name;
      presetSelect.appendChild(opt);
    }
    presetSelect.value = s().activePresetId || "";
    presetSelect.addEventListener("change", () => {
      const next = loadPreset(s(), presetSelect.value);
      save({
        presets: next.presets,
        activePresetId: next.activePresetId,
        promptInjection: next.promptInjection
      });
      render();
    });
    presetRow.appendChild(presetSelect);
    presetRow.appendChild(button("Save as preset", async () => {
      const name = await askName("Save prompt preset", "", "Save");
      if (!name?.trim())
        return;
      const result = savePreset(s(), name);
      if (!result.preset)
        return;
      save({ presets: result.settings.presets, activePresetId: result.settings.activePresetId });
      notice = `Preset "${result.preset.name}" saved.`;
      render();
    }));
    presetRow.appendChild(button("Delete preset", () => {
      if (!s().activePresetId) {
        notice = "!Select a preset first.";
        render();
        return;
      }
      const next = deletePreset(s(), s().activePresetId);
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection });
      render();
    }, "danger"));
    presets.appendChild(field("Preset", presetRow, "A preset stores the whole injection: prompt, regex, position and depth."));
    wrap.appendChild(presets);
    const injection = card("Prompt injection");
    injection.appendChild(toggleRow("Enabled", s().promptInjection.enabled, (v) => save({ promptInjection: { enabled: v } })));
    injection.appendChild(field("Position", selectInput(s().promptInjection.position, PROMPT_POSITIONS, (v) => save({ promptInjection: { position: v } })), s().promptInjection.position === "macro" ? "No prompt is injected. Use {{ikarus_image_prompt}} anywhere in your preset." : s().promptInjection.position === "append_user" ? "Appended to the last user turn." : "Inserted as its own message at the given depth from the end."));
    injection.appendChild(field("Depth", numberInput(s().promptInjection.depth, (v) => save({ promptInjection: { depth: v } }), 0)));
    injection.appendChild(field("Tag regex", textInput(s().promptInjection.regex, (v) => save({ promptInjection: { regex: v } }), true), 'The first capture group is used as the image prompt. The built-in fallback also accepts <pic prompt="…"/>.'));
    injection.appendChild(field("Prompt template", area(s().promptInjection.prompt, (v) => save({ promptInjection: { prompt: v } })), "{CharacterPersonalised-prompt} is replaced by the active character slot; {SceneCharacterLibrary} by the scene library."));
    wrap.appendChild(injection);
    const separate = card("Separate mode");
    if (globalOnly && s().generationMode !== "separate") {} else {
      separate.appendChild(toggleRow("Enabled", s().separate.enabled, (v) => save({ separate: { enabled: v } })));
      separate.appendChild(field("Image slots per reply", numberInput(s().separate.imageCount, (v) => save({ separate: { imageCount: v } }), 1)));
      separate.appendChild(field("Context messages", numberInput(s().separate.contextSize, (v) => save({ separate: { contextSize: v } }), 0), "0 sends the whole preceding chat."));
      separate.appendChild(field("Slot instruction", area(s().separate.slotPrompt, (v) => save({ separate: { slotPrompt: v } })), "{{image_count}} and {{image_slots}} are filled in before injection."));
      wrap.appendChild(separate);
    }
    if (!globalOnly) {
      const tester = card("Prompt processing tester");
      tester.appendChild(el("div", "iai-hint", "Runs the current character prefix, replacements, filters, processing order and double cleaner on a prompt — without generating an image."));
      const testInput = el("textarea", "iai-area");
      testInput.placeholder = "Paste a prompt to process, e.g. naruto style, standing in the rain";
      testInput.value = testerPrompt;
      testInput.addEventListener("input", () => {
        testerPrompt = testInput.value;
      });
      tester.appendChild(field("Input prompt", testInput));
      const testNegative = el("input", "iai-input");
      testNegative.placeholder = "Negative prompt (optional)";
      testNegative.value = testerNegative;
      testNegative.addEventListener("input", () => {
        testerNegative = testNegative.value;
      });
      tester.appendChild(field("Negative prompt", testNegative));
      tester.appendChild(button("Run pipeline", () => {
        runPromptTester();
      }, "primary"));
      if (testerOutput !== null) {
        const out = el("textarea", "iai-area");
        out.readOnly = true;
        out.value = testerOutput;
        out.style.minHeight = "90px";
        tester.appendChild(field("Processed prompt", out));
        const neg = el("textarea", "iai-area");
        neg.readOnly = true;
        neg.value = testerNegativeOutput;
        neg.style.minHeight = "46px";
        tester.appendChild(field("Processed negative", neg));
      }
      wrap.appendChild(tester);
    }
    return wrap;
  }
  async function runPromptTester() {
    const input = testerPrompt.trim();
    if (!input) {
      notice = "!Enter a prompt to test.";
      render();
      return;
    }
    try {
      const keys = currentKeys();
      const ctxEngine = {
        settings: {
          replacementsEnabled: s().replacementsEnabled,
          invertProcessingOrder: s().invertProcessingOrder,
          repFieldMode: s().repFieldMode,
          doubleCleaner: s().doubleCleaner,
          loraCleaner: s().loraCleaner
        },
        charId: state.charId ? bareCharacterKey(state.charId) : null,
        charPrefix: pickByKeys(s().charPrefixes, keys) ?? "",
        globalPrefix: activePrefixes(s().prefixes).positive,
        presetPrefix: (s().direct.presets ?? []).find((p) => p.id === s().direct.activePresetId)?.positiveHead ?? (s().direct.presets ?? [])[0]?.positiveHead ?? "",
        replacements: s().replacements,
        filters: s().filters
      };
      const activePreset = (s().direct.presets ?? []).find((p) => p.id === s().direct.activePresetId) ?? (s().direct.presets ?? [])[0];
      const negativeStart = joinPrefixStack([
        activePreset?.negativeHead,
        activePrefixes(s().prefixes).negative,
        testerNegative
      ]);
      const result = processPrompt(input, negativeStart, ctxEngine);
      testerOutput = result.prompt;
      testerNegativeOutput = result.negative;
    } catch (err) {
      testerOutput = `Error: ${String(err?.message ?? err)}`;
      testerNegativeOutput = "";
    }
    render();
  }
  function blankReplacement() {
    return {
      id: `rep_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: "New replacement",
      scope: "global",
      charId: state.charId,
      trigger: "",
      triggerGroups: [{ trigger: "", matchMode: "OR" }],
      matchMode: "OR",
      replacement: "",
      caption: "",
      krea2: "",
      shortTag: "",
      replaceMode: "first",
      priority: 0,
      parentId: null,
      enabled: true
    };
  }
  function scopeControls(kind, scope) {
    const box = el("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;margin-bottom:8px;";
    if (scope === "global") {
      if (kind === "replacements") {
        box.appendChild(toggleRow("Replacements enabled", s().replacementsEnabled, (v) => save({ replacementsEnabled: v })));
        box.appendChild(toggleRow("Run filters before replacements", s().invertProcessingOrder, (v) => save({ invertProcessingOrder: v })));
        box.appendChild(field("Field written into the prompt", fieldModePicker(s().repFieldMode, (v) => {
          save({ repFieldMode: v });
          render();
        }), "Applies to every rule, global and per-character."));
        box.appendChild(field("Duplicate cleaner", selectInput(s().doubleCleaner.mode, ["none", "all", "listed"], (v) => save({ doubleCleaner: { mode: v } }))));
        if (s().doubleCleaner.mode === "listed") {
          box.appendChild(field("Tags to deduplicate", textInput(s().doubleCleaner.tags, (v) => save({ doubleCleaner: { tags: v } })), "Comma separated. Only these tags are deduplicated."));
        }
        box.appendChild(toggleRow("Remove duplicate LoRA tags", s().loraCleaner, (v) => save({ loraCleaner: v })));
      } else {
        box.appendChild(el("div", "iai-hint", "Global filters run on every character, after that character’s own filters."));
      }
    }
    return box;
  }
  function renderReplacements(scope) {
    const mine = scope === "global" ? (rule) => String(rule.scope) !== "character" && String(rule.scope) !== "char" : (rule) => (String(rule.scope) === "character" || String(rule.scope) === "char") && Boolean(state.charId) && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId);
    const wrap = card(scope === "global" ? "Global replacements" : `Replacements — ${state.charName ?? "this character"}`);
    wrap.appendChild(el("div", "iai-hint", "Find trigger words and swap them in place. The first group holds the words to find; extra groups narrow when the rule applies. " + "The \uD83D\uDC76 button adds a child rule that wins over its parent."));
    wrap.appendChild(scopeControls("replacements", scope));
    const search = el("input", "iai-input");
    search.placeholder = "Search name or trigger…";
    search.addEventListener("input", () => paint(search.value));
    if (s().replacements.length > 25)
      wrap.appendChild(field("Search", search));
    const listHost = el("div", "iai-rep-list");
    wrap.appendChild(listHost);
    function paint(term = "") {
      listHost.textContent = "";
      const lower = term.trim().toLowerCase();
      const rules = s().replacements.filter(mine).filter((rule) => !lower || (rule.name || "").toLowerCase().includes(lower) || (rule.trigger || "").toLowerCase().includes(lower));
      if (rules.length === 0) {
        listHost.appendChild(el("div", "iai-hint", lower ? "Nothing matches that search." : scope === "global" ? "No global replacements yet." : "No replacements stored for this character yet."));
      } else {
        const byParent = new Map;
        for (const rule of rules) {
          if (!rule.parentId)
            continue;
          const bucket = byParent.get(rule.parentId) ?? [];
          bucket.push(rule);
          byParent.set(rule.parentId, bucket);
        }
        const renderRule = (rule, depth) => {
          const item = el("div", `iai-item${rule.enabled === false ? " off" : ""}`);
          if (depth > 0)
            item.style.marginLeft = `${depth * 18}px`;
          const headRow = el("div", "head");
          headRow.appendChild(el("span", "name", `${depth > 0 ? "↳ " : ""}${rule.name || "(unnamed)"}`));
          if (rule.priority)
            headRow.appendChild(el("span", "iai-pill", `p${rule.priority}`));
          if (rule.enabled === false)
            headRow.appendChild(el("span", "iai-pill", "off"));
          const actions = el("div", "iai-actions");
          const iconBtn = (label, title, onClick, cls = "") => {
            const node = el("button", `iai-icon ${cls}`.trim(), label);
            node.title = title;
            node.addEventListener("click", (event) => {
              event.stopPropagation();
              onClick();
            });
            actions.appendChild(node);
          };
          if (depth === 0) {
            iconBtn("\uD83D\uDC76", "Add a child rule", () => {
              const child = blankReplacement();
              child.parentId = rule.id;
              child.scope = rule.scope === "global" ? "global" : "character";
              child.charId = child.scope === "character" ? state.charId : null;
              child.name = `${rule.name || "Rule"} — child`;
              child.triggerGroups = [{ trigger: "", matchMode: "CHILD" }];
              child.matchMode = "CHILD";
              editing.replacement = child;
              render();
            });
          }
          const toGlobal = String(rule.scope) !== "global";
          iconBtn(toGlobal ? "\uD83C\uDF0D" : "\uD83D\uDC64", toGlobal ? "Move to global (always active)" : "Move to this character only", () => {
            saveRuleAndConfirm({
              ...rule,
              scope: toGlobal ? "global" : "character",
              charId: toGlobal ? null : state.charId
            });
          });
          iconBtn(rule.enabled === false ? "⬜" : "✅", rule.enabled === false ? "Enable" : "Disable", () => {
            saveRuleAndConfirm({ ...rule, enabled: rule.enabled === false });
          });
          iconBtn("✏️", "Edit this rule", () => {
            editing.replacement = { ...rule };
            render();
          });
          iconBtn("\uD83D\uDDD1️", "Delete this rule and its children", () => {
            deleteRule(rule.id);
            if (editing.replacement?.id === rule.id)
              editing.replacement = null;
          }, "danger");
          headRow.appendChild(actions);
          item.appendChild(headRow);
          const find = triggerKeywords(rule).join(", ");
          if (find)
            item.appendChild(el("div", "meta", `Find: ${find} (${rule.matchMode || "OR"})`));
          const shown = String(rule.replacement ?? "").trim();
          if (shown)
            item.appendChild(el("div", "meta", `→ ${shown.slice(0, 140)}`));
          listHost.appendChild(item);
          for (const child of byParent.get(rule.id) ?? [])
            renderRule(child, depth + 1);
        };
        for (const rule of rules.filter((entry) => !entry.parentId))
          renderRule(rule, 0);
      }
      const addRow = el("div", "iai-row");
      addRow.style.marginTop = "10px";
      addRow.appendChild(button(scope === "global" ? "+ Add global replacement" : "+ Add replacement", () => {
        if (scope === "character" && !state.charId) {
          notice = "!Open a chat to add a character replacement.";
          render();
          return;
        }
        const blank = blankReplacement();
        blank.scope = scope === "global" ? "global" : "character";
        blank.charId = scope === "global" ? null : state.charId;
        editing.replacement = blank;
        render();
      }, "primary"));
      listHost.appendChild(addRow);
    }
    paint();
    if (editing.replacement)
      wrap.appendChild(renderReplacementEditor(editing.replacement));
    return wrap;
  }
  async function deleteRule(id) {
    const before = s().replacements;
    const after = before.filter((rule) => rule.id !== id && rule.parentId !== id);
    state.settings = mergeSettings(state.settings, { replacements: after });
    editing.replacement = null;
    render();
    const requestId = requestIdSafe();
    const ok = await new Promise((resolve) => {
      pendingRuleSave.set(requestId, resolve);
      ctx.sendToBackend({ type: "delete_replacement", id, requestId });
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId))
          resolve(false);
      }, 8000);
    });
    if (!ok) {
      state.settings = mergeSettings(state.settings, { replacements: before });
      notice = "!The backend did not confirm the delete; the rule is back.";
    } else {
      notice = "Rule deleted.";
    }
    render();
    notifySettingsChanged();
  }
  async function deleteFilter(id) {
    const before = s().filters;
    state.settings = mergeSettings(state.settings, { filters: before.filter((rule) => rule.id !== id) });
    editing.filter = null;
    render();
    const requestId = requestIdSafe();
    const ok = await new Promise((resolve) => {
      pendingRuleSave.set(requestId, resolve);
      ctx.sendToBackend({ type: "delete_filter", id, requestId });
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId))
          resolve(false);
      }, 8000);
    });
    if (!ok) {
      state.settings = mergeSettings(state.settings, { filters: before });
      notice = "!The backend did not confirm the delete; the filter is back.";
    } else {
      notice = "Filter deleted.";
    }
    render();
    notifySettingsChanged();
  }
  function renderReplacementEditor(rule) {
    const editor = card("Edit rule");
    editor.appendChild(field("Name", textInput(rule.name, (v) => {
      rule.name = v;
    })));
    editor.appendChild(field("Scope", selectInput(rule.scope === "character" ? "character" : "global", ["global", "character"], (v) => {
      rule.scope = v;
      rule.charId = v === "character" ? state.charId : null;
    }), state.charName ? `"this card" applies only to ${state.charName}.` : "Open a chat to scope rules to a card."));
    const groups = rule.triggerGroups?.length ? rule.triggerGroups : [{ trigger: "", matchMode: "OR" }];
    rule.triggerGroups = groups;
    const groupWrap = el("div", "iai-list");
    groups.forEach((group, index) => {
      const gRow = el("div", "iai-row");
      const trigger = textInput(group.trigger, (v) => {
        group.trigger = v;
        if (index === 0)
          rule.trigger = v;
      });
      trigger.placeholder = "name, alias, alias2";
      gRow.appendChild(trigger);
      const modeSelect = selectInput(group.matchMode, MATCH_MODES, (v) => {
        group.matchMode = v;
      });
      gRow.appendChild(modeSelect);
      if (index > 0)
        gRow.appendChild(button("×", () => {
          groups.splice(index, 1);
          render();
        }));
      groupWrap.appendChild(gRow);
    });
    editor.appendChild(field("Trigger groups", groupWrap, "OR: any alias. AND: all. XOR: exactly one. NOR: none. CHILD: only after the parent fired."));
    editor.appendChild(button("Add trigger group", () => {
      groups.push({ trigger: "", matchMode: "OR" });
      render();
    }));
    editor.appendChild(field("Replacement", area(rule.replacement, (v) => {
      rule.replacement = v;
    })));
    editor.appendChild(field("Caption variant", area(rule.caption ?? "", (v) => {
      rule.caption = v;
    })));
    editor.appendChild(field("Krea variant", area(rule.krea2 ?? "", (v) => {
      rule.krea2 = v;
    })));
    editor.appendChild(field("Short tag (used after the first match)", textInput(rule.shortTag ?? "", (v) => {
      rule.shortTag = v;
    }, true)));
    editor.appendChild(field("Replace mode", selectInput(rule.replaceMode ?? "first", REPLACE_MODES, (v) => {
      rule.replaceMode = v;
    }), "first_full: the first match uses the full text, later matches use the short tag."));
    editor.appendChild(field("Priority", numberInput(rule.priority ?? 0, (v) => {
      rule.priority = v;
    }, -999, 999)));
    editor.appendChild(field("Parent rule id", textInput(rule.parentId ?? "", (v) => {
      rule.parentId = v.trim() || null;
    }, true)));
    editor.appendChild(toggleRow("Enabled", rule.enabled, (v) => {
      rule.enabled = v;
    }));
    const actions = el("div", "iai-row");
    const saveBtn = button("Save rule", () => {
      const item = {
        ...rule,
        scope: rule.scope === "character" ? "character" : "global"
      };
      item.charId = item.scope === "character" ? state.charId ?? item.charId ?? null : null;
      const words = triggerKeywords(item);
      item.trigger = words.join(", ");
      if (!words.length) {
        notice = "!That rule has no trigger words, so it can never match. Fill in the first group.";
        render();
        return;
      }
      if (!item.name?.trim())
        item.name = words[0];
      saveRuleAndConfirm(item);
    }, "primary");
    actions.appendChild(saveBtn);
    actions.appendChild(button("Cancel", () => {
      editing.replacement = null;
      render();
    }));
    editor.appendChild(actions);
    return editor;
  }
  async function saveRuleAndConfirm(item) {
    const requestId = requestIdSafe();
    const ok = await new Promise((resolve) => {
      pendingRuleSave.set(requestId, resolve);
      ctx.sendToBackend({ type: "save_replacement", item, requestId });
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId))
          resolve(false);
      }, 8000);
    });
    if (!ok) {
      notice = "!The backend did not confirm the save. Your rule is still in the editor.";
      render();
      return;
    }
    const list = [...s().replacements];
    const index = list.findIndex((entry) => entry.id === item.id);
    if (index === -1)
      list.push(item);
    else
      list[index] = item;
    state.settings = mergeSettings(state.settings, { replacements: list });
    editing.replacement = null;
    notice = `Saved “${item.name}”.`;
    render();
    notifySettingsChanged();
  }
  function blankFilter() {
    return {
      id: `flt_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: "New filter",
      scope: "global",
      charId: state.charId,
      trigger: "",
      triggerGroups: [{ trigger: "", matchMode: "OR" }],
      matchMode: "OR",
      action: "remove",
      actionText: "",
      findText: "",
      target: "positive",
      enabled: true
    };
  }
  function renderFilters(scope) {
    const mine = scope === "global" ? (rule) => String(rule.scope) !== "character" && String(rule.scope) !== "char" : (rule) => (String(rule.scope) === "character" || String(rule.scope) === "char") && Boolean(state.charId) && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId);
    const wrap = card(scope === "global" ? "Global filters" : `Filters — ${state.charName ?? "this character"}`);
    wrap.appendChild(el("div", "iai-hint", "A filter removes, appends or replaces words when its trigger matches. " + "Use it to strip something the prompt planner keeps emitting, or to add a fixed tail."));
    wrap.appendChild(scopeControls("filters", scope));
    const rules = s().filters.filter(mine);
    const listHost = el("div", "iai-rep-list");
    if (rules.length === 0) {
      listHost.appendChild(el("div", "iai-hint", scope === "global" ? "No global filters yet." : "No filters stored for this character yet."));
    }
    for (const rule of rules) {
      const item = el("div", `iai-item${rule.enabled === false ? " off" : ""}`);
      const headRow = el("div", "head");
      headRow.appendChild(el("span", "name", rule.name || "(unnamed)"));
      headRow.appendChild(el("span", "iai-pill", rule.action));
      if (rule.target !== "positive")
        headRow.appendChild(el("span", "iai-pill", rule.target));
      if (rule.enabled === false)
        headRow.appendChild(el("span", "iai-pill", "off"));
      const actions = el("div", "iai-actions");
      const iconBtn = (label, title, onClick, cls = "") => {
        const node = el("button", `iai-icon ${cls}`.trim(), label);
        node.title = title;
        node.addEventListener("click", (event) => {
          event.stopPropagation();
          onClick();
        });
        actions.appendChild(node);
      };
      const toGlobal = String(rule.scope) !== "global";
      iconBtn(toGlobal ? "\uD83C\uDF0D" : "\uD83D\uDC64", toGlobal ? "Move to global (always active)" : "Move to this character only", () => {
        saveFilterAndConfirm({
          ...rule,
          scope: toGlobal ? "global" : "character",
          charId: toGlobal ? null : state.charId
        });
      });
      iconBtn(rule.enabled === false ? "⬜" : "✅", rule.enabled === false ? "Enable" : "Disable", () => {
        saveFilterAndConfirm({ ...rule, enabled: rule.enabled === false });
      });
      iconBtn("✏️", "Edit this filter", () => {
        editing.filter = { ...rule };
        render();
      });
      iconBtn("\uD83D\uDDD1️", "Delete this filter", () => {
        deleteFilter(rule.id);
      }, "danger");
      headRow.appendChild(actions);
      item.appendChild(headRow);
      const find = triggerKeywords(rule).join(", ");
      if (find)
        item.appendChild(el("div", "meta", `When: ${find}`));
      item.appendChild(el("div", "meta", `${rule.action} ${(rule.actionText || "").slice(0, 120)}`));
      listHost.appendChild(item);
    }
    const addRow = el("div", "iai-row");
    addRow.style.marginTop = "10px";
    addRow.appendChild(button(scope === "global" ? "+ Add global filter" : "+ Add filter", () => {
      if (scope === "character" && !state.charId) {
        notice = "!Open a chat to add a character filter.";
        render();
        return;
      }
      const blank = blankFilter();
      blank.scope = scope === "global" ? "global" : "character";
      blank.charId = scope === "global" ? null : state.charId;
      editing.filter = blank;
      render();
    }, "primary"));
    listHost.appendChild(addRow);
    wrap.appendChild(listHost);
    if (editing.filter)
      wrap.appendChild(renderFilterEditor(editing.filter));
    return wrap;
  }
  function renderFilterEditor(rule) {
    const editor = card("Edit filter");
    editor.appendChild(field("Name", textInput(rule.name, (v) => {
      rule.name = v;
    })));
    const filterModes = ["OR", "AND", "XOR", "NOR"];
    const groups = rule.triggerGroups ?? [{ trigger: rule.trigger ?? "", matchMode: rule.matchMode === "AND" ? "AND" : "OR" }];
    rule.triggerGroups = groups;
    const groupsHost = el("div", "iai-list");
    const paintGroups = () => {
      groupsHost.textContent = "";
      groups.forEach((group, index) => {
        const row = el("div", "iai-row");
        const trigger = textInput(group.trigger, (v) => {
          group.trigger = v;
          if (index === 0)
            rule.trigger = v;
        });
        trigger.placeholder = index === 0 ? "e.g. hat, shirt" : "additional condition";
        row.appendChild(trigger);
        row.appendChild(selectInput(group.matchMode, filterModes, (v) => {
          group.matchMode = v;
          if (index === 0)
            rule.matchMode = v;
        }));
        if (index > 0) {
          row.appendChild(button("✕", () => {
            groups.splice(index, 1);
            paintGroups();
          }, "danger"));
        } else {
          row.appendChild(button("+ condition", () => {
            groups.push({ trigger: "", matchMode: "AND" });
            paintGroups();
          }));
        }
        groupsHost.appendChild(row);
      });
    };
    paintGroups();
    editor.appendChild(field("When these words appear", groupsHost, "First row is the trigger (comma-separated aliases). Extra rows add conditions that must also hold."));
    editor.appendChild(field("Action", selectInput(rule.action, ["remove", "append", "replace"], (v) => {
      rule.action = v;
      render();
    })));
    if (rule.action === "replace") {
      editor.appendChild(field("Find", textInput(rule.findText ?? "", (v) => {
        rule.findText = v;
      })));
    }
    editor.appendChild(field("Action text", area(rule.actionText, (v) => {
      rule.actionText = v;
    })));
    editor.appendChild(field("Target", selectInput(rule.target, ["positive", "negative", "both"], (v) => {
      rule.target = v;
    })));
    editor.appendChild(toggleRow("Enabled", rule.enabled, (v) => {
      rule.enabled = v;
    }));
    const actions = el("div", "iai-row");
    actions.appendChild(button("Save filter", () => {
      const item = {
        ...rule,
        scope: rule.scope === "character" ? "character" : "global"
      };
      item.charId = item.scope === "character" ? state.charId ?? item.charId ?? null : null;
      const words = triggerKeywords(item);
      item.trigger = words.join(", ");
      if (!words.length) {
        notice = "!That filter has no trigger words, so it can never match. Fill in the first group.";
        render();
        return;
      }
      if (!item.name?.trim())
        item.name = words[0];
      saveFilterAndConfirm(item);
    }, "primary"));
    actions.appendChild(button("Cancel", () => {
      editing.filter = null;
      render();
    }));
    editor.appendChild(actions);
    return editor;
  }
  async function saveFilterAndConfirm(item) {
    const requestId = requestIdSafe();
    const ok = await new Promise((resolve) => {
      pendingRuleSave.set(requestId, resolve);
      ctx.sendToBackend({ type: "save_filter", item, requestId });
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId))
          resolve(false);
      }, 8000);
    });
    if (!ok) {
      notice = "!The backend did not confirm the save. Your filter is still in the editor.";
      render();
      return;
    }
    const list = [...s().filters];
    const index = list.findIndex((entry) => entry.id === item.id);
    if (index === -1)
      list.push(item);
    else
      list[index] = item;
    state.settings = mergeSettings(state.settings, { filters: list });
    editing.filter = null;
    notice = `Saved “${item.name}”.`;
    render();
    notifySettingsChanged();
  }
  function renderCharacters() {
    const wrap = el("div");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:10px;";
    if (!state.charId) {
      const empty = card("No character");
      empty.appendChild(el("div", "iai-hint", "Open a chat to edit this character’s replacements, filters and personalised prompt."));
      wrap.appendChild(empty);
      return wrap;
    }
    const sub = el("div", "iai-tabstrip");
    for (const [key, label] of [
      ["replacements", "Replacements"],
      ["filters", "Filters"]
    ]) {
      const count = key === "replacements" ? s().replacements.filter((rule) => (String(rule.scope) === "character" || String(rule.scope) === "char") && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)).length : s().filters.filter((rule) => (String(rule.scope) === "character" || String(rule.scope) === "char") && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)).length;
      const node = el("button", key === ruleView ? "iai-tab active" : "iai-tab", `${label} (${count})`);
      node.addEventListener("click", () => {
        ruleView = key;
        editing.replacement = null;
        editing.filter = null;
        render();
      });
      sub.appendChild(node);
    }
    wrap.appendChild(sub);
    wrap.appendChild(ruleView === "filters" ? renderFilters("character") : renderReplacements("character"));
    const keys = currentKeys();
    const slots = pickByKeys(s().charPrompts, keys) ?? [];
    const active = pickByKeys(s().activeCharSlot, keys) ?? 0;
    const info = card("Character prompt");
    info.appendChild(el("div", "iai-hint", "Stored for this character only and reused every time you open one of their chats."));
    info.appendChild(field("Appended prefix", area(pickByKeys(s().charPrefixes, keys) ?? "", (v) => save({ charPrefixes: perCardPatch(s().charPrefixes, v) })), "Joined in front of every generated prompt for this character."));
    const slotRow = el("div", "iai-row");
    for (let i = 0;i < 5; i++) {
      const node = el("button", i === active ? "iai-tab active" : "iai-tab", `Slot ${i + 1}`);
      node.addEventListener("click", () => {
        save({ activeCharSlot: perCardPatch(s().activeCharSlot, i) });
        render();
      });
      slotRow.appendChild(node);
    }
    info.appendChild(field("Active slot", slotRow, "The active slot replaces {CharacterPersonalised-prompt} in the template."));
    info.appendChild(field(`Slot ${active + 1} prompt`, area(slots[active] ?? "", (v) => {
      const next = [...slots];
      while (next.length < 5)
        next.push("");
      next[active] = v;
      save({ charPrompts: perCardPatch(s().charPrompts, next) });
    })));
    const stRow = el("div", "iai-row");
    const stImport = el("button", "iai-btn", "Import SillyTavern data for this card");
    stImport.title = "Overwrite this card's stored prefix, prompts and rules with the embedded SillyTavern snapshot.";
    stImport.addEventListener("click", () => {
      (async () => {
        const ok = await confirmModal(`Import SillyTavern data for ${state.charName ?? "this card"}?`, [
          "This overwrites the prefix, prompt slots and rules stored for this card with the SillyTavern snapshot.",
          "Changes you made in Lumiverse for this card will be replaced."
        ], "Import");
        if (ok)
          await importStDataForCard();
      })();
    });
    stRow.appendChild(stImport);
    info.appendChild(stRow);
    wrap.appendChild(info);
    wrap.appendChild(renderSceneLibrary());
    wrap.appendChild(renderPrompt(false));
    return wrap;
  }
  function renderSceneLibrary() {
    const keys = currentKeys();
    const enabled = pickByKeys(s().charSceneEnabled, keys) === true;
    const stored = pickByKeys(s().charSceneCategories, keys);
    const categories = { ...DEFAULT_SCENE_CATEGORIES, ...stored ?? {} };
    const scene = card("Scene / character library");
    scene.appendChild(el("div", "iai-hint", "A memory of how things were described before, so a character keeps the same hair, eyes and " + "build instead of being reinvented every message. Entries hold the exact wording the prompt used — not a " + "summary — because that wording is what reproduces the look. Place {SceneCharacterLibrary} in the prompt to " + "choose its position; otherwise it is appended."));
    scene.appendChild(toggleRow(`Enable the library for ${state.charName ?? "this character"}`, enabled, (v) => {
      save({ charSceneEnabled: perCardPatch(s().charSceneEnabled, v) });
      render();
    }));
    scene.appendChild(el("div", "iai-hint", "Saved per character: it stays on for this card’s chats and off for every other card’s."));
    if (!enabled)
      return scene;
    const saveCategories = (patch) => {
      save({ charSceneCategories: perCardPatch(s().charSceneCategories, { ...categories, ...patch }) });
      render();
    };
    const categoryRow = el("div", "iai-row");
    const categoryToggles = el("div", "iai-list");
    for (const type of SCENE_CATEGORY_ORDER) {
      categoryToggles.appendChild(toggleRow(type.charAt(0).toUpperCase() + type.slice(1) + "s", categories[type] !== false, (v) => saveCategories({ [type]: v })));
    }
    categoryRow.appendChild(categoryToggles);
    scene.appendChild(field("Categories this card uses", categoryRow, "Unticked categories are not sent, not asked for and not remembered: a clothing line the model invents while " + "outfits are off is silently dropped."));
    const activeCount = SCENE_CATEGORY_ORDER.filter((type) => categories[type] !== false).length;
    if (activeCount === 0) {
      scene.appendChild(el("div", "iai-hint iai-err", "No category is ticked: the library sends nothing and the AI is told not to add entries."));
    }
    scene.appendChild(toggleRow(categories.flat ? "List form: free-form (no nesting)" : "List form: outfits nested under their wearer", categories.flat, (v) => saveCategories({ flat: v })));
    scene.appendChild(el("div", "iai-hint", categories.flat ? "Every entry is one plain line, the way the library worked before. Use this if nesting confuses the cards." : 'An outfit is listed under the character who wears it ("Yui > red bra"). If the AI writes an outfit whose wearer is unknown, it is kept as a plain top-level entry, like the free-form form.'));
    scene.appendChild(toggleRow("Smart triggers", categories.triggers === true, (v) => saveCategories({ triggers: v })));
    scene.appendChild(el("div", "iai-hint", "Lorebook-style keys: an entry is only sent when one of its triggers appears in the message text. " + "Only the visible messages are scanned — never the character card, personality or lorebook — so a trigger " + "cannot fire just because the card mentions the name. An entry with no trigger is always on. " + 'Characters fill in their own name and its parts automatically ("Kotegawa Yui, Yui, Kotegawa"); ' + "the box is always there, so you can edit or delete them."));
    scene.appendChild(toggleRow("Review prompts and remember new details", s().sceneLibrary.review !== false, (v) => {
      save({ sceneLibrary: { ...s().sceneLibrary, review: v } });
      render();
    }));
    scene.appendChild(el("div", "iai-hint", "Review = one cheap model call after each batch decides whether anything lasting should be remembered. " + "It only sees the ticked categories and can only ADD names that are not there yet; it can never edit or " + "delete an entry — that stays yours."));
    scene.appendChild(toggleRow("Lock: only I edit this library", sceneManual, (v) => {
      sceneManual = v;
      persistScene();
      render();
    }));
    const entries = sceneEntries;
    const persistAndRepaint = () => {
      persistScene();
      paintScene();
    };
    const triggersBox = (entry) => {
      const triggerInput = el("input", "iai-input triggers");
      triggerInput.value = entryTriggersForDisplay(entry).join(", ");
      triggerInput.placeholder = "Triggers — e.g. Yui, Ruby (comma separated)";
      triggerInput.title = entry.type === "character" ? "The character’s name and name parts are filled in automatically; edit or delete them freely." : "Only sent when one of these words appears in the message text. Empty = always on.";
      triggerInput.addEventListener("change", () => {
        entry.triggers = parseSceneTriggers(triggerInput.value);
        persistAndRepaint();
      });
      return triggerInput;
    };
    const renderEntry = (entry, depth) => {
      const item = el("div", "iai-item");
      if (depth > 0)
        item.style.marginLeft = `${depth * 14}px`;
      const headRow = el("div", "head");
      headRow.appendChild(el("span", "name", entry.name || "(unnamed)"));
      headRow.appendChild(el("span", "iai-pill", entry.type || "entry"));
      headRow.appendChild(el("span", "iai-pill", entry.source === "manual" || entry.source === "user" ? "you" : "AI"));
      if (entry.disabled === true)
        headRow.appendChild(el("span", "iai-pill", "off"));
      const actions = el("div", "iai-actions");
      const onOff = el("button", "iai-btn", entry.disabled === true ? "Turn on" : "Turn off");
      onOff.title = "Turned-off entries are hidden from the generation and never updated.";
      onOff.addEventListener("click", (event) => {
        event.stopPropagation();
        entry.disabled = entry.disabled !== true;
        persistAndRepaint();
      });
      actions.appendChild(onOff);
      const del = el("button", "iai-icon danger", "\uD83D\uDDD1️");
      del.title = "Remove this entry and everything nested under it";
      del.addEventListener("click", (event) => {
        event.stopPropagation();
        const idx = entries.indexOf(entry);
        if (idx >= 0)
          entries.splice(idx, 1);
        for (const child of [...entries]) {
          if (child.parentId !== entry.id)
            continue;
          const childIndex = entries.indexOf(child);
          if (childIndex >= 0)
            entries.splice(childIndex, 1);
        }
        persistAndRepaint();
      });
      actions.appendChild(del);
      headRow.appendChild(actions);
      item.appendChild(headRow);
      const desc = el("textarea", "iai-input");
      desc.value = entry.description ?? "";
      desc.rows = Math.min(6, Math.max(2, Math.ceil((entry.description ?? "").length / 70)));
      desc.placeholder = 'Exactly how the prompt described this — e.g. "Amelia, blonde hair, green eyes, 1girl"';
      desc.addEventListener("change", () => {
        entry.description = desc.value.trim();
        entry.source = "manual";
        persistAndRepaint();
      });
      item.appendChild(desc);
      if (entry.type === "outfit") {
        const wearers = entries.filter((candidate) => candidate.type === "character" && candidate.id !== entry.id);
        if (wearers.length) {
          const parentSelect = el("select", "iai-select");
          const none = el("option");
          none.value = "";
          none.textContent = "No wearer (free-form)";
          parentSelect.appendChild(none);
          for (const wearer of wearers) {
            const opt = el("option");
            opt.value = wearer.id;
            opt.textContent = `Worn by ${wearer.name}`;
            parentSelect.appendChild(opt);
          }
          parentSelect.value = entry.parentId ?? "";
          parentSelect.addEventListener("change", () => {
            entry.parentId = parentSelect.value || null;
            persistAndRepaint();
          });
          item.appendChild(parentSelect);
        }
      }
      item.appendChild(triggersBox(entry));
      return item;
    };
    const groupBrief = (entry, children) => {
      const desc = String(entry.description ?? "").replace(/\s+/g, " ").trim();
      const off = children.filter((child) => child.disabled === true).length;
      const count = `${children.length} outfit${children.length === 1 ? "" : "s"}${off ? `, ${off} off` : ""}`;
      return desc ? `${desc} · ${count}` : count;
    };
    const renderGroup = (root, children, open) => {
      const group = el("div", "iai-group");
      const head = el("div", "iai-group-head");
      head.title = open ? "Click to collapse" : "Click to open";
      const topRow = el("div", "iai-group-top");
      topRow.appendChild(el("span", "caret", open ? "▾" : "▸"));
      topRow.appendChild(el("span", "name", root.name || "(unnamed)"));
      const onOff = el("button", "iai-btn", root.disabled === true ? "On" : "Off");
      onOff.title = root.disabled === true ? "Currently off: shown again when turned on" : "Turned-off entries are hidden from the generation and never updated.";
      onOff.addEventListener("click", (event) => {
        event.stopPropagation();
        root.disabled = root.disabled !== true;
        persistAndRepaint();
      });
      const del = el("button", "iai-icon danger", "\uD83D\uDDD1️");
      del.title = "Remove this character and everything nested under it";
      del.addEventListener("click", (event) => {
        event.stopPropagation();
        const index = entries.indexOf(root);
        if (index >= 0)
          entries.splice(index, 1);
        for (const child of [...entries]) {
          if (child.parentId !== root.id)
            continue;
          const childIndex = entries.indexOf(child);
          if (childIndex >= 0)
            entries.splice(childIndex, 1);
        }
        persistAndRepaint();
      });
      const actions = el("div", "iai-actions");
      actions.append(onOff, del);
      topRow.appendChild(actions);
      head.appendChild(topRow);
      const meta = el("div", "iai-group-meta");
      meta.appendChild(el("span", "iai-pill", root.type || "entry"));
      meta.appendChild(el("span", "iai-pill", `${children.length} nested`));
      meta.appendChild(el("span", "iai-pill", root.source === "manual" || root.source === "user" ? "you" : "AI"));
      if (root.disabled === true)
        meta.appendChild(el("span", "iai-pill", "off"));
      meta.appendChild(el("span", "brief", groupBrief(root, children)));
      head.appendChild(meta);
      head.addEventListener("click", () => {
        if (sceneExpanded.has(root.id))
          sceneExpanded.delete(root.id);
        else
          sceneExpanded.add(root.id);
        paintScene();
      });
      group.appendChild(head);
      if (open) {
        const body = el("div", "iai-group-body");
        body.appendChild(renderEntry(root, 0));
        for (const child of children)
          body.appendChild(renderEntry(child, 1));
        group.appendChild(body);
      }
      return group;
    };
    const listHost = el("div", "iai-list");
    const paintScene = () => {
      listHost.textContent = "";
      if (entries.length === 0) {
        listHost.appendChild(el("div", "iai-hint", "No entries yet. The AI adds them as the story introduces people and places, or add one below."));
        return;
      }
      const query = sceneSearch.trim().toLowerCase();
      if (categories.flat) {
        const shown = entries.filter((entry) => sceneEntryMatches(entry, query));
        if (shown.length === 0) {
          listHost.appendChild(el("div", "iai-hint", "No entry matches that search."));
          return;
        }
        for (const entry of shown)
          listHost.appendChild(renderEntry(entry, 0));
        return;
      }
      const tree = sceneTree(entries);
      let shownCount = 0;
      for (const root of tree.roots) {
        const rootMatches = sceneEntryMatches(root.entry, query);
        const matchingChildren = query ? root.children.filter((child) => sceneEntryMatches(child, query)) : root.children;
        const showGroup = rootMatches || matchingChildren.length > 0;
        if (!showGroup)
          continue;
        shownCount += 1;
        const open = Boolean(query) || sceneExpanded.has(root.entry.id);
        const childrenToShow = rootMatches && query ? root.children : matchingChildren;
        listHost.appendChild(renderGroup(root.entry, childrenToShow, open));
      }
      for (const orphan of tree.orphans) {
        if (!sceneEntryMatches(orphan, query))
          continue;
        shownCount += 1;
        listHost.appendChild(renderEntry(orphan, 0));
      }
      if (shownCount === 0) {
        listHost.appendChild(el("div", "iai-hint", "No entry matches that search."));
      }
    };
    const searchRow = el("div", "iai-scene-head");
    const searchInput = el("input", "iai-input");
    searchInput.type = "search";
    searchInput.placeholder = "Search entries — name, wording or trigger";
    searchInput.value = sceneSearch;
    searchInput.addEventListener("input", () => {
      sceneSearch = searchInput.value;
      paintScene();
    });
    searchRow.appendChild(searchInput);
    searchRow.appendChild(button("Fold all", () => {
      sceneExpanded = new Set;
      sceneSearch = "";
      searchInput.value = "";
      paintScene();
    }));
    scene.appendChild(field(categories.flat ? "Entries" : "Entries (outfits are nested under their wearer)", searchRow));
    scene.appendChild(listHost);
    const addEntry = (type, name, description) => {
      const entry = {
        id: `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        name,
        description,
        source: "manual",
        createdAt: new Date().toISOString(),
        parentId: null
      };
      if (type === "character")
        entry.triggers = sceneNameTriggers(name);
      entries.push(entry);
      return entry;
    };
    const addRow = el("div", "iai-row");
    const kind = el("select", "iai-select");
    for (const value of SCENE_TYPES) {
      if (categories[value] === false)
        continue;
      const opt = el("option");
      opt.value = value;
      opt.textContent = value;
      kind.appendChild(opt);
    }
    const nameInput = el("input", "iai-input");
    nameInput.placeholder = "Name";
    const descInput = el("input", "iai-input");
    descInput.placeholder = 'The wording to reuse — "Amelia, blonde hair, green eyes"';
    addRow.append(kind, nameInput, descInput);
    const addButton = button("Add entry", () => {
      const name = nameInput.value.trim();
      const type = kind.value;
      if (!type) {
        notice = "!Tick a category first.";
        render();
        return;
      }
      if (!name) {
        notice = "!Give the entry a name.";
        render();
        return;
      }
      if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
        notice = "!That name already exists in this chat’s library.";
        render();
        return;
      }
      addEntry(type, name, descInput.value.trim());
      persistScene();
      nameInput.value = "";
      descInput.value = "";
      paintScene();
    }, "primary");
    if (kind.options.length === 0)
      addButton.disabled = true;
    addRow.appendChild(addButton);
    if (kind.options.length === 0) {
      scene.appendChild(el("div", "iai-hint", "Tick a category above to add entries by hand."));
    }
    scene.appendChild(field("Add an entry", addRow));
    const clearRow = el("div", "iai-row");
    clearRow.appendChild(button("Clear library", () => {
      entries.length = 0;
      persistAndRepaint();
    }, "danger"));
    if (sceneLastPrompts.length) {
      clearRow.appendChild(button("Clear caught prompts", () => {
        sceneLastPrompts.length = 0;
        persistScene();
        render();
      }));
    }
    scene.appendChild(clearRow);
    if (sceneLastPrompts.length) {
      scene.appendChild(field("Prompts caught last turn", el("div", "iai-hint", sceneLastPrompts.join(" · "))));
    }
    paintScene();
    return scene;
  }
  function requestId() {
    return ctx.uuid?.v4() ?? `${Date.now()}-${Math.random()}`;
  }
  async function runOnLast(persist) {
    if (!state.chatId) {
      notice = "!Open a chat first.";
      render();
      return;
    }
    busy = true;
    notice = "Generating…";
    render();
    const all = await ctx.messages?.list?.(state.chatId).catch(() => null) ?? [];
    const last = all.filter((m) => !m.is_user).pop();
    if (!last) {
      busy = false;
      notice = "!No assistant message in this chat.";
      render();
      return;
    }
    ctx.sendToBackend({ type: "run_message", requestId: requestId(), chatId: state.chatId, messageId: last.id, persist });
  }
  function runRescan(count, persist) {
    if (!state.chatId) {
      notice = "!Open a chat first.";
      render();
      return;
    }
    busy = true;
    notice = `Rescanning ${count} message(s)…`;
    render();
    ctx.sendToBackend({ type: "rescan", requestId: requestId(), chatId: state.chatId, count, persist });
  }
  function render() {
    root.textContent = "";
    root.appendChild(renderTabStrip());
    try {
      root.appendChild(activeTab === "character" ? renderCharacters() : renderGlobal());
    } catch (err) {
      const cardEl = el("div", "iai-card");
      cardEl.appendChild(el("div", "iai-title", `The ${activeTab} tab failed to render`));
      cardEl.appendChild(el("div", "iai-hint iai-err", String(err?.message ?? err)));
      cardEl.appendChild(el("div", "iai-hint", "Reload the tab. If it persists, the installed build may be half-updated: rebuild and re-import the extension."));
      cardEl.appendChild(button("Retry", () => {
        render();
      }));
      root.appendChild(cardEl);
    }
  }
  function renderGlobal() {
    const wrap = el("div", "iai-general");
    wrap.appendChild(renderActionsCard());
    wrap.appendChild(renderGeneral());
    wrap.appendChild(renderReplacements("global"));
    wrap.appendChild(renderFilters("global"));
    wrap.appendChild(renderPrompt(true));
    wrap.appendChild(renderGallery());
    const tools = card("Rule tools");
    tools.appendChild(el("div", "iai-hint", "Folder and category management, bulk import/export, the reusable character library, and the AI rule editor. " + "The plain lists above cover everyday editing."));
    const toolsRow = el("div", "iai-row");
    toolsRow.appendChild(button("Global replacements manager", () => manager.openGlobal()));
    toolsRow.appendChild(button("Character library", () => manager.openLibrary()));
    toolsRow.appendChild(button("AI replacement editor", () => manager.openAiEditor()));
    tools.appendChild(toolsRow);
    const restoreRow = el("div", "iai-row");
    const restoreAll = el("button", "iai-btn danger", "Restore everything from SillyTavern…");
    restoreAll.title = "Re-import the embedded SillyTavern snapshot for ALL cards, global rules and presets.";
    restoreAll.addEventListener("click", () => {
      (async () => {
        const ok = await confirmModal("Restore everything from the SillyTavern snapshot?", [
          "This re-imports the embedded SillyTavern snapshot: presets, global rules, folders and per-card prefixes/prompts.",
          "Rules authored or edited in Lumiverse with the same id will be overwritten. Use it only to recover."
        ], "Restore everything");
        if (!ok)
          return;
        const rid = requestIdSafe();
        pendingStImport.set(rid, (result) => {
          notice = result.ok ? `SillyTavern restore: ${result.counts?.replacements ?? 0} replacement(s), ${result.counts?.filters ?? 0} filter(s), ${result.counts?.charPrefixes ?? 0} card prefix(es) imported.` : `!SillyTavern restore failed: ${result.error ?? "unknown error"}`;
          render();
        });
        ctx.sendToBackend({ type: "st_import", requestId: rid });
        window.setTimeout(() => {
          if (pendingStImport.delete(rid)) {
            notice = "!SillyTavern restore timed out.";
            render();
          }
        }, 120000);
      })();
    });
    restoreRow.appendChild(restoreAll);
    tools.appendChild(restoreRow);
    wrap.appendChild(tools);
    return wrap;
  }
  const pendingModel = new Map;
  function askModel(messages) {
    const requestId = requestIdSafe();
    return new Promise((resolve, reject) => {
      pendingModel.set(requestId, { resolve, reject });
      ctx.sendToBackend({ type: "ask_model", requestId, messages });
      window.setTimeout(() => {
        if (pendingModel.delete(requestId))
          reject(new Error("The AI did not answer in time."));
      }, 600000);
    });
  }
  const manager = createManager({
    getReplacements: () => s().replacements,
    getFilters: () => s().filters,
    getFolders: () => s().repFolders ?? [],
    getCategories: () => s().repCategories ?? [],
    getFolderCategories: () => s().folderCategories ?? {},
    getCharId: () => state.charId,
    getCharName: () => state.charName,
    getLibraries: () => s().characterLibrary?.folders ?? [],
    getCharPrefix: () => pickByKeys(s().charPrefixes, currentKeys()) ?? "",
    getCharPrompts: () => pickByKeys(s().charPrompts, currentKeys()) ?? null,
    savePatch: (patch) => save(patch),
    onSettingsChanged,
    showModal: (options) => ctx.ui.showModal(options),
    toast: (kind, message) => {
      notice = kind === "success" ? message : `!${message}`;
      render();
    },
    newId: () => `ik_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    askModel,
    getConnections: () => (state.textConnections ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      provider: c.provider,
      model: c.model,
      models: c.models ?? []
    })),
    getAiEditor: () => s().aiEditor,
    saveAiEditor: (patch) => save({ aiEditor: patch }),
    addStyle: (css) => ctx.dom.addStyle(css)
  });
  let studioWidget = null;
  let studioRoot = null;
  let studioTab = "gallery";
  let studioJob = null;
  let studioLog = [];
  let studioCount = 3;
  let studioDraft = "";
  const STUDIO_JOB_MAX_AGE_MS = 10 * 60 * 1000;
  const studioBusy = () => {
    if (!studioJob)
      return false;
    if (studioJob.phase !== "planning" && studioJob.phase !== "generating")
      return false;
    const started = Number(studioJob.startedAt) || 0;
    if (started && Date.now() - started > STUDIO_JOB_MAX_AGE_MS) {
      return false;
    }
    return true;
  };
  const studioProgress = () => studioJob?.status ?? "";
  const offSettingsStudio = onSettingsChanged(() => {
    if (!studioRoot)
      return;
    studioCount = clampImageCount(s().standalone.imageCount);
    renderStudio();
  });
  function openStudio() {
    studioCount = clampImageCount(s().standalone.imageCount);
    if (!studioWidget) {
      studioWidget = ctx.ui.createFloatWidget({
        width: 720,
        height: 540,
        initialPosition: { x: Math.max(40, window.innerWidth - 760), y: 56 },
        snapToEdge: false,
        tooltip: "Standalone Image Studio"
      });
      studioRoot = el("div", "iai-studio");
      studioWidget.root.appendChild(studioRoot);
      studioWidget.root.style.height = "100%";
      studioWidget.root.style.display = "flex";
      studioWidget.root.style.minHeight = "0";
    }
    studioTab = "gallery";
    if (state.chatId) {
      requestGallery();
      ctx.sendToBackend({ type: "standalone_status", chatId: state.chatId });
    }
    renderStudio();
  }
  function requestGallery() {
    if (!state.chatId)
      return;
    ctx.sendToBackend({ type: "gallery_get", chatId: state.chatId });
  }
  function updateStudioProgress() {
    if (!studioRoot)
      return;
    const status = studioRoot.querySelector(".iai-studio-status");
    if (status)
      status.textContent = studioBusy() ? studioProgress() || "Working…" : "Ready";
    const log = studioRoot.querySelector(".iai-studio-chat");
    if (log) {
      const rendered = log.querySelectorAll(".iai-studio-line").length;
      for (let i = rendered;i < studioLog.length; i++) {
        const line = studioLog[i];
        const node = el("div", `iai-studio-line ${line.role}`, line.text);
        log.appendChild(node);
        log.scrollTop = log.scrollHeight;
      }
    }
    const send = studioRoot.querySelector(".iai-studio-send");
    const stop = studioRoot.querySelector(".iai-studio-stop");
    if (send)
      send.disabled = false;
    if (stop)
      stop.disabled = !studioJob || studioJob.phase !== "planning" && studioJob.phase !== "generating";
  }
  function closeStudio() {
    if (studioWidget) {
      try {
        studioWidget.destroy();
      } catch {}
      studioWidget = null;
      studioRoot = null;
    }
  }
  function openGalleryCentered() {
    openStudio();
    studioTab = "gallery";
    renderStudio();
    try {
      studioWidget?.moveTo(Math.max(20, Math.round((window.innerWidth - 760) / 2)), 56);
      studioWidget?.setSize(760, 560);
    } catch {}
  }
  function renderStudio() {
    if (!studioRoot)
      return;
    studioRoot.textContent = "";
    const head = el("div", "iai-studio-head");
    const title = el("b", undefined, "Standalone Image Studio");
    const status = el("span", "iai-hint iai-studio-status", studioBusy() ? studioProgress() || "Working…" : "Ready");
    if (studioJob && state.chatId && studioJob.chatId !== state.chatId) {
      status.textContent = `${studioJob.status} (another chat)`;
    }
    const close = el("button", "iai-btn", "✕");
    close.title = "Close to the panel";
    close.addEventListener("click", closeStudio);
    head.append(title, status, close);
    studioRoot.appendChild(head);
    const tabs = el("div", "iai-studio-tabs");
    for (const [key, label] of [
      ["assistant", "Assistant"],
      ["gallery", `Gallery ${(state.gallery ?? []).length}`]
    ]) {
      const tabButton = el("button", `iai-tab${studioTab === key ? " active" : ""}`, label);
      tabButton.addEventListener("click", () => {
        studioTab = key;
        renderStudio();
      });
      tabs.appendChild(tabButton);
    }
    studioRoot.appendChild(tabs);
    const bar = el("div", "iai-studio-bar");
    const ctxWrap = el("label", "iai-hint");
    ctxWrap.appendChild(document.createTextNode("Context "));
    const ctxDown = el("button", "iai-btn", "▾");
    ctxDown.title = "Less context";
    const ctxInput = el("input");
    ctxInput.type = "number";
    ctxInput.min = "0";
    ctxInput.value = String(s().standalone.contextSize ?? 5);
    ctxInput.style.width = "52px";
    const ctxUp = el("button", "iai-btn", "▴");
    ctxUp.title = "More context";
    const setContext = (value) => {
      const next = Math.max(0, Math.floor(value));
      ctxInput.value = String(next);
      save({ standalone: { ...s().standalone, contextSize: next } });
    };
    ctxDown.addEventListener("click", () => setContext((s().standalone.contextSize ?? 5) - 1));
    ctxUp.addEventListener("click", () => setContext((s().standalone.contextSize ?? 5) + 1));
    ctxInput.addEventListener("change", () => setContext(Number(ctxInput.value) || 0));
    ctxWrap.append(ctxDown, ctxInput, ctxUp);
    bar.appendChild(ctxWrap);
    const countWrap = el("label", "iai-hint");
    countWrap.appendChild(document.createTextNode("Images "));
    const countDown = el("button", "iai-btn", "▾");
    countDown.title = "Fewer images";
    const countInput = el("input");
    countInput.type = "number";
    countInput.min = "1";
    countInput.removeAttribute("max");
    countInput.value = String(clampImageCount(s().standalone.imageCount));
    countInput.style.width = "46px";
    const countUp = el("button", "iai-btn", "▴");
    countUp.title = "More images";
    const setCount = (value) => {
      const next = clampImageCount(value);
      countInput.value = String(next);
      studioCount = next;
      save({ standalone: { ...s().standalone, imageCount: next } });
    };
    countDown.addEventListener("click", () => setCount(clampImageCount(s().standalone.imageCount) - 1));
    countUp.addEventListener("click", () => setCount(clampImageCount(s().standalone.imageCount) + 1));
    countInput.addEventListener("change", () => setCount(Number(countInput.value) || 1));
    countWrap.append(countDown, countInput, countUp);
    bar.appendChild(countWrap);
    const diaRow = el("label", "iai-hint");
    diaRow.appendChild(document.createTextNode("Diaporama "));
    const diaInput = el("input");
    diaInput.type = "number";
    diaInput.min = "1";
    diaInput.value = String(Math.max(1, s().standalone.slideshowSeconds || 5));
    diaInput.style.width = "46px";
    diaInput.addEventListener("change", () => {
      const next = Math.max(1, Number(diaInput.value) || 5);
      save({ standalone: { ...s().standalone, slideshowSeconds: next } });
    });
    diaRow.append(diaInput, document.createTextNode(" s"));
    bar.appendChild(diaRow);
    const sources = el("div", "iai-studio-sources");
    const sourceToggle = (label, checked, onChange, title) => {
      const wrap = el("label", "iai-hint");
      wrap.title = title ?? "";
      const box = el("input");
      box.type = "checkbox";
      box.checked = checked;
      box.addEventListener("change", () => onChange(box.checked));
      wrap.append(box, document.createTextNode(` ${label}`));
      return wrap;
    };
    sources.appendChild(sourceToggle("Character card", Boolean(s().standalone.includeCharacterCard), (value) => save({ standalone: { ...s().standalone, includeCharacterCard: value } }), "Every non-empty V2/V3 card field: description, personality, scenario, summary, creator notes, appearance, system prompt"));
    sources.appendChild(sourceToggle("First message", Boolean(s().standalone.includeFirstMessage), (value) => save({ standalone: { ...s().standalone, includeFirstMessage: value } })));
    sources.appendChild(sourceToggle("Tracker / prompt injection", Boolean(s().standalone.includeExtensionPrompts), (value) => save({ standalone: { ...s().standalone, includeExtensionPrompts: value } }), "Extensions, trackers and injected prompt blocks that parse data outside the chat"));
    sources.appendChild(sourceToggle("World info / lorebook", Boolean(s().standalone.includeWorldInfo), (value) => save({ standalone: { ...s().standalone, includeWorldInfo: value } }), "Active lorebook entries for this card"));
    bar.appendChild(sources);
    const autoWrap = el("label", "iai-hint");
    autoWrap.title = "When on, every new assistant reply automatically produces its images, in story order, without altering the roleplay.";
    const autoBox = el("input");
    autoBox.type = "checkbox";
    autoBox.checked = Boolean(s().standalone.autoGenerate);
    autoBox.addEventListener("change", () => {
      save({ standalone: { ...s().standalone, autoGenerate: autoBox.checked } });
      renderStudio();
    });
    autoWrap.append(autoBox, document.createTextNode(" Auto"));
    if (s().standalone.autoGenerate) {
      autoWrap.appendChild(el("span", "iai-pill", "on"));
    }
    bar.appendChild(autoWrap);
    const rawWrap = el("label", "iai-hint");
    rawWrap.title = "Keep the last raw planner reply (including reasoning) so it can be checked from the assistant menu. Overwritten by the next run.";
    const rawBox = el("input");
    rawBox.type = "checkbox";
    rawBox.checked = Boolean(s().standalone.saveRawOutput);
    rawBox.addEventListener("change", () => {
      save({ standalone: { ...s().standalone, saveRawOutput: rawBox.checked } });
      renderStudio();
    });
    rawWrap.append(rawBox, document.createTextNode(" Save raw output"));
    if (s().standalone.saveRawOutput) {
      rawWrap.appendChild(el("span", "iai-pill", "on"));
    }
    bar.appendChild(rawWrap);
    const rawOpen = el("button", "iai-btn", "Raw output");
    rawOpen.title = "Show the last raw planner reply (and its reasoning), exactly as the model returned it.";
    rawOpen.addEventListener("click", () => openRawOutputModal());
    bar.appendChild(rawOpen);
    const livePrefix = activePrefixes(s().prefixes);
    const prefixBox = el("label", "iai-hint");
    prefixBox.title = "Global prefix applied to every prompt. Edit the pair or save presets on the Global tab.";
    prefixBox.appendChild(document.createTextNode("Prefix "));
    const prefixSelect = el("select", "iai-select");
    const noneOpt = el("option");
    noneOpt.value = "";
    noneOpt.textContent = livePrefix.positive || livePrefix.negative ? "Live pair" : "— none —";
    prefixSelect.appendChild(noneOpt);
    for (const preset of ensurePrefixSettings(s().prefixes).presets) {
      const opt = el("option");
      opt.value = preset.id;
      opt.textContent = preset.name || "(unnamed)";
      prefixSelect.appendChild(opt);
    }
    prefixSelect.value = ensurePrefixSettings(s().prefixes).activePresetId;
    prefixSelect.addEventListener("change", () => {
      if (prefixSelect.value)
        save({ prefixes: applyPrefixPreset(s(), prefixSelect.value).prefixes });
      renderStudio();
    });
    prefixBox.appendChild(prefixSelect);
    bar.appendChild(prefixBox);
    const clear = el("button", "iai-btn", "Clear gallery");
    clear.addEventListener("click", () => {
      if (!state.chatId)
        return;
      ctx.sendToBackend({ type: "gallery_clear", chatId: state.chatId });
    });
    bar.appendChild(clear);
    studioRoot.appendChild(bar);
    if (studioTab === "gallery") {
      const body = el("div", "iai-studio-gallery");
      const entries = state.gallery ?? [];
      if (entries.length === 0) {
        body.appendChild(el("div", "iai-hint", "This chat has no standalone images yet."));
        const openEmpty = el("button", "iai-btn", "Open image viewer window");
        openEmpty.addEventListener("click", () => openViewer(0));
        body.appendChild(openEmpty);
      } else {
        for (const entry of entries) {
          const figure = el("figure", "iai-studio-cell");
          const img = el("img", "iai-thumb");
          img.src = entry.url;
          img.loading = "lazy";
          img.alt = entry.prompt || "generated image";
          img.addEventListener("click", () => openViewer(entries.indexOf(entry)));
          const caption = el("figcaption");
          const detach = el("button", "iai-btn", "↗");
          detach.title = s().standalone.viewerPlacement === "sidebar" ? "Open in the sidebar gallery" : "Open detached viewer";
          detach.addEventListener("click", () => openViewer(entries.indexOf(entry)));
          const remove = el("button", "iai-btn danger", "✕");
          remove.title = "Delete image";
          remove.addEventListener("click", () => {
            if (!state.chatId)
              return;
            ctx.sendToBackend({ type: "gallery_remove", chatId: state.chatId, id: entry.id });
          });
          caption.append(detach, remove);
          figure.append(img, caption);
          body.appendChild(figure);
        }
      }
      studioRoot.appendChild(body);
    } else {
      const body = el("div", "iai-studio-chat");
      if (studioLog.length === 0) {
        body.appendChild(el("div", "iai-hint", "Ask for one image or a chronological sequence. Story context is added automatically."));
      }
      for (const line of studioLog) {
        body.appendChild(el("div", `iai-studio-line ${line.role}`, line.text));
      }
      studioRoot.appendChild(body);
    }
    const foot = el("div", "iai-studio-foot");
    const input = el("textarea", "iai-area");
    input.rows = 2;
    input.placeholder = "Describe an image, or ask for a chronological sequence… (Enter sends, Shift+Enter newline)";
    input.style.minHeight = "46px";
    input.value = studioDraft;
    input.addEventListener("input", () => {
      studioDraft = input.value;
    });
    const send = el("button", "iai-btn primary iai-studio-send", "Generate");
    const stop = el("button", "iai-btn iai-studio-stop", "Stop");
    stop.disabled = !studioJob || studioJob.phase !== "planning" && studioJob.phase !== "generating";
    const submit = () => {
      const text = input.value.trim();
      if (!text)
        return;
      if (!state.chatId) {
        notice = "!Open a chat first.";
        render();
        return;
      }
      studioDraft = "";
      input.value = "";
      runStandalone(text);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    send.addEventListener("click", submit);
    stop.addEventListener("click", () => {
      ctx.sendToBackend({
        type: "standalone_stop",
        chatId: state.chatId ?? null,
        jobId: studioJob?.id
      });
      if (studioJob)
        studioJob = { ...studioJob, status: "Stopping…" };
      updateStudioProgress();
    });
    foot.append(input, send, stop);
    studioRoot.appendChild(foot);
  }
  async function runStandalone(request, options) {
    if (!state.chatId) {
      notice = "!Open a chat first.";
      render();
      return;
    }
    const auto = Boolean(options?.auto);
    studioLog = [{ role: "user", text: request || "Create images from this story context." }];
    if (!auto) {
      studioTab = "assistant";
      studioDraft = "";
    }
    renderStudio();
    ctx.sendToBackend({
      type: "standalone_run",
      requestId: requestId(),
      chatId: state.chatId,
      request,
      auto
    });
  }
  function renderGallery() {
    const box = card(state.charName ? `Gallery — ${state.charName}` : state.chatId ? "Gallery — this chat" : "Gallery");
    const entries = state.gallery ?? [];
    if (!state.chatId) {
      box.appendChild(el("div", "iai-hint", "Open a chat to see the images generated in it."));
      return box;
    }
    if (entries.length === 0) {
      box.appendChild(el("div", "iai-hint", "No images yet in this chat. Generate one, or run a rescan on the last messages."));
      return box;
    }
    box.appendChild(el("div", "iai-hint", `${entries.length} image(s) stored for this chat.`));
    const grid = el("div", "iai-gallery");
    for (const entry of entries) {
      const cell = el("div", "iai-cell");
      const img = el("img", "iai-thumb");
      img.src = entry.url;
      img.loading = "lazy";
      img.alt = entry.prompt || "generated image";
      img.addEventListener("click", () => openViewer(entries.indexOf(entry)));
      const remove = el("button", "iai-cell-x", "✕");
      remove.title = "Remove from this chat";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        ctx.sendToBackend({ type: "gallery_remove", chatId: state.chatId, id: entry.id });
      });
      cell.append(img, remove);
      grid.appendChild(cell);
    }
    box.appendChild(grid);
    const actions = el("div", "iai-row");
    const open = el("button", "iai-btn primary", "Open viewer");
    open.addEventListener("click", () => openViewer(0));
    const clear = el("button", "iai-btn danger", "Clear this chat");
    clear.addEventListener("click", () => {
      ctx.sendToBackend({ type: "gallery_clear", chatId: state.chatId });
      notice = "Gallery cleared for this chat.";
      render();
    });
    actions.append(open, clear);
    box.appendChild(actions);
    return box;
  }
  const viewer = createViewer({
    getEntries: () => (state.gallery ?? []).map((entry) => ({
      id: entry.id,
      url: entry.url,
      prompt: entry.prompt,
      createdAt: entry.createdAt
    })),
    getCooldown: () => s().standalone.slideshowSeconds,
    createFloatWidget: (options) => ctx.ui.createFloatWidget(options),
    addStyle: (css) => ctx.dom.addStyle(css),
    getZoom: () => parseZoom(JSON.stringify(s().viewerZoom ?? { scale: 1, nx: 0, ny: 0 })),
    setZoom: (state) => {
      save({ viewerZoom: { scale: state.scale, nx: state.nx, ny: state.ny } });
    },
    getDrawerWidth: () => {
      const panel = root.closest('[class*="drawer"]');
      return Math.round(panel?.getBoundingClientRect().width ?? 0);
    }
  });
  const sidebarGallery = createSidebarGallery({
    getEntries: () => (state.gallery ?? []).map((entry) => ({
      id: entry.id,
      url: entry.url,
      prompt: entry.prompt,
      createdAt: entry.createdAt
    })),
    getCooldown: () => s().standalone.slideshowSeconds,
    getZoom: () => parseZoom(JSON.stringify(s().viewerZoom ?? { scale: 1, nx: 0, ny: 0 })),
    setZoom: (state) => {
      save({ viewerZoom: { scale: state.scale, nx: state.nx, ny: state.ny } });
    },
    getTitle: () => state.charName ? `Gallery - ${state.charName}` : "Gallery",
    getAuto: () => Boolean(s().standalone?.autoGenerate),
    setAuto: (value) => {
      save({ standalone: { ...s().standalone, autoGenerate: Boolean(value) } });
      notice = value ? "Auto image generation is on." : "Auto image generation is off.";
      if (studioRoot)
        renderStudio();
    },
    onRequestRefresh: () => requestGallery(),
    onClose: () => sidebarGallery.showGrid(),
    onDelete: (url) => {
      const match = (state.gallery ?? []).find((entry) => entry.url === url);
      if (!match || !state.chatId)
        return;
      ctx.sendToBackend({ type: "gallery_remove", chatId: state.chatId, id: match.id });
    },
    onOpenFloat: (index) => viewer.open(index)
  });
  viewerTabRoot.appendChild(sidebarGallery.root);
  function syncViewerTab() {
    const count = (state.gallery ?? []).length;
    try {
      viewerTab.setBadge(count ? String(count) : null);
    } catch {}
    sidebarGallery.refresh();
  }
  viewerTab.onActivate(() => {
    sidebarGallery.activate();
  });
  function openViewer(index) {
    if (s().standalone.viewerPlacement === "sidebar") {
      const list = state.gallery ?? [];
      if (!list.length && index === 0) {
        syncViewerTab();
        viewerTab.activate();
        return;
      }
      syncViewerTab();
      sidebarGallery?.show(index);
      viewerTab.activate();
      return;
    }
    viewer.open(index);
  }
  function closeViewer() {
    viewer.close();
  }
  const offBackend = ctx.onBackendMessage((payload) => {
    const msg = payload;
    if (msg.type === "rule_saved") {
      const resolver = pendingRuleSave.get(msg.requestId);
      if (resolver) {
        pendingRuleSave.delete(msg.requestId);
        resolver(!msg.error);
      }
      if (msg.error)
        notice = `!${msg.error}`;
      return;
    }
    if (msg.type === "state_saved") {
      const pending = pendingSaves.get(msg.revision);
      if (pending) {
        pendingSaves.delete(msg.revision);
        if (msg.error) {
          saveError = msg.error;
          reloadState();
          pending.resolve();
          return;
        }
        saveError = "";
        pending.resolve();
      }
      return;
    }
    if (msg.type === "state") {
      const sameChat = msg.state.chatId === state.chatId;
      state = ensureDefaults(msg.state);
      if (!sameChat && !editing.replacement && !editing.filter)
        notice = "";
      if (!editing.replacement && !editing.filter)
        render();
      notifySettingsChanged();
      return;
    }
    if (msg.type === "character_list") {
      const resolver = pendingCharacters.get(msg.requestId);
      if (resolver) {
        pendingCharacters.delete(msg.requestId);
        resolver(msg.characters ?? []);
      }
      return;
    }
    if (msg.type === "direct_catalog_result") {
      if (catalogRequestKey && msg.requestId !== catalogRequestKey)
        return;
      catalogLoading = false;
      if (msg.catalog) {
        catalog.models = msg.catalog.models ?? [];
        catalog.vaes = msg.catalog.vaes ?? [];
        catalog.samplers = msg.catalog.samplers ?? [];
        catalog.schedulers = msg.catalog.schedulers ?? [];
        catalog.presets = msg.catalog.presets ?? [];
        catalog.textEncoders = msg.catalog.textEncoders ?? [];
        catalog.currentModel = msg.catalog.currentModel ?? "";
        catalog.error = msg.catalog.error ?? "";
        catalog.loras = msg.catalog.loras ?? [];
        catalog.checkpoints = msg.catalog.checkpoints ?? [];
        catalog.unets = msg.catalog.unets ?? [];
        catalogError = "";
        directNotice = msg.note === "comfy" || msg.catalog.note ? msg.catalog.models?.length ? `ComfyUI: ${catalog.checkpoints.length} checkpoint(s), ${catalog.unets.length} UNET(s), ${catalog.vaes.length} VAE(s), ${catalog.textEncoders.length} CLIP(s), ${catalog.samplers.length} sampler(s), ${catalog.loras.length} LoRA(s).` : "ComfyUI server reachable, but it listed no models." : `Loaded ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers, ${catalog.vaes.length} VAEs, ${catalog.textEncoders.length} text encoders.`;
      } else {
        catalog.error = msg.error ?? "Could not read the backend.";
        directNotice = `!${catalog.error}`;
        catalogError = catalog.error;
      }
      render();
      return;
    }
    if (msg.type === "direct_test_result") {
      directNotice = msg.ok ? msg.note ?? "Backend reachable." : `!${msg.error ?? "Test failed"}`;
      render();
      return;
    }
    if (msg.type === "chat_resolved") {
      const pending = pendingResolve.get(msg.requestId);
      if (pending) {
        pendingResolve.delete(msg.requestId);
        pending({
          characterId: msg.characterId ?? null,
          charName: msg.charName ?? null,
          charAvatar: msg.charAvatar ?? null
        });
      }
      return;
    }
    if (msg.type === "separate_planned") {
      const pending = pendingSeparate.get(msg.requestId);
      if (pending) {
        pendingSeparate.delete(msg.requestId);
        pending({ plan: msg.plan, slots: msg.slots, error: msg.error });
      }
      return;
    }
    if (msg.type === "separate_generated") {
      const pending = pendingSeparateGeneration.get(msg.requestId);
      if (pending) {
        pendingSeparateGeneration.delete(msg.requestId);
        pending(msg.url ? { url: msg.url } : null);
      }
      return;
    }
    if (msg.type === "separate_applied") {
      if (!msg.ok)
        notice = `!${msg.error ?? "Could not write the images into the message."}`;
      render();
      return;
    }
    if (msg.type === "planner_options_result") {
      state.textConnections = msg.connections ?? [];
      state.presetOptions = msg.presets ?? [];
      state.presetOptionsNote = msg.note;
      notice = msg.error ? `!${msg.error}` : msg.note ? `!${msg.note}` : `Planner options refreshed: ${state.textConnections.length} connection(s), ${state.presetOptions.length} preset(s).`;
      notifySettingsChanged();
      render();
      return;
    }
    if (msg.type === "raw_output") {
      const pending = pendingRawOutput.get(msg.requestId);
      if (pending) {
        pendingRawOutput.delete(msg.requestId);
        pending(msg.output ?? null, msg.error);
      }
      return;
    }
    if (msg.type === "st_import_result") {
      const pending = pendingStImport.get(msg.requestId);
      if (pending) {
        pendingStImport.delete(msg.requestId);
        pending(msg);
      }
      return;
    }
    if (msg.type === "st_snapshot_result") {
      const pending = pendingStSnapshot.get(msg.requestId);
      if (pending) {
        pendingStSnapshot.delete(msg.requestId);
        pending({ data: msg.data, counts: msg.counts, error: msg.error });
      }
      return;
    }
    if (msg.type === "scene_state") {
      if (msg.chatId === state.chatId) {
        sceneEntries = msg.entries ?? [];
        sceneLastPrompts = msg.lastPrompts ?? [];
        sceneManual = msg.manual === true;
        render();
      }
      return;
    }
    if (msg.type === "model_reply") {
      const pending = pendingModel.get(msg.requestId);
      if (pending) {
        pendingModel.delete(msg.requestId);
        if (msg.error)
          pending.reject(new Error(msg.error));
        else
          pending.resolve({ text: msg.text, turns: msg.turns?.length ? msg.turns : [msg.text] });
      }
      return;
    }
    if (msg.type === "standalone_planned") {
      return;
    }
    if (msg.type === "standalone_job") {
      const previous = studioJob;
      studioJob = msg.job ?? null;
      busy = false;
      if (studioJob && !studioLog.length) {
        studioLog = [{
          role: "user",
          text: studioJob.origin === "auto" ? "Create images from the new story activity." : "Create images from this story context."
        }];
      }
      if (studioJob && studioJob.phase === "generating" && studioJob.total > 0 && (previous?.total !== studioJob.total || previous?.phase !== "generating")) {
        studioLog.push({ role: "assistant", text: `Prepared ${studioJob.total} image prompt(s). Generating…` });
      }
      if (studioRoot)
        renderStudio();
      render();
      return;
    }
    if (msg.type === "standalone_progress") {
      if (msg.job)
        studioJob = msg.job;
      updateStudioProgress();
      return;
    }
    if (msg.type === "standalone_result") {
      const stopped = msg.exitStopped;
      if (msg.error)
        studioLog.push({ role: "assistant", text: `Error: ${msg.error}` });
      else if (stopped)
        studioLog.push({ role: "assistant", text: `Stopped — ${msg.generated} image(s) added.` });
      else
        studioLog.push({ role: "assistant", text: `Done — ${msg.generated} image(s) added to this chat.` });
      if (msg.generated > 0)
        studioTab = "gallery";
      renderStudio();
      return;
    }
    if (msg.type === "gallery") {
      if (msg.chatId === state.chatId) {
        state.gallery = msg.entries;
        viewer.refresh();
        syncViewerTab();
        renderStudio();
        render();
      }
      return;
    }
    if (msg.type === "run_result") {
      busy = false;
      notice = msg.error ? `!${msg.error}` : msg.generated > 0 ? `Generated ${msg.generated} image(s)${msg.failed ? `, ${msg.failed} failed` : ""}.` : msg.failed ? `!${msg.failed} generation(s) failed.` : "No pic tags found in those messages.";
      render();
      return;
    }
  });
  function adoptRenamedPresetFields(raw) {
    if (!raw || typeof raw !== "object")
      return raw;
    const direct = raw.direct;
    if (!direct || !Array.isArray(direct.presets))
      return raw;
    const presets = direct.presets.map((entry) => {
      if (!entry || typeof entry !== "object")
        return entry;
      const preset = entry;
      const positiveHead = typeof preset.positiveHead === "string" ? preset.positiveHead : String(preset.positive ?? "");
      const negativeHead = typeof preset.negativeHead === "string" ? preset.negativeHead : String(preset.negativeSuffix ?? "");
      const { positive: _dropPositive, negativeSuffix: _dropNegative, ...rest } = preset;
      return { ...rest, positiveHead, negativeHead };
    });
    return { ...raw, direct: { ...direct, presets } };
  }
  function ensureDefaults(next) {
    next = adoptRenamedPresetFields(next);
    return {
      ...next,
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        ...next.settings ?? {},
        planner: { ...DEFAULT_PLANNER, ...(next.settings ?? {}).planner },
        aiEditor: {
          ...DEFAULT_AI_EDITOR,
          ...(next.settings ?? {}).aiEditor,
          presets: Array.isArray((next.settings ?? {}).aiEditor?.presets) ? (next.settings ?? {}).aiEditor.presets : []
        },
        separate: { ...DEFAULT_SETTINGS.separate, ...(next.settings ?? {}).separate },
        standalone: { ...DEFAULT_SETTINGS.standalone, ...(next.settings ?? {}).standalone },
        promptInjection: { ...DEFAULT_SETTINGS.promptInjection, ...(next.settings ?? {}).promptInjection },
        sceneLibrary: { ...DEFAULT_SETTINGS.sceneLibrary, ...(next.settings ?? {}).sceneLibrary },
        charPrompts: (next.settings ?? {}).charPrompts ?? {},
        charPrefixes: (next.settings ?? {}).charPrefixes ?? {},
        charSceneEnabled: (next.settings ?? {}).charSceneEnabled ?? {},
        charSceneCategories: (next.settings ?? {}).charSceneCategories ?? {},
        prefixes: ensurePrefixSettings((next.settings ?? {}).prefixes),
        activeCharSlot: (next.settings ?? {}).activeCharSlot ?? {},
        presets: (next.settings ?? {}).presets ?? [],
        replacements: (next.settings ?? {}).replacements ?? [],
        filters: (next.settings ?? {}).filters ?? [],
        repFolders: (next.settings ?? {}).repFolders ?? [],
        repCategories: (next.settings ?? {}).repCategories ?? [],
        folderCategories: (next.settings ?? {}).folderCategories ?? {}
      },
      imageConnections: next.imageConnections ?? [],
      textConnections: next.textConnections ?? [],
      presetOptions: next.presetOptions ?? [],
      presetOptionsNote: next.presetOptionsNote,
      gallery: next.gallery ?? []
    };
  }
  async function prime() {
    const fromUrl = chatIdFromUrl();
    const apply = async (chatId, characterId) => {
      if (!chatId)
        return false;
      state.chatId = chatId;
      if (!characterId) {
        const resolved = await resolveChat(chatId);
        if (resolved?.characterId) {
          state.charId = resolved.characterId;
          state.charName = resolved.charName;
          state.charAvatar = resolved.charAvatar ?? undefined;
          if (!state.charName)
            state.charName = `character ${resolved.characterId.slice(0, 8)}`;
          return true;
        }
      }
      state.charId = characterId ?? null;
      const character = characterId ? await ctx.characters?.get?.(characterId).catch(() => null) : null;
      state.charName = character?.name ?? state.charName;
      state.charAvatar = avatarOf(character) ?? state.charAvatar;
      if (!state.charName && state.charId)
        state.charName = `character ${state.charId.slice(0, 8)}`;
      return true;
    };
    try {
      const sync = ctx.getActiveChat?.();
      if (sync?.chatId) {
        if (await apply(sync.chatId, sync.characterId ?? undefined)) {
          ctx.sendToBackend({ type: "hello", chatId: state.chatId });
          if (state.chatId) {
            ctx.sendToBackend({ type: "scene_get", chatId: state.chatId });
          }
          render();
          return;
        }
      }
    } catch {}
    for (const delay of [0, 400, 1200, 2500, 4000]) {
      if (delay)
        await new Promise((resolve) => window.setTimeout(resolve, delay));
      try {
        const active = await ctx.chats?.getActive?.();
        if (active?.id && await apply(active.id, active.character_id))
          break;
      } catch {}
      if (!state.chatId && fromUrl && await apply(fromUrl))
        break;
    }
    if (!state.chatId && fromUrl)
      await apply(fromUrl);
    ctx.sendToBackend({ type: "hello", chatId: state.chatId });
    if (state.chatId) {
      ctx.sendToBackend({ type: "scene_get", chatId: state.chatId });
    }
    render();
  }
  let lastSeenChatId = null;
  function watchActiveChat() {
    const tick = async () => {
      try {
        const fromUrl = chatIdFromUrl();
        let chatId = fromUrl;
        if (!chatId) {
          const sync = ctx.getActiveChat?.();
          chatId = sync?.chatId ?? null;
        }
        if (!chatId)
          return;
        if (chatId === state.chatId && state.charId)
          return;
        lastSeenChatId = chatId;
        const resolved = await resolveChat(chatId);
        if (resolved?.characterId) {
          state.chatId = chatId;
          state.charId = resolved.characterId;
          state.charName = resolved.charName ?? `character ${resolved.characterId.slice(0, 8)}`;
          state.charAvatar = resolved.charAvatar ?? undefined;
          editing.replacement = null;
          editing.filter = null;
          sceneEntries = [];
          sceneLastPrompts = [];
          sceneManual = false;
          sceneExpanded = new Set;
          ctx.sendToBackend({ type: "scene_get", chatId });
          render();
        }
      } catch {}
    };
    tick();
    const interval = window.setInterval(() => void tick(), 1500);
    chatWatchCleanup = () => window.clearInterval(interval);
  }
  let chatWatchCleanup = null;
  function resolveChat(chatId) {
    const requestId = requestIdSafe();
    return new Promise((resolve) => {
      pendingResolve.set(requestId, resolve);
      ctx.sendToBackend({ type: "resolve_chat", requestId, chatId });
      window.setTimeout(() => {
        if (pendingResolve.delete(requestId))
          resolve(null);
      }, 8000);
    });
  }
  const pendingRuleSave = new Map;
  const pendingResolve = new Map;
  async function importStDataForCard() {
    if (!state.charId || !state.charName)
      return;
    await loadEmbeddedData();
    const hasSnapshot = await ensureStSnapshot();
    if (!hasSnapshot) {
      notice = "!No SillyTavern snapshot stored. Add st-snapshot.json to the extension storage (built from your SillyTavern settings.json) to import from SillyTavern.";
      render();
      return;
    }
    const snapshot = characterSnapshot(state.charName);
    if (!snapshot) {
      notice = `!No SillyTavern data found for ${state.charName}.`;
      render();
      return;
    }
    const charId = state.charId;
    const patch = {};
    if (snapshot.prefix !== null) {
      patch.charPrefixes = perCardPatch(s().charPrefixes, snapshot.prefix);
    }
    if (snapshot.prompts?.length) {
      patch.charPrompts = perCardPatch(s().charPrompts, snapshot.prompts);
    }
    if (snapshot.activeSlot !== undefined && snapshot.activeSlot !== null) {
      patch.activeCharSlot = perCardPatch(s().activeCharSlot, snapshot.activeSlot);
    }
    if (Object.keys(patch).length)
      save(patch);
    let restored = 0;
    for (const rule of snapshot.replacements) {
      const item = { ...rule, scope: "character", charId };
      if (!item.id)
        continue;
      await saveRuleAndConfirm(item);
      restored++;
    }
    for (const rule of snapshot.filters) {
      const item = { ...rule, scope: "character", charId };
      if (!item.id)
        continue;
      await saveFilterAndConfirm(item);
      restored++;
    }
    notice = `Restored SillyTavern data for ${snapshot.name}: prefix, prompts and ${restored} rule(s).`;
    render();
  }
  function confirmModal(title, lines, confirmLabel) {
    return new Promise((resolve) => {
      const back = el("div", "iai-modalback");
      const box = el("div", "iai-modal");
      box.appendChild(el("div", "iai-title", title));
      for (const line of lines)
        box.appendChild(el("div", "iai-hint", line));
      const foot = el("div", "iai-row");
      const done = (value) => {
        back.remove();
        resolve(value);
      };
      foot.append(button(confirmLabel, () => done(true), "danger"), button("Cancel", () => done(false)));
      box.appendChild(foot);
      back.appendChild(box);
      back.addEventListener("click", (event) => {
        if (event.target === back)
          done(false);
      });
      document.body.appendChild(back);
    });
  }
  const pendingSeparate = new Map;
  const pendingSeparateGeneration = new Map;
  const pendingRawOutput = new Map;
  const pendingStImport = new Map;
  const pendingStSnapshot = new Map;
  let stSnapshotRequested = false;
  async function ensureStSnapshot() {
    if (stSnapshotRequested)
      return true;
    const result = await new Promise((resolve) => {
      const rid = requestIdSafe();
      pendingStSnapshot.set(rid, (answer) => {
        pendingStSnapshot.delete(rid);
        resolve(answer.data && typeof answer.data === "object" ? answer : null);
      });
      ctx.sendToBackend({ type: "st_snapshot_get", requestId: rid });
      window.setTimeout(() => {
        if (pendingStSnapshot.delete(rid))
          resolve(null);
      }, 15000);
    });
    if (result?.data) {
      seedStData(result.data);
      stSnapshotRequested = true;
      return true;
    }
    return false;
  }
  function openRawOutputModal() {
    const rid = requestIdSafe();
    pendingRawOutput.set(rid, (output, error) => {
      if (!output && !error) {
        notice = '!No raw output saved yet. Tick "Save raw output" in the studio and run a generation.';
        render();
        return;
      }
      if (error) {
        notice = `!${error}`;
        render();
        return;
      }
      if (!output)
        return;
      const back = el("div", "iai-modalback");
      const box = el("div", "iai-modal iai-rawmodal");
      box.appendChild(el("div", "iai-mtitle", "Last raw output"));
      const meta = el("div", "iai-hint");
      meta.textContent = `${new Date(output.savedAt).toLocaleString()} - ${output.preset} - via ${output.via} - ` + `${output.requestMessages} request message(s), ${output.requestChars.toLocaleString()} chars in, ` + `${output.replyChars.toLocaleString()} chars out` + (output.reasoning ? `, ${output.reasoning.length.toLocaleString()} chars reasoning` : "");
      box.appendChild(meta);
      if (output.note) {
        box.appendChild(el("div", "iai-hint", output.note));
      }
      if (output.chatId !== state.chatId) {
        box.appendChild(el("div", "iai-hint iai-err", "This output is from a different chat than the one open now."));
      }
      if (output.error) {
        box.appendChild(el("div", "iai-hint iai-err", `Run failed: ${output.error}`));
      }
      const replyText = output.reply ?? "";
      const reasoningText = output.reasoning ?? "";
      const body = el("textarea", "iai-area iai-rawtext");
      body.readOnly = true;
      body.value = replyText || (output.error ? "" : "(empty reply)");
      body.placeholder = output.error ? "The run failed before a reply was returned." : "";
      body.rows = reasoningText ? 14 : 22;
      body.spellcheck = false;
      box.appendChild(body);
      if (reasoningText) {
        box.appendChild(el("div", "iai-hint", `Reasoning / chain of thought (${reasoningText.length.toLocaleString()} chars)`));
        const reason = el("textarea", "iai-area iai-rawtext");
        reason.readOnly = true;
        reason.value = reasoningText;
        reason.rows = 12;
        reason.spellcheck = false;
        box.appendChild(reason);
      }
      const foot = el("div", "iai-modalrow");
      foot.appendChild(button("Copy", () => {
        navigator.clipboard?.writeText(replyText).catch(() => {
          return;
        });
      }));
      if (reasoningText) {
        foot.appendChild(button("Copy reasoning", () => {
          navigator.clipboard?.writeText(reasoningText).catch(() => {
            return;
          });
        }));
      }
      foot.appendChild(button("Delete", () => {
        const clearId = requestIdSafe();
        pendingRawOutput.set(clearId, () => {
          notice = "Raw output cleared.";
          back.remove();
          render();
        });
        ctx.sendToBackend({ type: "raw_output_clear", requestId: clearId });
      }));
      foot.appendChild(button("Close", () => back.remove()));
      box.appendChild(foot);
      back.appendChild(box);
      back.addEventListener("click", (event) => {
        if (event.target === back)
          back.remove();
      });
      document.body.appendChild(back);
    });
    ctx.sendToBackend({ type: "raw_output_get", requestId: rid });
  }
  async function runSeparateMode(messageId) {
    if (!state.chatId) {
      notice = "!Open a chat first.";
      render();
      return;
    }
    const requestId = requestIdSafe();
    notice = "Separate mode: planning slot prompts…";
    render();
    const planned = await new Promise((resolve) => {
      pendingSeparate.set(requestId, resolve);
      ctx.sendToBackend({
        type: "separate_plan",
        requestId,
        chatId: state.chatId,
        messageId,
        imageCount: s().separate.imageCount,
        contextSize: s().separate.contextSize
      });
      window.setTimeout(() => {
        if (pendingSeparate.delete(requestId))
          resolve({ error: "The planner timed out." });
      }, 120000);
    });
    if (planned.error || !planned.plan?.length) {
      notice = `!${planned.error ?? "The planner returned no prompts."}`;
      render();
      return;
    }
    notice = `Separate mode: generating ${planned.plan.length} image(s)…`;
    render();
    const images = [];
    for (const item of planned.plan) {
      const marker = planned.slots?.find((slot) => slot.number === item.slot)?.marker ?? "";
      const generated = await new Promise((resolve) => {
        const id = requestIdSafe();
        pendingSeparateGeneration.set(id, resolve);
        ctx.sendToBackend({
          type: "separate_generate",
          requestId: id,
          chatId: state.chatId,
          prompt: item.prompt
        });
        window.setTimeout(() => {
          if (pendingSeparateGeneration.delete(id))
            resolve(null);
        }, 180000);
      });
      if (generated?.url)
        images.push({ marker, url: generated.url, slot: item.slot });
    }
    if (!images.length) {
      notice = "!Separate mode: no images were returned.";
      render();
      return;
    }
    ctx.sendToBackend({
      type: "separate_apply",
      chatId: state.chatId,
      messageId,
      images
    });
    notice = `Separate mode: ${images.length} image(s) inserted.`;
    render();
  }
  function installMessageButtons() {
    const generate = (messageId) => {
      generateFromMessage(messageId);
    };
    const decorateRow = () => {
      for (const bubble of Array.from(document.querySelectorAll("[data-message-id]"))) {
        const row = bubble.querySelector('.mes_buttons, [class*="message-actions"], [class*="messageActions"]');
        if (!row || row.querySelector(".iai-msg-btn"))
          continue;
        const id = bubble.getAttribute("data-message-id");
        if (!id)
          continue;
        const node = document.createElement("button");
        node.className = "iai-msg-btn";
        node.type = "button";
        node.title = "Generate an image from this message";
        node.textContent = "\uD83D\uDDBC️";
        node.addEventListener("click", (event) => {
          event.stopPropagation();
          generate(id);
        });
        row.appendChild(node);
        const galleryBtn = document.createElement("button");
        galleryBtn.className = "iai-msg-btn";
        galleryBtn.type = "button";
        galleryBtn.title = "Open the standalone gallery";
        galleryBtn.textContent = "\uD83D\uDDBC";
        galleryBtn.style.marginLeft = "2px";
        galleryBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          openGalleryCentered();
        });
        row.appendChild(galleryBtn);
      }
    };
    const menuItem = (menu, action, label, run) => {
      const item = document.createElement("button");
      item.setAttribute("data-iai-action", action);
      item.type = "button";
      item.textContent = label;
      item.className = "iai-msg-btn";
      item.style.cssText = "display:block;width:100%;text-align:left;margin:2px 0;";
      item.addEventListener("click", (clickEvent) => {
        clickEvent.stopPropagation();
        clickEvent.preventDefault();
        menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        run();
      });
      menu.appendChild(item);
    };
    let pending = null;
    let watcher = null;
    const inject = () => {
      if (!pending)
        return true;
      const menu = document.querySelector('[role="menu"], [data-radix-menu-content], .context-menu, [class*="contextMenu"]');
      if (!menu)
        return false;
      if (menu.querySelector("[data-iai-action]"))
        return true;
      const messageId = pending;
      menuItem(menu, "generate", "\uD83D\uDDBC️ Generate image from this message", () => generate(messageId));
      menuItem(menu, "gallery", "\uD83D\uDDC2️ Open standalone gallery", () => openGalleryCentered());
      return true;
    };
    const stopWatching = () => {
      watcher?.disconnect();
      watcher = null;
    };
    const watch = () => {
      if (watcher)
        return;
      watcher = new MutationObserver(() => {
        if (inject()) {
          stopWatching();
          pending = null;
        }
      });
      watcher.observe(document.body, { childList: true, subtree: true });
      window.setTimeout(() => {
        stopWatching();
        pending = null;
      }, 1e4);
    };
    const onContext = (event) => {
      const target = event.target;
      const bubble = target?.closest?.("[data-message-id]");
      if (!bubble)
        return;
      const messageId = bubble.getAttribute("data-message-id");
      if (!messageId)
        return;
      pending = messageId;
      window.requestAnimationFrame(() => {
        if (inject())
          pending = null;
        else
          watch();
      });
    };
    document.addEventListener("contextmenu", onContext, true);
    const observer = new MutationObserver(() => decorateRow());
    observer.observe(document.body, { childList: true, subtree: true });
    decorateRow();
    return () => {
      observer.disconnect();
      document.removeEventListener("contextmenu", onContext, true);
      stopWatching();
    };
  }
  async function generateFromMessage(messageId) {
    const mode = s().generationMode;
    if (mode === "together") {
      notice = "!Selected-message generation works in Separate or Standalone mode.";
      render();
      return;
    }
    if (mode === "separate") {
      await runSeparateMode(messageId);
      return;
    }
    openStudio();
    await runStandalone("Create images from the selected target message.");
  }
  function chatIdFromUrl() {
    const match = /\/chat\/([0-9a-zA-Z-]{8,})/.exec(window.location.pathname || "");
    return match ? match[1] : null;
  }
  function avatarOf(character) {
    const record = character;
    if (!record)
      return null;
    for (const key of ["avatar_path", "avatar_filename", "avatar_url", "avatarUrl", "avatar", "image_url", "imageUrl", "image"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim())
        return value;
    }
    const meta = record.metadata;
    if (meta) {
      for (const key of ["avatar", "image"]) {
        const value = meta[key];
        if (typeof value === "string" && value.trim())
          return value;
      }
    }
    return null;
  }
  function currentKeys() {
    return characterKeyCandidates({
      characterId: state.charId,
      characterName: state.charName,
      avatarUrl: state.charAvatar ?? null
    });
  }
  function perCardPatch(map, value) {
    const keys = currentKeys();
    const next = { ...map };
    const targets = keys.filter((k) => k === keys[0] || Object.prototype.hasOwnProperty.call(map, k));
    for (const k of targets)
      next[k] = value;
    if (!targets.length && keys[0])
      next[keys[0]] = value;
    return next;
  }
  const offAutoSeparate = ctx.events.on("MESSAGE_SENT", (payload) => {
    if (!s().separate.enabled)
      return;
    if (s().generationMode !== "separate")
      return;
    const record = payload;
    const id = record?.messageId ?? record?.message?.id;
    if (!id)
      return;
    if (record?.message?.is_user)
      return;
    window.setTimeout(() => {
      runSeparateMode(id);
    }, 400);
  });
  const offChatSwitch = ctx.events.on("CHAT_SWITCHED", async (payload) => {
    const chatId = payload?.chatId ?? null;
    if (!chatId) {
      state.chatId = null;
      state.charId = null;
      state.charName = null;
      state.charAvatar = undefined;
      editing.replacement = null;
      editing.filter = null;
      render();
      return;
    }
    lastSeenChatId = chatId;
    const resolved = await resolveChat(chatId);
    state.chatId = chatId;
    if (resolved?.characterId) {
      state.charId = resolved.characterId;
      state.charName = resolved.charName ?? `character ${resolved.characterId.slice(0, 8)}`;
      state.charAvatar = resolved.charAvatar ?? undefined;
    } else {
      state.charId = null;
      state.charName = null;
      state.charAvatar = undefined;
    }
    editing.replacement = null;
    editing.filter = null;
    state.gallery = [];
    sceneEntries = [];
    sceneLastPrompts = [];
    sceneManual = false;
    sceneExpanded = new Set;
    ctx.sendToBackend({ type: "scene_get", chatId });
    requestGallery();
    render();
  });
  render();
  prime();
  watchActiveChat();
  const offMessageButtons = installMessageButtons();
  return () => {
    offMessageButtons();
    offAutoSeparate();
    chatWatchCleanup?.();
    offBackend();
    offChatSwitch();
    offSettingsStudio();
    manager.destroy();
    closeViewer();
    closeStudio();
    sidebarGallery.destroy();
    try {
      viewerTab.destroy();
    } catch {}
    tab.destroy();
    removeStyle();
    ctx.dom.cleanup();
  };
}
export {
  setup
};
