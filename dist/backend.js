// @bun
// src/image-service.ts
var policy = { requires: ["image_gen", "chats"] };
function imageService(api, generate) {
  const tickets = new Map;
  function announce(uid) {
    if (!api.rpcPool?.handle || !api.permissions.has("image_gen") || !api.permissions.has("chats"))
      return;
    api.rpcPool.sync("image.v1", { version: 1, bytes: true, name: "Ikarus Auto Image" }, policy);
    api.rpcPool.handle("image.v1.ticket", async ({ requesterExtensionId }) => {
      const id = await api.uuid.v4();
      tickets.set(id, { uid, caller: requesterExtensionId });
      setTimeout(() => tickets.delete(id), 30000);
      return id;
    }, policy);
  }
  async function start(uid, id) {
    const ticket = tickets.get(id);
    if (!ticket || ticket.uid !== uid)
      return;
    tickets.delete(id);
    const channel = "image.v1.result." + id;
    let result = { state: "running" };
    const parts = [];
    api.rpcPool.handle(channel, ({ requesterExtensionId }) => {
      if (requesterExtensionId !== ticket.caller)
        throw Error("Wrong image job owner");
      return result;
    }, policy);
    try {
      const job = await api.rpcPool.read(ticket.caller + ".image.v1.request." + id);
      if (!job || typeof job.chatId !== "string" || !job.chatId || typeof job.prompt !== "string" || !job.prompt.trim() || job.negativePrompt !== undefined && typeof job.negativePrompt !== "string")
        throw Error("Invalid image request");
      const imageId = await generate(uid, job);
      if (!imageId)
        throw Error("No image ID");
      if (job.bytes === true) {
        const bytes = await api.images.readBinary(imageId, uid);
        for (let i = 0;i < bytes.length; i += 196608) {
          const part = channel + ".part" + parts.length;
          const encoded = Buffer.from(bytes.subarray(i, i + 196608)).toString("base64");
          api.rpcPool.handle(part, ({ requesterExtensionId }) => {
            if (requesterExtensionId !== ticket.caller)
              throw Error("Wrong image job owner");
            return encoded;
          }, policy);
          parts.push(part);
        }
      }
      result = { state: "done", imageId, parts: parts.length };
    } catch (e) {
      api.log.warn("Image service: " + String(e));
      result = {
        state: "error",
        error: "Auto Image failed. Check its selected connection or Direct preset and extension log."
      };
    } finally {
      setTimeout(() => {
        for (const part of parts)
          api.rpcPool.unregister(part);
        api.rpcPool.unregister(channel);
      }, 60000);
    }
  }
  return { announce, start };
}

// src/scenes.ts
var DEFAULT_REGEX_SOURCE = '\\[pic[^\\]]*?prompt="([^"]*)"[^\\]]*?\\]';
var FALLBACK_PIC_REGEX = /[\[<]pic\b[^>\]]*?prompt="([^"]*)"[^>\]]*?[\]>]/gi;
function regexFromString(source) {
  const raw = String(source ?? "").trim();
  if (!raw)
    return null;
  const literal = raw.match(/^\/([\s\S]*)\/([gimsuy]*)$/);
  try {
    return literal ? new RegExp(literal[1], literal[2]) : new RegExp(raw, "gi");
  } catch {
    return null;
  }
}
function regexBody(source) {
  return String(source ?? "").trim().replace(/^\/|\/[gimsuy]*$/g, "");
}
function getImagePromptMatches(text, regexSource) {
  const found = [];
  const seen = new Set;
  const add = (full, prompt) => {
    if (!full || typeof prompt !== "string" || seen.has(full))
      return;
    seen.add(full);
    found.push({ full, prompt });
  };
  const source = String(text ?? "");
  const configured = regexFromString(regexSource);
  if (configured) {
    if (configured.global) {
      for (const match of source.matchAll(configured))
        add(match?.[0], match?.[1]);
    } else {
      const match = source.match(configured);
      add(match?.[0], match?.[1]);
    }
  }
  FALLBACK_PIC_REGEX.lastIndex = 0;
  for (const match of source.matchAll(FALLBACK_PIC_REGEX))
    add(match?.[0], match?.[1]);
  return found;
}
function normalizePicPrompts(text) {
  let result = String(text ?? "").replace(/(?:[*_~`]+\s*|[(\[{<]\s*)pic\s+prompt\s*=\s*"([^"]*?)"\s*(?:[*_~`]+|[)\]}>])/gi, (_match, prompt) => `[pic prompt="${prompt}"]`);
  result = result.replace(/(?<![[\w])pic\s+prompt\s*=\s*"([^"]*?)"(?![^\s\]]*\])/gi, (_match, prompt) => `[pic prompt="${prompt}"]`);
  return result;
}
function stripPicTags(text, regexSource) {
  const body = regexBody(regexSource || DEFAULT_REGEX_SOURCE);
  try {
    return String(text ?? "").replace(new RegExp(body, "gi"), "").trim();
  } catch {
    return String(text ?? "");
  }
}
var SCENE_TYPES = ["location", "character", "outfit", "object"];
var SCENE_TYPE_ALIASES = {
  place: "location",
  setting: "location",
  room: "location",
  area: "location",
  person: "character",
  npc: "character",
  char: "character",
  creature: "character",
  clothing: "outfit",
  clothes: "outfit",
  costume: "outfit",
  armor: "outfit",
  armour: "outfit",
  item: "object",
  prop: "object",
  weapon: "object",
  vehicle: "object"
};
var SCENE_MAX_NEW_PER_TURN = 12;
var SCENE_BLOCK_REGEX = /(?:```[a-z]*[ \t]*\n?)?<scene_library>([\s\S]*?)<\/scene_library>(?:[ \t]*\n?```)?/gi;
var DEFAULT_SCENE_CATEGORIES = {
  character: true,
  outfit: true,
  location: true,
  object: true,
  flat: false,
  triggers: false
};
var SCENE_CATEGORY_ORDER = ["character", "outfit", "location", "object"];
var SCENE_CATEGORY_PLURAL = {
  character: "characters",
  outfit: "outfits",
  location: "locations",
  object: "objects"
};
function enabledSceneCategories(config) {
  const merged = { ...DEFAULT_SCENE_CATEGORIES, ...config ?? {} };
  return SCENE_CATEGORY_ORDER.filter((type) => merged[type] !== false);
}
function sceneCategoryPhrase(types) {
  const words = types.map((type) => SCENE_CATEGORY_PLURAL[type]);
  if (words.length === 0)
    return "nothing";
  if (words.length === 1)
    return words[0];
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
function sceneKey(name) {
  return String(name ?? "").toLowerCase().replace(/[\s_-]+/g, " ").replace(/^[\s"'`*]+|[\s"'`*]+$/g, "").trim();
}
function parseSceneTriggers(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((value) => String(value ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))];
  }
  return [...new Set(String(raw ?? "").split(/[,;|\n]/).map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean))];
}
function triggerPattern(trigger) {
  const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const left = /^[\p{L}\p{N}]/u.test(trigger) ? "(?<![\\p{L}\\p{N}])" : "";
  const right = /[\p{L}\p{N}]$/u.test(trigger) ? "(?![\\p{L}\\p{N}])" : "";
  return `${left}${escaped}${right}`;
}
function sceneTriggerMatches(text, triggers) {
  const keys = parseSceneTriggers(triggers);
  if (keys.length === 0)
    return false;
  const haystack = String(text ?? "");
  if (!haystack.trim())
    return false;
  for (const key of keys) {
    try {
      if (new RegExp(triggerPattern(key), "iu").test(haystack))
        return true;
    } catch {
      if (haystack.toLowerCase().includes(key.toLowerCase()))
        return true;
    }
  }
  return false;
}
function sceneTriggerSource(...parts) {
  return parts.map((part) => String(part ?? "")).filter((part) => part.trim()).join(`
`);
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
function parseSceneLibraryLine(rawLine) {
  let line = String(rawLine ?? "").trim().replace(/^(?:[-*\u2022]\s*|\d+[.)]\s+)/, "");
  if (!line || line.startsWith("#"))
    return null;
  const parts = line.split("|").map((piece) => piece.trim());
  if (parts.length < 3)
    return null;
  const rawType = parts[0].toLowerCase().replace(/[\[\]()]/g, "").trim();
  const type = SCENE_TYPE_ALIASES[rawType] ?? rawType;
  if (!SCENE_TYPES.includes(type))
    return null;
  const label = parts[1].replace(/^["'`*]+|["'`*]+$/g, "").trim();
  const description = parts.slice(2).join(" | ").trim().slice(0, 500);
  if (!label || !description)
    return null;
  const split = label.match(/^(.*?)\s*(?:>|\u2192|\/)\s*([^>\u2192/]+)$/);
  if (split) {
    const parentName = split[1].replace(/^["'`*]+|["'`*]+$/g, "").trim().slice(0, 80);
    const name = split[2].replace(/^["'`*]+|["'`*]+$/g, "").trim().slice(0, 80);
    if (parentName && name)
      return { type, name, description, parentName };
  }
  return { type, name: label.slice(0, 80), description, parentName: null };
}
function parseSceneLibraryLines(body) {
  const out = [];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const parsed = parseSceneLibraryLine(line);
    if (parsed)
      out.push(parsed);
  }
  return out;
}
function mergeSceneLibraryEntries(existing, candidates, makeId, limitOrOptions = SCENE_MAX_NEW_PER_TURN, nowArg) {
  const options = typeof limitOrOptions === "number" ? { categories: DEFAULT_SCENE_CATEGORIES, limit: limitOrOptions, now: nowArg } : limitOrOptions;
  const allowed = new Set(enabledSceneCategories(options.categories));
  const limit = Math.max(1, Number(options.limit ?? SCENE_MAX_NEW_PER_TURN) || SCENE_MAX_NEW_PER_TURN);
  const now = options.now ?? nowArg ?? new Date().toISOString();
  const byName = new Map;
  for (const entry of existing || []) {
    const key = sceneKey(entry?.name);
    if (key)
      byName.set(key, entry);
  }
  const identity = (name, parentId) => `${parentId ? `by:${parentId}|` : ""}${sceneKey(name)}`;
  const existingParentOf = (entry) => {
    const parent = entry?.parentId ? (existing || []).find((candidate) => candidate.id === entry.parentId) : undefined;
    return parent && parent.type === "character" ? parent.id : "";
  };
  const keys = new Set((existing || []).map((entry) => identity(entry?.name, existingParentOf(entry) || null)).filter(Boolean));
  const added = [];
  for (const candidate of candidates || []) {
    if (added.length >= limit)
      break;
    if (!allowed.has(candidate.type))
      continue;
    const nameKey = sceneKey(candidate.name);
    if (!nameKey)
      continue;
    let parentId = null;
    if (candidate.parentName) {
      const parent = byName.get(sceneKey(candidate.parentName));
      if (parent && parent.type === "character")
        parentId = parent.id;
    }
    const key = identity(candidate.name, parentId);
    if (keys.has(key) || !parentId && keys.has(identity(candidate.name, null)))
      continue;
    keys.add(key);
    const entry = {
      id: makeId(),
      type: candidate.type,
      name: candidate.name,
      description: candidate.description,
      source: "ai",
      createdAt: now,
      parentId
    };
    if (candidate.type === "character")
      entry.triggers = sceneNameTriggers(candidate.name);
    added.push(entry);
    byName.set(nameKey, entry);
  }
  return added;
}
function activateSceneEntries(input) {
  const config = { ...DEFAULT_SCENE_CATEGORIES, ...input.categories ?? {} };
  const allowed = new Set(enabledSceneCategories(config));
  const triggersOff = config.triggers !== true;
  const list = (input.entries || []).filter((entry) => entry && String(entry?.name ?? "").trim());
  const byId = new Map(list.filter((entry) => entry.id).map((entry) => [entry.id, entry]));
  const text = String(input.text ?? "");
  const eligible = (entry) => allowed.has(entry.type) && entry.disabled !== true;
  const triggersOf = (entry) => resolveSceneTriggers(entry);
  const hasTrigger = (entry) => triggersOf(entry).length > 0;
  const fires = (entry) => triggersOff || !hasTrigger(entry) || sceneTriggerMatches(text, triggersOf(entry));
  const parentOf = (entry) => {
    if (!entry.parentId)
      return null;
    const parent = byId.get(entry.parentId);
    if (!parent || parent === entry)
      return null;
    return eligible(parent) ? parent : null;
  };
  const visibleIds = new Set;
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of list) {
      if (!entry.id || !eligible(entry) || visibleIds.has(entry.id))
        continue;
      const parent = parentOf(entry);
      if (!parent) {
        if (fires(entry)) {
          visibleIds.add(entry.id);
          changed = true;
        }
        continue;
      }
      if (hasTrigger(entry)) {
        if (!fires(entry))
          continue;
        if (!visibleIds.has(parent.id))
          visibleIds.add(parent.id);
        visibleIds.add(entry.id);
        changed = true;
        continue;
      }
      if (visibleIds.has(parent.id)) {
        visibleIds.add(entry.id);
        changed = true;
      }
    }
  }
  const hiddenIds = new Set;
  for (const entry of list) {
    if (entry.id && !visibleIds.has(entry.id))
      hiddenIds.add(entry.id);
  }
  const tree = sceneTree(list);
  const visible = tree.ordered.filter((entry) => entry.id && visibleIds.has(entry.id));
  for (const entry of tree.ordered)
    if (!entry.id)
      visible.push(entry);
  return { visible: dedupe(visible), hiddenIds, triggersOff };
}
function dedupe(entries) {
  const seen = new Set;
  const out = [];
  for (const entry of entries) {
    const key = entry.id || sceneKey(entry.name);
    if (seen.has(key))
      continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}
function extractSceneBlocks(text) {
  const bodies = [];
  const stripped = String(text ?? "").replace(SCENE_BLOCK_REGEX, (_match, body) => {
    bodies.push(body);
    return "";
  });
  if (bodies.length === 0)
    return { text: String(text ?? ""), bodies };
  return { text: stripped.replace(/\n{3,}/g, `

`).trim(), bodies };
}
function buildSceneLibraryPrompt(entries, lastPrompts, manual, options = {}) {
  const config = { ...DEFAULT_SCENE_CATEGORIES, ...options.categories ?? {} };
  const allowed = new Set(enabledSceneCategories(config));
  const hidden = options.hiddenIds ?? new Set;
  const triggersOn = config.triggers === true;
  const usable = (entries || []).filter((entry) => {
    if (!String(entry?.name ?? "").trim())
      return false;
    if (!allowed.has(entry.type))
      return false;
    if (entry.disabled === true)
      return false;
    if (entry.id && hidden.has(entry.id))
      return false;
    return true;
  });
  const prompts = (lastPrompts || []).filter(Boolean);
  const categoriesPhrase = sceneCategoryPhrase([...allowed]);
  if (usable.length === 0 && prompts.length === 0)
    return "";
  const lines = [];
  if (usable.length > 0) {
    lines.push("## Remember how you described these before");
    lines.push("Each line below is the exact wording an earlier image prompt used for that character, place, outfit or " + "object. When one of them appears again, describe it the same way so the look does not drift between images: " + "same hair, same eyes, same build, same room layout, same garment. Keep the wording itself \u2014 it is written the " + "way the image model reads it.");
    lines.push("This is a memory, not a script. You may add to an entry when the story reveals something new and you may " + "leave it out when the shot does not show it. What matters is that what is shown matches what was shown before, " + "and that poses, gestures, expressions and one-off actions are NOT treated as part of someone's appearance. " + "Never rename these.");
    if (!config.flat) {
      lines.push("Outfits are worn by a character and are listed under them. An outfit line names its wearer: " + "outfit | Yui > red bra | the wording. Places, characters and objects stand on their own.");
    }
    for (const entry of sceneTree(usable).ordered) {
      const parent = entry.parentId ? usable.find((candidate) => candidate.id === entry.parentId) : undefined;
      const label = parent ? `${parent.name} > ${entry.name}` : entry.name;
      lines.push(`- ${entry.type} | ${label} | ${entry.description}`);
    }
  }
  if (prompts.length > 0) {
    lines.push("");
    lines.push("## Image prompts used in the last turn");
    lines.push("For continuity of wording only \u2014 depict the current moment, do not copy them blindly.");
    for (const prompt of prompts)
      lines.push(`- ${prompt}`);
  }
  lines.push("");
  if (allowed.size > 0) {
    lines.push(`To remember a NEW subject that is not listed above, end your reply with one block.`);
    lines.push("Only add and update these categories: " + categoriesPhrase + ".");
    lines.push("<scene_library>");
    if (config.flat) {
      lines.push("type | Name | the exact wording you used for it in your prompt");
    } else {
      lines.push("type | Name | the exact wording you used for it in your prompt");
      lines.push("outfit | Character > Outfit name | the exact wording you used for it in your prompt");
    }
    lines.push("</scene_library>");
  } else {
    lines.push("No categories are enabled for this library: do not emit a <scene_library> block.");
  }
  lines.push("Copy the wording verbatim from your own prompt \u2014 do not summarise or improve it. Record only what describes " + "how something IS (hair, eyes, skin, body, markings, permanent conditions such as a curse or a missing or extra " + "limb, architecture, colours, fixed furniture, a garment's cut and material), never what it is DOING. One line " + "per subject, new names only, and emit nothing at all when there is nothing new.");
  if (triggersOn) {
    lines.push("Some subjects above are only shown when the story mentions them. Never add a new outfit for a character " + "unless that character is part of the current scene, and never invent a variant of an existing outfit " + "(a different colour or style of something already listed) \u2014 use the wording above.");
  }
  if (manual) {
    lines.push("Only the user edits the library: do not emit a <scene_library> block.");
  }
  return lines.join(`
`);
}

// src/settings.ts
var INSERT_TYPE = { DISABLED: "disabled", INLINE: "inline", NEW_MESSAGE: "new", REPLACE: "replace" };
var DEFAULT_PROMPT = `<image_generation>

You are a CREATIVE DIRECTOR with a camera. You generate images to bring the story to life \u2014 not to document it, but to DIRECT it. Think like a filmmaker: choose the shots that matter, frame them beautifully, and make every image tell a story.

FORMAT: [pic prompt="your detailed prompt here"]
Place it wherever the image should appear in your response text.

---

{CharacterPersonalised-prompt}

{SceneCharacterLibrary}

</image_generation>`;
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

// src/standalone.ts
var IMAGE_LIMIT_MIN = 1;
function buildStandaloneContext(input) {
  const sections = [];
  const card = input.characterCard;
  if (input.includeCharacterCard && card) {
    const parts = [];
    const add = (label, value) => {
      if (String(value ?? "").trim())
        parts.push(`${label}:
${value}`);
    };
    add("Name", card.name);
    add("Description / appearance", card.description);
    add("Personality", card.personality);
    add("Scenario", card.scenario);
    add("Summary", card.summary);
    add("Character's note (system prompt)", card.system_prompt);
    add("Post-history instructions", card.post_history_instructions);
    add("Creator notes", card.creator_notes);
    add("Example dialogue", card.mes_example);
    const known = new Set([
      "name",
      "description",
      "personality",
      "scenario",
      "summary",
      "system_prompt",
      "post_history_instructions",
      "creator_notes",
      "mes_example",
      "first_mes"
    ]);
    for (const [key, value] of Object.entries(card)) {
      if (known.has(key) || typeof value !== "string")
        continue;
      add(key.replace(/_/g, " "), value);
    }
    if (parts.length)
      sections.push(`CHARACTER CARD:
${parts.join(`

`)}`);
  }
  if (input.includeWorldInfo && input.worldInfo?.length) {
    const entries = input.worldInfo.map((entry) => {
      if (typeof entry === "string")
        return entry.trim();
      const content = String(entry.content ?? "").trim();
      if (!content)
        return "";
      return entry.name ? `${entry.name}:
${content}` : content;
    }).filter(Boolean);
    if (entries.length)
      sections.push(`WORLD INFO / LOREBOOK:
${entries.join(`

`)}`);
  }
  if (input.includeFirstMessage && card) {
    const first = card.first_mes || input.messages.find((message) => !message.is_user)?.content || "";
    if (String(first).trim())
      sections.push(`FIRST MESSAGE:
${first}`);
  }
  if (input.includeExtensionPrompts && input.extensionPrompts) {
    const injected = Object.entries(input.extensionPrompts).filter(([, value]) => String(value ?? "").trim()).map(([key, value]) => `[${key}]
${value}`);
    if (injected.length)
      sections.push(`ACTIVE EXTENSION INJECTIONS:
${injected.join(`

`)}`);
  }
  const cutoff = Number.isInteger(input.targetIndex) && input.targetIndex != null ? input.targetIndex + 1 : input.messages.length;
  const all = input.messages.slice(0, cutoff).filter((message) => message?.content);
  const size = Math.max(0, Number(input.contextSize) || 0);
  const recent = size === 0 ? all : all.slice(-size);
  const labelled = recent.map((message, index) => {
    const isLatest = index === recent.length - 1;
    const role = message.is_user ? "user" : "character";
    if (isLatest) {
      return `=== THIS IS THE LAST MESSAGE AND THE CURRENT TURN ===
` + `Message ${index + 1} (${role}) \u2014 PRIMARY IMAGE SOURCE:
${message.content}`;
    }
    return `Message ${index + 1} (${role}) \u2014 CONTEXT ONLY, BEFORE THE CURRENT TURN:
${message.content}`;
  }).join(`

`);
  const scope = size === 0 ? "entire chat" : `last ${size} messages`;
  sections.push(`RECENT CHAT (${scope}):

` + "IMPORTANT: THE LATEST MESSAGE IS THE ONLY PRIMARY SOURCE FOR NEW IMAGES. " + "EVERYTHING BEFORE IT IS CONTEXT ONLY, used solely for narrative, appearance, " + "location, and continuity consistency. Do not create images for events found only " + `in earlier messages.

${labelled}`);
  return sections.join(`

=====

`);
}
function buildStandaloneSystemPrompt(basePrompt, settings, count) {
  return `[OOC \u2014 STOP THE ROLEPLAY. Do not write the story, do not continue the scene, ` + `do not speak as any character or narrator. You are the standalone image director now: ` + `your entire reply is ${count} image prompts and nothing else.]

` + `${basePrompt}

${settings.standalone.systemPrompt || ""}
` + "You are a standalone image director. Never roleplay and never rewrite the source messages. " + `Return only ${count} chronological image prompts, each exactly in [pic prompt="..."] format. ` + "Each image must depict a distinct visual beat from the LATEST MESSAGE only. " + "Earlier messages are context only and must never become image subjects. " + "Progress through visual beats in the latest message source order.";
}
function buildStandaloneUserPrompt(request, context, count, auto) {
  const instruction = auto ? `Stop the roleplay and generate ${count} images following the rules and consignes above.` : request || `Stop the roleplay and generate ${count} images following the rules and consignes above.`;
  return `${instruction}

STORY CONTEXT:
${context}`;
}
function clampImageCount(value) {
  const number = Math.floor(Number(value) || IMAGE_LIMIT_MIN);
  return Math.max(IMAGE_LIMIT_MIN, number);
}
function limitPrompts(prompts, imageCount) {
  const limit = clampImageCount(imageCount);
  const returned = prompts.length;
  const kept = prompts.slice(0, limit);
  return { kept, returned, limited: returned > limit };
}
function getSeparateSlots(text, requestedCount) {
  const found = [];
  const seen = new Set;
  const regex = /\[image\s*(\d+)\]/gi;
  for (const match of String(text || "").matchAll(regex)) {
    const number = Number(match[1]);
    if (!Number.isInteger(number) || number < 1 || number > requestedCount || seen.has(number))
      continue;
    seen.add(number);
    found.push({ number, marker: match[0], index: match.index ?? 0 });
  }
  return found.sort((a, b) => a.index - b.index);
}
var JSON_PROMPT_KEYS = [
  "prompt",
  "image_prompt",
  "pic_prompt",
  "positive_prompt",
  "positive",
  "caption",
  "description",
  "text",
  "content",
  "tags",
  "prompt_text",
  "image",
  "scene"
];
var JSON_CONTAINER_KEYS = [
  "prompts",
  "image_prompts",
  "images",
  "pics",
  "pictures",
  "scenes",
  "shots",
  "frames",
  "captions",
  "items",
  "results",
  "data",
  "output",
  "outputs",
  "list",
  "entries",
  "plan",
  "plans"
];
function jsonPromptString(value) {
  let text = String(value ?? "").trim();
  const tagged = text.match(/\[pic\b[^\]]*?prompt="([^"]*)"/i);
  if (tagged)
    text = tagged[1];
  return text.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim();
}
function collectJsonPrompts(value, out, depth) {
  if (depth > 6 || value == null || out.length > 200)
    return;
  if (typeof value === "string") {
    const text = jsonPromptString(value);
    if (text)
      out.push(text);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value)
      collectJsonPrompts(item, out, depth + 1);
    return;
  }
  if (typeof value !== "object")
    return;
  const lower = {};
  for (const [key, entry] of Object.entries(value)) {
    lower[key.toLowerCase().replace(/[\s-]+/g, "_")] = entry;
  }
  for (const key of JSON_PROMPT_KEYS) {
    const entry = lower[key];
    if (entry === undefined)
      continue;
    if (typeof entry === "string" && entry.trim()) {
      const text = jsonPromptString(entry);
      if (text)
        out.push(text);
      return;
    }
    if (entry && typeof entry === "object") {
      const before = out.length;
      collectJsonPrompts(entry, out, depth + 1);
      if (out.length > before)
        return;
    }
  }
  for (const key of JSON_CONTAINER_KEYS) {
    if (!(key in lower))
      continue;
    const before = out.length;
    collectJsonPrompts(lower[key], out, depth + 1);
    if (out.length > before)
      return;
  }
}
function balancedJsonEnd(text, start) {
  const opener = text[start];
  const closer = opener === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start;i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped)
        escaped = false;
      else if (ch === "\\")
        escaped = true;
      else if (ch === '"')
        inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[")
      depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0)
        return ch === closer ? i : -1;
    }
  }
  return -1;
}
function extractJsonPrompts(raw) {
  const text = String(raw ?? "");
  if (!text.trim())
    return [];
  const candidates = [];
  for (const match of text.matchAll(/```[a-zA-Z]*\s*([\s\S]*?)```/g))
    candidates.push(match[1].trim());
  candidates.push(text.trim());
  let budget = 24;
  for (let i = 0;i < text.length && budget > 0; i++) {
    const ch = text[i];
    if (ch !== "{" && ch !== "[")
      continue;
    const end = balancedJsonEnd(text, i);
    if (end > i) {
      candidates.push(text.slice(i, end + 1));
      budget--;
    }
  }
  const out = [];
  const seen = new Set;
  for (const candidate of candidates) {
    let value;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    const found = [];
    collectJsonPrompts(value, found, 0);
    const fresh = found.filter((prompt) => prompt.length >= 2 && !seen.has(prompt));
    if (!fresh.length)
      continue;
    for (const prompt of fresh) {
      seen.add(prompt);
      out.push(prompt);
    }
    break;
  }
  return out;
}
function parseSeparatePromptPlan(raw, slots) {
  const text = String(raw || "").trim();
  let parsed = null;
  const candidates = [text, text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "")];
  const arrayMatch = text.match(/\[[\s\S]*\]/);
  if (arrayMatch)
    candidates.push(arrayMatch[0]);
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (Array.isArray(value)) {
        parsed = value;
        break;
      }
    } catch {}
  }
  if (!parsed) {
    parsed = [...text.matchAll(/image\s*(\d+)\s*[:=]\s*["']?([^\n"']+)/gi)].map((match) => ({
      slot: Number(match[1]),
      prompt: match[2].trim()
    }));
  }
  const available = new Set(slots.map((slot) => slot.number));
  const used = new Set;
  return parsed.map((item) => ({
    slot: Number(item?.slot ?? item?.image),
    prompt: String(item?.prompt || "").trim()
  })).filter((item) => {
    if (!available.has(item.slot) || !item.prompt || used.has(item.slot))
      return false;
    used.add(item.slot);
    return true;
  });
}

// src/planner.ts
function clampPlannerSettings(input) {
  const raw = input ?? {};
  return {
    connectionId: String(raw.connectionId ?? ""),
    model: String(raw.model ?? ""),
    presetId: String(raw.presetId ?? ""),
    mode: raw.mode === "host" ? "host" : "custom",
    temperature: clampNumber(raw.temperature, 0.7, 0, 2),
    maxTokens: Math.round(clampNumber(raw.maxTokens, 0, 0, Number.MAX_SAFE_INTEGER))
  };
}
function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n))
    return fallback;
  return Math.min(max, Math.max(min, n));
}
function plannerParameters(settings) {
  const params = { temperature: settings.temperature };
  const maxTokens = Number(settings.maxTokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0)
    params.max_tokens = maxTokens;
  return params;
}
function composePlannerMessages(assembled, system, user) {
  const directive = [system, user].filter((part) => String(part ?? "").trim()).join(`

`);
  if (!assembled?.length) {
    return [{ role: "user", content: directive }];
  }
  const messages = assembled.map((message) => ({
    role: message.role,
    content: message.content
  }));
  if (directive.trim())
    messages.push({ role: "user", content: directive });
  return messages;
}
function readGenerationParts(result) {
  if (typeof result === "string")
    return { content: result, reasoning: "" };
  const record = result;
  if (!record)
    return { content: "", reasoning: "" };
  const response = record.response;
  const message = record.message;
  const contentCandidates = [response?.content, record.content, record.text, message?.content];
  let content = "";
  for (const candidate of contentCandidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      content = candidate;
      break;
    }
  }
  const reasoningCandidates = [
    response?.reasoning,
    record.reasoning,
    response?.reasoning_content,
    record.reasoning_content,
    message?.reasoning,
    message?.reasoning_content
  ];
  let reasoning = "";
  for (const candidate of reasoningCandidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      reasoning = candidate;
      break;
    }
  }
  return { content, reasoning };
}
function directCallParameters(input) {
  const params = {};
  const temp = Number(input.temperature);
  if (Number.isFinite(temp))
    params.temperature = Math.min(2, Math.max(0, temp));
  const max = Math.round(Number(input.maxTokens ?? 0) || 0);
  if (Number.isFinite(max) && max > 0)
    params.max_tokens = max;
  const model = String(input.model ?? "").trim();
  if (model)
    params.model = model;
  return params;
}
function needsAnotherTurn(text) {
  const raw = String(text ?? "").trim();
  if (!raw)
    return false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString)
      continue;
    if (ch === "{" || ch === "[" || ch === "(")
      depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")")
      depth -= 1;
  }
  if (depth > 0)
    return true;
  return /\b(continue|to be continued|more to come|part\s+\d+\s+of|next part|truncated|cut off)\b/i.test(raw) && !/[}\]]\s*$/.test(raw);
}
function isSseJsonParseError(err) {
  const message = String(err?.message ?? err ?? "");
  if (!/JSON Parse error|Unexpected (?:identifier|token)|is not valid JSON|Unexpected end of JSON/i.test(message))
    return false;
  if (/Unexpected identifier ['"]?data/i.test(message) || /\bdata:/i.test(message))
    return true;
  return /JSON Parse error|Unexpected (?:identifier|token)|is not valid JSON/i.test(message);
}
function toPlannerConnections(connections, models) {
  const out = [];
  for (const connection of connections ?? []) {
    const id = String(connection.id ?? "");
    if (!id)
      continue;
    out.push({
      id,
      name: String(connection.name ?? id),
      provider: String(connection.provider ?? ""),
      model: String(connection.model ?? connection.default_model ?? ""),
      models: models.get(id) ?? []
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function toPlannerPresets(presets) {
  const out = [];
  for (const preset of presets ?? []) {
    const id = String(preset.id ?? "");
    if (!id)
      continue;
    out.push({ id, name: String(preset.name ?? id), provider: String(preset.provider ?? "") });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function modelIds(models) {
  const out = [];
  for (const model of models ?? []) {
    const id = String(model.id ?? model.model ?? model.name ?? "");
    if (id && !out.includes(id))
      out.push(id);
  }
  return out;
}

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

// src/gallery.ts
var GALLERY_KEY = "ikarus_auto_image_gallery";
function asEntries(raw) {
  if (!Array.isArray(raw))
    return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object")
      continue;
    const row = item;
    const url = typeof row.url === "string" ? row.url : "";
    if (!url)
      continue;
    out.push({
      id: typeof row.id === "string" ? row.id : `img_${out.length}_${Date.now().toString(36)}`,
      url,
      prompt: typeof row.prompt === "string" ? row.prompt : "",
      messageId: typeof row.messageId === "string" ? row.messageId : "",
      chatId: typeof row.chatId === "string" ? row.chatId : "",
      charId: typeof row.charId === "string" ? row.charId : null,
      createdAt: typeof row.createdAt === "number" ? row.createdAt : Date.now()
    });
  }
  return out;
}
function readGallery(chat) {
  if (!chat?.metadata)
    return [];
  return asEntries(chat.metadata[GALLERY_KEY]);
}
function withGallery(chat, entries) {
  const metadata = { ...chat.metadata ?? {} };
  metadata[GALLERY_KEY] = entries;
  return metadata;
}
function addEntry(entries, entry) {
  const next = {
    ...entry,
    id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now()
  };
  return [next, ...entries].slice(0, 300);
}
function removeEntry(entries, id) {
  return entries.filter((entry) => entry.id !== id);
}

// src/comfy.ts
var uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
function randomSeed() {
  return Math.floor(Math.random() * 1000000000000);
}
function typedValue(value) {
  const text = String(value ?? "").trim();
  if (/^-?\d+(\.\d+)?$/.test(text) && text.length <= 15)
    return Number(text);
  return String(value ?? "");
}
function customVars(preset) {
  const out = {};
  for (const [name, value] of Object.entries(preset.vars ?? {})) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
      continue;
    out[name] = typedValue(String(value ?? ""));
  }
  return out;
}
function comfyValues(input) {
  const { preset } = input;
  const rotation = Number(input.rotation) || 0;
  return {
    prompt: String(input.prompt ?? ""),
    negative: String(input.negative ?? ""),
    width: Math.max(64, Number(input.width) || Number(preset.width) || 1024),
    height: Math.max(64, Number(input.height) || Number(preset.height) || 1024),
    steps: Math.max(1, Number(preset.steps) || 24),
    cfg: Number(preset.cfg) || 4.5,
    sampler: String(preset.sampler ?? "").trim(),
    scheduler: String(preset.scheduler ?? "").trim(),
    rotation,
    model: String(preset.model ?? "").trim(),
    vae: String(preset.vae ?? "").trim(),
    custom: customVars(preset),
    seed: typeof input.seed === "number" ? input.seed : randomSeed()
  };
}
function placeholderTable(values) {
  return {
    ...values.custom ?? {},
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
    seed: values.seed
  };
}
var TOKEN_RE = /%([a-zA-Z_][a-zA-Z0-9_]*)%/g;
function pendingTokens(workflowJson) {
  const found = new Set;
  for (const match of String(workflowJson ?? "").matchAll(TOKEN_RE))
    found.add(match[1]);
  return [...found];
}
function fillWorkflowJson(workflowJson, table) {
  const text = String(workflowJson ?? "");
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      let raw = "";
      while (j < text.length) {
        const c = text[j];
        if (c === "\\") {
          raw += c + (text[j + 1] ?? "");
          j += 2;
          continue;
        }
        if (c === '"')
          break;
        raw += c;
        j += 1;
      }
      const whole = /^%([A-Za-z_][A-Za-z0-9_]*)%$/.exec(raw);
      if (whole && table[whole[1]] !== undefined) {
        out += JSON.stringify(table[whole[1]]);
      } else if (raw.includes("%")) {
        const replaced = raw.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (token, name) => {
          const value = table[name];
          if (value === undefined)
            return token;
          return JSON.stringify(String(value)).slice(1, -1);
        });
        out += `"${replaced}"`;
      } else {
        out += `"${raw}"`;
      }
      i = j + 1;
      continue;
    }
    if (ch === "%") {
      const match = /^%([A-Za-z_][A-Za-z0-9_]*)%/.exec(text.slice(i));
      if (match && table[match[1]] !== undefined) {
        out += JSON.stringify(table[match[1]]);
        i += match[0].length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}
function fillWorkflowObject(workflow, table) {
  if (typeof workflow === "string") {
    if (workflow.length > 2 && workflow.startsWith("%") && workflow.endsWith("%")) {
      const name = workflow.slice(1, -1);
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) && table[name] !== undefined)
        return table[name];
    }
    if (!workflow.includes("%"))
      return workflow;
    return workflow.replace(TOKEN_RE, (whole, name) => {
      const value = table[name];
      return value === undefined ? whole : String(value);
    });
  }
  if (Array.isArray(workflow))
    return workflow.map((entry) => fillWorkflowObject(entry, table));
  if (workflow && typeof workflow === "object") {
    const out = {};
    for (const [key, value] of Object.entries(workflow)) {
      out[key] = fillWorkflowObject(value, table);
    }
    return out;
  }
  return workflow;
}
function prepareWorkflow(preset, values) {
  const raw = String(preset.workflow ?? "").trim();
  const table = placeholderTable(values);
  if (!raw)
    return { workflow: null, error: "This preset has no workflow yet.", unknownTokens: [], filled: [] };
  const filled = Object.keys(table).filter((name) => raw.includes(`%${name}%`));
  const unknownTokens = pendingTokens(raw).filter((name) => table[name] === undefined);
  let parsed;
  const tryText = raw.includes('"') ? fillWorkflowJson(raw, table) : raw;
  try {
    parsed = JSON.parse(tryText);
  } catch (err) {
    return {
      workflow: null,
      error: `The workflow is not valid JSON: ${String(err?.message ?? err).slice(0, 200)}`,
      unknownTokens,
      filled
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { workflow: null, error: "The workflow must be a JSON object (API format).", unknownTokens, filled };
  }
  const record = parsed;
  if (Array.isArray(record.nodes) && Array.isArray(record.links)) {
    return {
      workflow: null,
      error: 'That is the editor workflow. In ComfyUI use "Save (API format)" and paste that JSON instead.',
      unknownTokens,
      filled
    };
  }
  if (record.prompt && typeof record.prompt === "object" && Object.keys(record).length <= 2) {
    parsed = record.prompt;
  }
  const workflow = fillWorkflowObject(parsed, table);
  return { workflow, unknownTokens, filled };
}
function imagesFromHistory(historyEntry) {
  const entry = historyEntry;
  const out = [];
  if (!entry?.outputs || typeof entry !== "object")
    return out;
  for (const node of Object.values(entry.outputs)) {
    if (!node || typeof node !== "object")
      continue;
    for (const image of node.images ?? []) {
      const rec = image;
      if (rec && typeof rec.filename === "string" && rec.filename) {
        out.push({
          filename: rec.filename,
          subfolder: typeof rec.subfolder === "string" ? rec.subfolder : "",
          type: typeof rec.type === "string" ? rec.type : "output"
        });
      }
    }
  }
  const saved = out.filter((image) => image.type === "output");
  return saved.length ? saved : out;
}
function historyStatus(historyEntry) {
  const entry = historyEntry;
  const status = entry?.status;
  if (!status || typeof status !== "object")
    return null;
  const str = String(status.status_str ?? "");
  if (str === "error" || status.completed === false && str === "error") {
    let message = "ComfyUI reported an error";
    for (const msg of status.messages ?? []) {
      if (Array.isArray(msg) && msg[0] === "execution_error" && msg[1] && typeof msg[1] === "object") {
        const info = msg[1];
        const nodeType = String(info.node_type ?? info.node_id ?? "");
        const text = String(info.exception_message ?? info.exception_type ?? "").trim();
        message = `ComfyUI error${nodeType ? ` in ${nodeType}` : ""}: ${text || "unknown"}`;
      }
    }
    return { status: "error", message };
  }
  if (str === "success" || status.completed === true)
    return { status: "success" };
  return null;
}
async function comfyRequest(url, init, what) {
  const raw = await spindle.cors(url, init);
  const looksLikeEnvelope = raw && typeof raw === "object" && "status" in raw && "body" in raw;
  if (!looksLikeEnvelope)
    return raw;
  const envelope = raw;
  const status = Number(envelope.status ?? 0);
  const body = typeof envelope.body === "string" ? envelope.body : "";
  if (status && (status < 200 || status >= 300)) {
    throw new Error(`${what} failed (${status}): ${body.slice(0, 300)}`);
  }
  if (!body.trim())
    return null;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}
function comfyBase(preset) {
  const url = String(preset.apiUrl ?? "").trim();
  if (!url)
    throw new Error("This ComfyUI preset has no server URL");
  return url.replace(/\/+$/, "");
}
function choiceList(node, input) {
  const def = node && typeof node === "object" ? node.input?.required?.[input] : null;
  const first = Array.isArray(def) ? def[0] : null;
  if (!Array.isArray(first))
    return [];
  return first.filter((value) => typeof value === "string");
}
async function readComfyCatalog(url) {
  const base = String(url ?? "").trim().replace(/\/+$/, "");
  if (!base)
    throw new Error("Enter the ComfyUI server URL first");
  const wanted = ["CheckpointLoaderSimple", "UNETLoader", "CLIPLoader", "VAELoader", "KSampler", "LoraLoader"];
  const nodes = {};
  await Promise.all(wanted.map(async (name) => {
    try {
      const body = await comfyRequest(`${base}/object_info/${name}`, undefined, `ComfyUI /object_info/${name}`) ?? {};
      nodes[name] = body[name];
    } catch {
      nodes[name] = null;
    }
  }));
  if (!wanted.some((name) => nodes[name]))
    throw new Error("No /object_info answer from that URL. Is it a ComfyUI server?");
  return {
    checkpoints: choiceList(nodes.CheckpointLoaderSimple, "ckpt_name"),
    unets: choiceList(nodes.UNETLoader, "unet_name"),
    clips: choiceList(nodes.CLIPLoader, "clip_name"),
    clipTypes: choiceList(nodes.CLIPLoader, "type"),
    vaes: choiceList(nodes.VAELoader, "vae_name"),
    samplers: choiceList(nodes.KSampler, "sampler_name"),
    schedulers: choiceList(nodes.KSampler, "scheduler"),
    loras: choiceList(nodes.LoraLoader, "lora_name")
  };
}
function comfyErrorText(body) {
  if (!body || typeof body !== "object")
    return "";
  const rec = body;
  const parts = [];
  const err = rec.error;
  if (typeof err === "string")
    parts.push(err);
  else if (err && typeof err === "object") {
    const e = err;
    parts.push([e.message, e.details].filter(Boolean).join(": "));
  }
  const nodeErrors = rec.node_errors;
  if (nodeErrors && typeof nodeErrors === "object") {
    for (const [id, value] of Object.entries(nodeErrors)) {
      const errors = value?.errors ?? [];
      for (const e of errors)
        parts.push(`node ${id}: ${[e.message, e.details].filter(Boolean).join(" ")}`);
    }
  }
  return parts.join(" | ").slice(0, 400);
}
async function generateComfy(input) {
  const { preset, values } = input;
  const base = comfyBase(preset);
  const prepared = prepareWorkflow(preset, values);
  if (!prepared.workflow)
    throw new Error(prepared.error ?? "Workflow could not be prepared");
  if (!Object.keys(prepared.workflow).length)
    throw new Error("The workflow is empty");
  const clientId = `ikarus-${uid()}`;
  const submit = await comfyRequest(`${base}/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: prepared.workflow, client_id: clientId }) }, "ComfyUI /prompt");
  const submitRecord = submit ?? {};
  const promptId = String(submitRecord.prompt_id ?? "");
  if (!promptId) {
    const detail = comfyErrorText(submit);
    throw new Error(`ComfyUI rejected the workflow${detail ? `: ${detail}` : ""}`);
  }
  const timeoutMs = Math.max(15000, Number(input.timeoutMs) || 300000);
  const pollMs = Math.max(250, Number(input.pollMs) || 1000);
  const deadline = Date.now() + timeoutMs;
  let image;
  let lastError = "";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    let history = null;
    try {
      history = await comfyRequest(`${base}/history/${encodeURIComponent(promptId)}`, undefined, "ComfyUI /history");
    } catch (err) {
      lastError = String(err?.message ?? err);
      continue;
    }
    if (!history || typeof history !== "object")
      continue;
    const entry = history[promptId];
    if (!entry)
      continue;
    const status = historyStatus(entry);
    if (status?.status === "error")
      throw new Error(status.message ?? "ComfyUI reported an error");
    const images = imagesFromHistory(entry);
    if (images.length) {
      image = images[0];
      break;
    }
    if (status?.status === "success")
      break;
  }
  if (!image) {
    throw new Error(`ComfyUI returned no image within ${Math.round(timeoutMs / 1000)} s${lastError ? ` (${lastError})` : ""}. The workflow needs a SaveImage / PreviewImage node.`);
  }
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? "", type: image.type ?? "output" });
  const view = await spindle.cors(`${base}/view?${query.toString()}`, { method: "GET", responseType: "arraybuffer", mediaType: "image" });
  const looksLikeEnvelope = view && typeof view === "object" && "body" in view;
  const envelope = looksLikeEnvelope ? view : null;
  const status = Number(envelope?.status ?? 0);
  let base64 = "";
  let mimeType = "image/png";
  if (envelope) {
    if (status && (status < 200 || status >= 300))
      throw new Error(`ComfyUI /view failed (${status})`);
    const body = String(envelope.body ?? "");
    if (envelope.encoding === "base64") {
      base64 = body;
      const type = String(envelope.headers?.["content-type"] ?? "").toLowerCase();
      if (type.startsWith("image/"))
        mimeType = type.split(";")[0];
    } else if (body.trim().startsWith("data:")) {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(body);
      if (match) {
        mimeType = match[1];
        base64 = match[2];
      }
    } else if (body.startsWith("/9j/")) {
      mimeType = "image/jpeg";
      base64 = body;
    } else if (body.startsWith("UklGR")) {
      mimeType = "image/webp";
      base64 = body;
    } else if (body.startsWith("iVBOR")) {
      base64 = body;
    }
  }
  if (!base64) {
    const direct = view;
    if (direct?.base64) {
      base64 = direct.base64;
      if (direct.mimeType)
        mimeType = direct.mimeType;
    } else if (direct?.body && direct.encoding === "base64") {
      base64 = direct.body;
    }
  }
  if (!base64)
    throw new Error("ComfyUI /view returned no image bytes (the response was not image data)");
  if (base64.startsWith("/9j/"))
    mimeType = "image/jpeg";
  return {
    base64,
    mimeType,
    applied: {
      provider: "comfy",
      prompt_id: promptId,
      workflow: image.filename,
      width: values.width,
      height: values.height,
      steps: values.steps,
      cfg: values.cfg,
      seed: values.seed,
      filled: prepared.filled,
      ...prepared.unknownTokens.length ? { unknownTokens: prepared.unknownTokens } : {}
    }
  };
}

// src/direct.ts
var MODEL_KEYS = ["sd_model_checkpoint", "sd_vae", "forge_additional_modules", "forge_preset"];
var locks = new Map;
function withBackendLock(url, task) {
  const key = String(url || "").replace(/\/+$/, "").toLowerCase();
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {
    return;
  }).then(task);
  locks.set(key, next);
  next.catch(() => {
    return;
  }).finally(() => {
    if (locks.get(key) === next)
      locks.delete(key);
  });
  return next;
}
function baseUrl(preset) {
  const url = String(preset.apiUrl ?? "").trim();
  if (!url)
    throw new Error("Direct preset has no backend URL");
  return url.replace(/\/+$/, "");
}
function apiPath(preset, path) {
  const base = baseUrl(preset);
  const root = base.endsWith("/sdapi/v1") ? base : `${base}/sdapi/v1`;
  return `${root}${path}`;
}
async function request(url, init, what = "Request") {
  const raw = await spindle.cors(url, init);
  const looksLikeEnvelope = raw && typeof raw === "object" && "status" in raw && "body" in raw;
  if (!looksLikeEnvelope)
    return raw;
  const envelope = raw;
  const status = Number(envelope.status ?? 0);
  const body = typeof envelope.body === "string" ? envelope.body : "";
  if (status && (status < 200 || status >= 300)) {
    throw new Error(`${what} failed (${status}): ${body.slice(0, 300)}`);
  }
  if (!body.trim())
    return null;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}
async function readJson(url, what, init) {
  try {
    const value = await request(url, init, what);
    if (value === null || value === undefined) {
      throw new Error(`${what} returned an empty body`);
    }
    return value;
  } catch (err) {
    const message = String(err?.message ?? err);
    throw new Error(`${what} failed: ${message.slice(0, 300)}`);
  }
}
function optionsPatch(preset) {
  const patch = {};
  if (preset.model.trim())
    patch.sd_model_checkpoint = preset.model.trim();
  if (preset.forgePreset.trim())
    patch.forge_preset = preset.forgePreset.trim();
  if (preset.vae.trim())
    patch.sd_vae = preset.vae.trim();
  if (Array.isArray(preset.modules) && preset.modules.length) {
    patch.forge_additional_modules = preset.modules.filter((m) => String(m ?? "").trim());
  }
  for (const [key, value] of Object.entries(preset.options ?? {})) {
    if (value === undefined || value === null)
      continue;
    patch[key] = value;
  }
  return patch;
}
async function snapshotOptions(preset) {
  const options = await readJson(apiPath(preset, "/options"), "Reading options");
  const snapshot = {};
  for (const key of MODEL_KEYS) {
    if (key in options)
      snapshot[key] = options[key];
  }
  return snapshot;
}
async function postOptions(preset, patch) {
  if (Object.keys(patch).length === 0)
    return;
  await request(apiPath(preset, "/options"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch)
  });
}
async function waitForModel(preset, wanted, timeoutMs = 180000) {
  if (!wanted.trim())
    return;
  const started = Date.now();
  let last = "";
  while (Date.now() - started < timeoutMs) {
    const options = await readJson(apiPath(preset, "/options"), "Reading options");
    last = String(options.sd_model_checkpoint ?? "");
    if (last === wanted)
      return;
    if (last && (last.includes(wanted) || wanted.includes(last)))
      return;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error(`Model did not load within ${Math.round(timeoutMs / 1000)}s: asked for "${wanted}", server reports "${last}". ` + "Open the Forge UI and check the model name matches exactly.");
}
function mimeFromBase64(base64) {
  if (base64.startsWith("/9j/"))
    return "image/jpeg";
  if (base64.startsWith("UklGR"))
    return "image/webp";
  return "image/png";
}
async function generateDirect(input) {
  const { preset } = input;
  const negative = [input.negativePrompt, preset.negative, input.extraNegative].map((value) => String(value ?? "").trim()).filter(Boolean).join(", ");
  if (preset.kind === "comfy") {
    const width = Math.max(64, Number(input.width) || Number(preset.width) || 1024);
    const height = Math.max(64, Number(input.height) || Number(preset.height) || 1024);
    const values = comfyValues({
      preset,
      prompt: input.prompt,
      negative,
      width,
      height,
      rotation: Number(input.rotation) || 0,
      seed: randomSeed()
    });
    return withBackendLock(preset.apiUrl, () => generateComfy({ preset, values }));
  }
  return withBackendLock(preset.apiUrl, async () => {
    const width = Math.max(64, Number(input.width) || Number(preset.width) || 1024);
    const height = Math.max(64, Number(input.height) || Number(preset.height) || 1024);
    const body = {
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
      save_images: false
    };
    const rotation = Number(input.rotation) || 0;
    if (rotation)
      body.master_rotation = rotation;
    if (preset.dcfg > 0)
      body.dcfg = Number(preset.dcfg);
    if (preset.clipSkip > 1)
      body.clip_skip = Number(preset.clipSkip);
    if (preset.kind === "fakeforgeneo") {
      if (preset.model.trim()) {
        body.override_settings = { sd_model_checkpoint: preset.model.trim() };
        body.model = preset.model.trim();
      }
      body.async = true;
      const submit = await readJson(apiPath(preset, "/txt2img"), "Generation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      let base64 = Array.isArray(submit?.images) ? submit.images[0] : undefined;
      if (!base64 && submit?.job_id) {
        const deadline = Date.now() + 300000;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          const job = await readJson(apiPath(preset, `/job/${encodeURIComponent(String(submit.job_id))}`), "Generation status");
          if (job?.status === "error")
            throw new Error(`FakeForgNeo job failed: ${job.error ?? "unknown error"}`);
          if (job?.status === "done") {
            base64 = Array.isArray(job.images) ? job.images[0] : undefined;
            break;
          }
        }
      }
      if (!base64 || typeof base64 !== "string") {
        throw new Error(`FakeForgNeo backend returned no image: ${JSON.stringify(submit).slice(0, 240)}`);
      }
      return {
        base64,
        mimeType: mimeFromBase64(base64),
        applied: { sd_model_checkpoint: preset.model.trim(), width: body.width, height: body.height, steps: body.steps, cfg: body.cfg_scale }
      };
    }
    let snapshot = null;
    const wanted = preset.model.trim();
    try {
      snapshot = await snapshotOptions(preset);
      const patch = optionsPatch(preset);
      const changingModel = Boolean(wanted) && String(snapshot.sd_model_checkpoint ?? "") !== wanted;
      if (changingModel) {
        await postOptions(preset, patch);
        await waitForModel(preset, wanted);
      } else {
        const needs = patch.sd_vae && patch.sd_vae !== snapshot.sd_vae || patch.forge_preset && patch.forge_preset !== snapshot.forge_preset || patch.forge_additional_modules && JSON.stringify(patch.forge_additional_modules) !== JSON.stringify(snapshot.forge_additional_modules);
        if (needs)
          await postOptions(preset, patch);
      }
      const payload = await readJson(apiPath(preset, "/txt2img"), "Generation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const base64 = Array.isArray(payload?.images) ? payload.images[0] : undefined;
      if (!base64 || typeof base64 !== "string") {
        throw new Error(`Backend returned no image: ${JSON.stringify(payload).slice(0, 240)}`);
      }
      return {
        base64,
        mimeType: mimeFromBase64(base64),
        applied: { ...patch, width: body.width, height: body.height, steps: body.steps, cfg: body.cfg_scale }
      };
    } finally {
      if (snapshot && preset.model.trim()) {
        const current = await snapshotOptions(preset).catch(() => null);
        const drifted = current ? MODEL_KEYS.some((key) => JSON.stringify(current[key]) !== JSON.stringify(snapshot[key])) : false;
        if (drifted) {
          await postOptions(preset, snapshot).catch((err) => {
            throw new Error(`Restoring the previous model failed: ${err?.message ?? err}`);
          });
        }
      }
    }
  });
}
function checkpointValue(title) {
  return String(title ?? "").replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, "").trim();
}
function modulesFromOptions(options) {
  const seen = new Set;
  const vaes = [];
  const textEncoders = [];
  for (const [key, value] of Object.entries(options)) {
    if (!Array.isArray(value))
      continue;
    if (!/forge_additional_modules/i.test(key))
      continue;
    for (const entry of value) {
      const path = String(entry ?? "");
      if (!path || seen.has(path))
        continue;
      seen.add(path);
      if (/text_encoder/i.test(path))
        textEncoders.push(path);
      else if (/vae/i.test(path))
        vaes.push(path);
    }
  }
  return { vaes, textEncoders };
}
async function readCatalog(apiUrl) {
  const preset = {
    id: "catalog",
    name: "catalog",
    apiUrl,
    kind: "sdapi",
    model: "",
    forgePreset: "",
    vae: "",
    modules: [],
    width: 0,
    height: 0,
    steps: 0,
    cfg: 0,
    dcfg: 0,
    sampler: "",
    scheduler: "",
    clipSkip: 0,
    positiveHead: "",
    negativeHead: "",
    negative: "",
    options: {}
  };
  const out = {
    models: [],
    vaes: [],
    samplers: [],
    schedulers: [],
    presets: [],
    textEncoders: [],
    currentModel: ""
  };
  try {
    const options = await readJson(apiPath(preset, "/options"), "Reading options");
    out.currentModel = String(options.sd_model_checkpoint ?? "");
    out.presets = Object.keys(options).filter((key) => /^forge_checkpoint_/.test(key)).map((key) => key.replace(/^forge_checkpoint_/, "")).filter((name) => String(options[`forge_checkpoint_${name}`] ?? "").trim()).sort();
    const modules = modulesFromOptions(options);
    out.vaes = modules.vaes;
    out.textEncoders = modules.textEncoders;
  } catch (err) {
    out.error = `Options: ${err?.message ?? err}`;
  }
  const lists = [
    ["samplers", "/samplers", "name"],
    ["schedulers", "/schedulers", "name"]
  ];
  for (const [field, path, key] of lists) {
    try {
      const rows = await readJson(apiPath(preset, path), path);
      out[field] = (Array.isArray(rows) ? rows : []).map((row) => String(row?.[key] ?? "").trim()).filter(Boolean);
    } catch (err) {
      out.error = out.error ? `${out.error}; ${path}: ${err?.message ?? err}` : `${path}: ${err?.message ?? err}`;
    }
  }
  try {
    const rows = await readJson(apiPath(preset, "/sd-models"), "/sd-models");
    out.models = (Array.isArray(rows) ? rows : []).map((row) => {
      const title = String(row?.title ?? "").trim();
      return {
        value: checkpointValue(title),
        name: String(row?.model_name ?? row?.filename ?? title).trim(),
        title,
        hash: String(row?.hash ?? "").trim()
      };
    }).filter((model) => Boolean(model.value));
  } catch (err) {
    out.error = out.error ? `${out.error}; /sd-models: ${err?.message ?? err}` : `/sd-models: ${err?.message ?? err}`;
  }
  return out;
}

// src/st-data.ts
var ST_DATA = {};

// src/st-autoimport.ts
var ST_SNAPSHOT_FILE = "st-snapshot.json";
var cachedData = null;
function seedStData(data) {
  if (!data || typeof data !== "object")
    return;
  cachedData = data;
}
function loadStData() {
  return Promise.resolve(cachedData ?? (ST_DATA ?? {}));
}
function countImport(data) {
  return {
    presets: Array.isArray(data.presets) ? data.presets.length : 0,
    replacements: Array.isArray(data.replacements) ? data.replacements.length : 0,
    filters: Array.isArray(data.filters) ? data.filters.length : 0,
    charPrompts: data.charPrompts ? Object.keys(data.charPrompts).length : 0,
    charPrefixes: data.charPrefixes ? Object.keys(data.charPrefixes).length : 0,
    libraryFolders: data.characterLibrary?.folders?.length ?? 0,
    folders: Array.isArray(data.repFolders) ? data.repFolders.length : 0,
    categories: Array.isArray(data.repCategories) ? data.repCategories.length : 0,
    standaloneLibraries: data.standalone?.libraries ? Object.keys(data.standalone.libraries).length : 0
  };
}
var normalizeName = (value) => String(value ?? "").toLowerCase().replace(/\.(png|jpg|jpeg|webp|json)$/i, "").replace(/[\s_-]+/g, " ").trim();
function stKeyToName(key) {
  const bare = String(key ?? "").replace(/^avatar_/i, "").replace(/^id_/i, "").replace(/^group_/i, "");
  return normalizeName(bare);
}
function byCharacterName(map) {
  if (!map || typeof map !== "object")
    return [];
  return Object.entries(map).map(([key, value]) => ({ key, name: stKeyToName(key), value })).filter((entry) => entry.name.length > 0);
}
function matchCharacters(stEntries, characters) {
  const byName = new Map;
  for (const character of characters) {
    byName.set(normalizeName(character.name), { id: character.id, name: character.name });
    if (character.avatar) {
      const avatarKey = normalizeName(character.avatar);
      if (avatarKey && !byName.has(avatarKey))
        byName.set(avatarKey, { id: character.id, name: character.name });
    }
  }
  const matched = [];
  const unmatched = [];
  const seen = new Set;
  for (const entry of stEntries) {
    const hit = byName.get(entry.name);
    if (!hit) {
      unmatched.push(entry.name);
      continue;
    }
    if (seen.has(hit.id))
      continue;
    seen.add(hit.id);
    matched.push({ key: entry.key, name: entry.name, characterId: hit.id, characterName: hit.name });
  }
  return { matched, unmatched };
}
function remapRuleCharacter(rule, matchedByStName) {
  const raw = String(rule.charId ?? "");
  if (!raw)
    return null;
  return matchedByStName.get(stKeyToName(raw)) ?? null;
}
function embeddedData() {
  return cachedData ?? ST_DATA ?? {};
}
function globalSnapshot() {
  const data = embeddedData();
  const isGlobal = (rule) => {
    const scope = String(rule.scope ?? "");
    return scope !== "char" && scope !== "character";
  };
  return {
    replacements: (data.replacements ?? []).filter((rule) => Boolean(rule) && isGlobal(rule)),
    filters: (data.filters ?? []).filter((rule) => Boolean(rule) && isGlobal(rule)),
    presets: data.presets ?? [],
    repFolders: data.repFolders ?? [],
    repCategories: data.repCategories ?? [],
    folderCategories: data.folderCategories ?? {},
    characterLibrary: data.characterLibrary ?? { folders: [] }
  };
}

// src/identity.ts
function idKey(characterId) {
  return `id_${characterId}`;
}

// src/presets.ts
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

// src/backend.ts
var seedBuffers = new Map;
function emptyCatalog(note) {
  return {
    models: [],
    vaes: [],
    samplers: [],
    schedulers: [],
    presets: [],
    textEncoders: [],
    currentModel: "",
    error: "",
    note
  };
}
var stDataCache = null;
async function loadData() {
  if (!stDataCache) {
    try {
      const stored = await readOwnJson(ST_SNAPSHOT_FILE, {});
      if (stored && typeof stored === "object" && Object.keys(stored).length > 0) {
        seedStData(stored);
        stDataCache = stored;
        return stored;
      }
    } catch {}
    stDataCache = await loadStData();
  }
  return stDataCache ?? {};
}
var LOG = "[ikarus_auto_image]";
var SETTINGS_FILE = "settings.json";
var SCENE_KEY = "ikarus_scene_library";
var RAW_OUTPUT_FILE = "last-raw-output.json";
var settings = clone(DEFAULT_SETTINGS);
var lastUserId = null;
var lastChatId = null;
var chatUsers = new Map;
var chatChars = new Map;
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function log(message) {
  spindle.log.info(`${LOG} ${message}`);
}
function deepMerge(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key];
    if (value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object" && !Array.isArray(current)) {
      out[key] = deepMerge(current, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
async function readOwnJson(file, fallback) {
  const uid = userFor();
  try {
    if (uid)
      return await spindle.userStorage.getJson(file, { fallback, userId: uid });
    return await spindle.storage.getJson(file, { fallback });
  } catch (err) {
    log(`could not read ${file}: ${String(err?.message ?? err)}`);
    return fallback;
  }
}
async function writeOwnJson(file, value, indent = 2) {
  const uid = userFor();
  try {
    if (uid)
      await spindle.userStorage.setJson(file, value, { indent, userId: uid });
    else
      await spindle.storage.setJson(file, value, { indent });
  } catch (err) {
    log(`could not write ${file}: ${String(err?.message ?? err)}`);
  }
}
async function writeOwnText(file, text) {
  const uid = userFor();
  try {
    if (uid)
      await spindle.userStorage.write(file, text, uid);
    else
      await spindle.storage.write(file, text);
  } catch (err) {
    log(`could not write ${file}: ${String(err?.message ?? err)}`);
  }
}
async function readOwnText(file) {
  const uid = userFor();
  try {
    if (uid)
      return await spindle.userStorage.read(file, uid);
    return await spindle.storage.read(file);
  } catch {
    return null;
  }
}
async function deleteOwnFile(file) {
  const uid = userFor();
  try {
    if (uid)
      await spindle.userStorage.delete(file, uid);
    else
      await spindle.storage.delete(file);
  } catch {}
}
var settingsLoadedFor = null;
var settingsLoadedFromDisk = false;
async function loadSettings() {
  const uid = userFor();
  const stored = await readOwnJson(SETTINGS_FILE, {});
  settings = deepMerge(clone(DEFAULT_SETTINGS), stored ?? {});
  settings.prefixes = ensurePrefixSettings(settings.prefixes);
  settingsLoadedFor = uid ?? null;
  settingsLoadedFromDisk = Object.keys(stored ?? {}).length > 0;
}
async function ensureSettingsFor(userId) {
  if (!userId)
    return;
  if (settingsLoadedFor === userId && settingsLoadedFromDisk)
    return;
  const stored = await spindle.userStorage.getJson(SETTINGS_FILE, { fallback: {}, userId }).catch(() => ({}));
  if (!settingsLoadedFromDisk && Object.keys(stored ?? {}).length > 0) {
    settings = deepMerge(clone(DEFAULT_SETTINGS), stored ?? {});
    settings.prefixes = ensurePrefixSettings(settings.prefixes);
  }
  settingsLoadedFor = userId;
  settingsLoadedFromDisk = settingsLoadedFromDisk || Object.keys(stored ?? {}).length > 0;
}
var RULE_ARRAY_KEYS = ["replacements", "filters"];
var RULE_ARRAY_SHRINK_FLOOR = 0.5;
async function saveSettings() {
  await writeOwnJson(SETTINGS_FILE, settings, 2);
}
function rememberUser(chatId, userId) {
  if (!chatId || !userId)
    return;
  if (chatUsers.has(chatId))
    chatUsers.delete(chatId);
  else if (chatUsers.size >= 2000) {
    const oldest = chatUsers.keys().next().value;
    if (oldest !== undefined)
      chatUsers.delete(oldest);
  }
  chatUsers.set(chatId, userId);
}
function guarded(label, fn) {
  return (...args) => {
    fn(...args).catch((err) => {
      spindle.log.error(`${LOG} ${label} failed: ${String(err?.message ?? err)}`);
    });
  };
}
function send(payload, userId) {
  const target = userId ?? lastUserId;
  if (!target)
    return;
  spindle.sendToFrontend(payload, target);
}
function userFor(prefer) {
  return prefer || lastUserId || chatUsers.values().next().value || undefined;
}
function isScopeError(err) {
  return /userId is required|operator-scoped/i.test(String(err?.message ?? err));
}
async function withUser(userId, fn) {
  const uid = userFor(userId);
  if (!uid)
    return null;
  try {
    return await fn(uid);
  } catch (err) {
    if (isScopeError(err))
      return null;
    throw err;
  }
}
function toast(tone, text, userId) {
  if (settings.hideToasts)
    return;
  const uid = userFor(userId);
  if (!uid)
    return;
  try {
    spindle.toast?.[tone]?.(text, { userId: uid });
  } catch (err) {
    log(`toast skipped: ${String(err?.message ?? err)}`);
  }
}
function engineContext(chatId, characterId, cfg = settings) {
  const key = characterKey(characterId);
  const global = activePrefixes(cfg.prefixes);
  return {
    charId: key,
    settings: cfg,
    replacements: cfg.replacements ?? [],
    filters: cfg.filters ?? [],
    charPrefix: String(perCardLookup(cfg.charPrefixes, characterId) ?? ""),
    globalPrefix: global.positive,
    presetPrefix: activeDirectPreset(cfg)?.positiveHead ?? ""
  };
}
function characterKey(characterId) {
  return characterId ? characterId : null;
}
function perCardLookup(map, characterId, avatar) {
  if (!map || !characterId)
    return;
  const candidates = [];
  candidates.push(`id_${characterId}`, characterId);
  const bare = bareCharKey(avatar);
  if (bare)
    candidates.push(`avatar_${String(avatar).trim()}`, bare);
  candidates.push(bareCharKey(characterId));
  for (const key of candidates) {
    if (key && Object.prototype.hasOwnProperty.call(map, key))
      return map[key];
  }
  const wanted = bareCharKey(characterId);
  for (const [key, value] of Object.entries(map)) {
    if (bareCharKey(key) === wanted)
      return value;
  }
  return;
}
function charPromptFor(characterId, avatar) {
  const key = characterKey(characterId);
  if (!key)
    return "";
  const slots = perCardLookup(settings.charPrompts, characterId, avatar) ?? [];
  const active = Number(perCardLookup(settings.activeCharSlot, characterId, avatar) ?? 0) || 0;
  return String(slots[active] ?? "").trim();
}
function buildInjectionText(characterId, sceneText) {
  let text = settings.promptInjection?.prompt || "";
  const charPrompt = charPromptFor(characterId);
  text = text.replace(/\{CharacterPersonalised-prompt\}/gi, charPrompt);
  if (/\{SceneCharacterLibrary\}/i.test(text)) {
    text = text.replace(/\{SceneCharacterLibrary\}/gi, () => sceneText);
  } else if (sceneText) {
    text = text ? `${text}

${sceneText}` : sceneText;
  }
  return text;
}
var sceneWriteQueue = Promise.resolve();
function inSceneQueue(task) {
  const run = sceneWriteQueue.then(task, task);
  sceneWriteQueue = run.catch(() => {
    return;
  });
  return run;
}
async function getChat(chatId, userId) {
  const uid = userFor(userId ?? chatOwner(chatId));
  if (!uid)
    return null;
  try {
    return await spindle.chats.get(chatId, uid) ?? null;
  } catch {
    return null;
  }
}
function chatOwner(chatId) {
  return chatUsers.get(chatId) ?? lastUserId;
}
async function readSceneLibrary(chatId) {
  const chat = await getChat(chatId);
  const raw = chat?.metadata?.[SCENE_KEY] ?? null;
  if (!raw || typeof raw !== "object")
    return null;
  return {
    entries: Array.isArray(raw.entries) ? raw.entries : [],
    lastPrompts: Array.isArray(raw.lastPrompts) ? raw.lastPrompts : [],
    manual: raw.manual === true
  };
}
async function writeSceneLibraryNow(chatId, library) {
  const chat = await getChat(chatId);
  if (!chat)
    return;
  const characterId = chat.character_id ?? chatChars.get(chatId)?.characterId ?? null;
  const on = perCardLookup(settings.charSceneEnabled, characterId) === true;
  await spindle.chats.update(chatId, {
    metadata: { ...chat.metadata ?? {}, [SCENE_KEY]: { ...library, enabled: on } }
  }, userFor(chatOwner(chatId)) ?? undefined);
}
async function writeSceneLibrary(chatId, library) {
  return inSceneQueue(() => writeSceneLibraryNow(chatId, library));
}
async function sceneCardId(chatId) {
  const known = chatChars.get(chatId)?.characterId;
  if (known)
    return known;
  const chat = await getChat(chatId);
  const characterId = chat?.character_id ?? null;
  if (characterId)
    chatChars.set(chatId, { characterId, name: "" });
  return characterId;
}
async function sceneEnabled(chatId) {
  const characterId = await sceneCardId(chatId);
  return perCardLookup(settings.charSceneEnabled, characterId) === true;
}
async function sceneCategories(chatId) {
  const characterId = await sceneCardId(chatId);
  const stored = perCardLookup(settings.charSceneCategories, characterId);
  return { ...DEFAULT_SCENE_CATEGORIES, ...stored ?? {} };
}
function sceneLocked(library) {
  return settings.sceneLibrary.manual === true || library?.manual === true;
}
async function harvestScene(chatId, text) {
  if (!await sceneEnabled(chatId))
    return { text, added: 0, droppedCategories: 0 };
  const { text: stripped, bodies } = extractSceneBlocks(text);
  if (bodies.length === 0)
    return { text, added: 0, droppedCategories: 0 };
  const categories = await sceneCategories(chatId);
  const allowed = new Set(enabledSceneCategories(categories));
  let added = 0;
  let droppedCategories = 0;
  await inSceneQueue(async () => {
    const library = await readSceneLibrary(chatId) ?? { entries: [], lastPrompts: [], manual: false };
    if (sceneLocked(library))
      return;
    const candidates = bodies.flatMap(parseSceneLibraryLines);
    droppedCategories = candidates.filter((candidate) => !allowed.has(candidate.type)).length;
    let counter = 0;
    const fresh = mergeSceneLibraryEntries(library.entries, candidates, () => {
      counter += 1;
      return `scene_${Date.now().toString(36)}_${counter}`;
    }, { categories });
    if (fresh.length > 0) {
      await writeSceneLibraryNow(chatId, { ...library, entries: [...library.entries, ...fresh] });
      added = fresh.length;
      log(`scene library: added ${fresh.length} entr${fresh.length === 1 ? "y" : "ies"}`);
      refreshScenePanel(chatId);
    }
    if (droppedCategories > 0) {
      log(`scene library: ignored ${droppedCategories} entr${droppedCategories === 1 ? "y" : "ies"} in unticked categories`);
    }
  });
  return { text: stripped, added, droppedCategories };
}
async function recordScenePrompts(chatId, prompts) {
  if (!await sceneEnabled(chatId))
    return;
  const list = (prompts || []).map((p) => String(p ?? "").trim()).filter(Boolean).slice(0, 30);
  if (list.length === 0)
    return;
  await inSceneQueue(async () => {
    const library = await readSceneLibrary(chatId) ?? { entries: [], lastPrompts: [], manual: false };
    await writeSceneLibraryNow(chatId, { ...library, lastPrompts: list });
  });
}
async function refreshScenePanel(chatId) {
  const library = await readSceneLibrary(chatId);
  send({
    type: "scene_state",
    chatId,
    entries: library?.entries ?? [],
    lastPrompts: library?.lastPrompts ?? [],
    manual: library?.manual === true
  }, chatOwner(chatId));
}
async function scenePromptFor(chatId, messageText) {
  const categories = await sceneCategories(chatId);
  if (!await sceneEnabled(chatId))
    return { text: "", hidden: [], categories };
  const library = await readSceneLibrary(chatId);
  if (!library)
    return { text: "", hidden: [], categories };
  const activation = activateSceneEntries({
    entries: library.entries,
    categories,
    text: messageText
  });
  const hidden = library.entries.filter((entry) => entry.id && activation.hiddenIds.has(entry.id)).map((entry) => entry.name);
  const text = buildSceneLibraryPrompt(library.entries, library.lastPrompts, sceneLocked(library), {
    categories,
    hiddenIds: activation.hiddenIds
  });
  return { text, hidden, categories };
}
async function scenePromptText(chatId, messageText = "") {
  return (await scenePromptFor(chatId, messageText)).text;
}
async function reviewSceneLibrary(chatId, prompts, owner) {
  if (!settings.sceneLibrary.review)
    return;
  if (!await sceneEnabled(chatId))
    return;
  const library = await readSceneLibrary(chatId) ?? { entries: [], lastPrompts: [], manual: false };
  if (sceneLocked(library))
    return;
  const clean = (prompts || []).map((p) => String(p ?? "").trim()).filter(Boolean);
  if (!clean.length)
    return;
  const categories = await sceneCategories(chatId);
  const allowed = enabledSceneCategories(categories);
  const known = library.entries.filter((entry) => String(entry?.name ?? "").trim() && allowed.includes(entry.type)).map((entry) => {
    const parent = entry.parentId ? library.entries.find((candidate) => candidate.id === entry.parentId) : undefined;
    return `${entry.type} | ${parent ? `${parent.name} > ` : ""}${entry.name}`;
  }).join(`
`);
  const categoriesPhrase = allowed.length ? allowed.join(", ") : "none";
  const system = [
    "You are a continuity librarian for image prompts in a roleplay chat.",
    "You are given the image prompts the director just wrote and the entries already remembered.",
    "Your job: decide which visual details must stay identical in future images of the same",
    "character, place, outfit or object, and record them EXACTLY as worded in the prompts.",
    "",
    "Rules:",
    `- Only record these categories: ${categoriesPhrase}. Anything else is ignored.`,
    categories.flat ? "" : '- Outfits belong to a wearer: write "outfit | Character > Outfit name | wording" when the character is known.',
    '- Quote the prompt wording verbatim. Never paraphrase, reorder or "improve" it.',
    '  If the prompt said "Amelia, blonde hair, green eyes, 1girl", the entry says that.',
    '  If it said "Amelia is a tall woman with sun-bleached blonde hair and a scar over one eye", the entry says that.',
    "- Record only what describes how something IS: hair, eyes, body, skin, markings, missing or extra",
    "  limbs, permanent curses and conditions, architecture, layout, fixed furniture, a room's colours,",
    "  a garment's cut and material.",
    "- Do NOT record what something is DOING: poses, gestures, expressions, held items, damage that will",
    "  heal, lighting, camera angle, weather, mood. A raised hand is not part of an appearance.",
    "- A permanent condition IS part of the appearance even if it looks like an action or state:",
    "  a curse that always makes them levitate, a third arm, a mechanical leg, glowing eyes.",
    "- One entry per subject. Do not repeat a name that is already remembered, in any spelling or case,",
    "  and do not restate an existing entry with extra words \u2014 if a name is already listed, skip it.",
    "- Be conservative. Three good entries beat twelve noisy ones. If nothing qualifies, output nothing.",
    "",
    "Output format, and nothing else \u2014 one line per entry:",
    "<scene_library>",
    "type | Name | the exact wording used in the prompt",
    "</scene_library>",
    `type is one of: ${allowed.join(", ") || "none"}.`
  ].filter(Boolean).join(`
`);
  const user = [
    known ? `ALREADY REMEMBERED (these names are taken \u2014 do not repeat them):
${known}` : "Nothing is remembered yet for this chat.",
    "",
    "THE IMAGE PROMPTS JUST WRITTEN:",
    ...clean.map((p, i) => `${i + 1}. ${p}`)
  ].join(`
`);
  const reply = await askPlanner({ system, user, chatId, userId: owner });
  const text = String(reply.text ?? "").trim();
  if (!text)
    return;
  const { added } = await harvestScene(chatId, text);
  if (added > 0)
    log(`scene review: remembered ${added} entr${added === 1 ? "y" : "ies"}`);
}
var IMAGE_PROVIDERS = new Set([
  "sdapi",
  "civitai",
  "comfyui",
  "automatic1111",
  "a1111",
  "forge",
  "novelai",
  "openai",
  "dalle",
  "gemini",
  "google",
  "stability",
  "replicate",
  "fal",
  "together",
  "nano-banana",
  "image",
  "drawthings",
  "swarmui",
  "fooocus"
]);
var PLANNER_TIMEOUT_MS = 180000;
var plannerConnections = [];
var plannerPresets = [];
var plannerPresetsNote = "";
async function runPlanner(input) {
  const plan = clampPlannerSettings(settings.planner);
  const connectionId = input.connectionId || plan.connectionId || undefined;
  const parameters = plannerParameters(plan);
  if (!input.chatId) {
    return {
      messages: composePlannerMessages(null, input.system, input.user),
      connectionId,
      parameters,
      via: "host",
      presetId: null,
      note: "No chat: the plain instruction was used."
    };
  }
  const explicitPreset = plan.mode === "host" ? null : plan.presetId || null;
  try {
    const dry = await spindle.generate.dryRun({
      chatId: input.chatId,
      connectionId,
      ...explicitPreset ? { presetId: explicitPreset, forcePresetId: true } : {},
      includeRequestMessages: true,
      generationType: "normal",
      parameters
    }, input.userId);
    const assembledRaw = dry?.request_messages ?? dry?.messages ?? [];
    const assembled = assembledRaw.map((message) => ({ role: String(message?.role ?? "user"), content: String(message?.content ?? "") })).filter((message) => message.content.trim());
    if (!assembled.length)
      throw new Error("the preset assembled no messages");
    return {
      messages: composePlannerMessages(assembled, input.system, input.user),
      connectionId,
      parameters,
      via: "custom",
      presetId: plan.presetId
    };
  } catch (err) {
    log(`warn: planner preset assembly failed: ${err?.message ?? err}`);
    return {
      messages: composePlannerMessages(null, input.system, input.user),
      connectionId,
      parameters,
      via: "host",
      presetId: null,
      note: `Preset could not be applied (${err?.message ?? err}); the connection default was used.`
    };
  }
}
async function askPlannerDispatch(dispatch, owner, signal) {
  const controller = new AbortController;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted)
      controller.abort();
    else
      signal.addEventListener("abort", onAbort, { once: true });
  }
  const timeout = setTimeout(() => controller.abort(), PLANNER_TIMEOUT_MS);
  try {
    const result = await spindle.generate.quiet({
      messages: dispatch.messages,
      connection_id: dispatch.connectionId,
      parameters: dispatch.parameters,
      userId: userFor(owner)
    });
    const parts = readGenerationParts(result);
    return { text: parts.content, reasoning: parts.reasoning, via: dispatch.via, presetId: dispatch.presetId, note: dispatch.note };
  } catch (err) {
    if (!isSseJsonParseError(err))
      throw err;
    log(`planner: non-stream reply was SSE (${String(err?.message ?? err).slice(0, 80)}); retrying as a stream`);
    let content = "";
    let reasoning = "";
    try {
      for await (const chunk of spindle.generate.quietStream({
        messages: dispatch.messages,
        connection_id: dispatch.connectionId,
        parameters: dispatch.parameters,
        userId: userFor(owner)
      })) {
        if (chunk.type === "token")
          content += chunk.token;
        else if (chunk.type === "reasoning")
          reasoning += chunk.token;
        else if (chunk.type === "done") {
          if (chunk.content)
            content = chunk.content;
          if (chunk.reasoning)
            reasoning = chunk.reasoning;
        }
      }
    } catch (streamErr) {
      throw new Error(`${String(err?.message ?? err)} (stream retry also failed: ${String(streamErr?.message ?? streamErr).slice(0, 200)})`);
    }
    return {
      text: content,
      reasoning,
      via: dispatch.via,
      presetId: dispatch.presetId,
      note: dispatch.note ? `${dispatch.note} (streamed: the relay ignored stream:false)` : "Streamed: the relay ignored stream:false."
    };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}
async function askPlanner(input) {
  const dispatch = await runPlanner(input);
  return askPlannerDispatch(dispatch, input.userId, input.signal);
}
async function directModelCall(messages, connectionId, parameters, model, userId) {
  const request = {
    type: "raw",
    messages,
    connection_id: connectionId,
    parameters,
    ...userId ? { userId } : {},
    ...model ? { model } : {}
  };
  try {
    const result = await spindle.generate.raw(request);
    return readGenerationParts(result).content;
  } catch (err) {
    if (!isSseJsonParseError(err))
      throw err;
    log(`editor: non-stream reply was SSE (${String(err?.message ?? err).slice(0, 80)}); retrying as a stream`);
    let content = "";
    for await (const chunk of spindle.generate.rawStream(request)) {
      if (chunk.type === "token")
        content += chunk.token;
      else if (chunk.type === "done") {
        if (chunk.content)
          content = chunk.content;
      }
    }
    return content;
  }
}
async function resolveDirectConnectionId(preferred, userId) {
  if (preferred)
    return preferred;
  try {
    const list = await spindle.connections.list(userId);
    const fallback = list.find((c) => c?.is_default === true) ?? list[0];
    const id = String(fallback?.id ?? "");
    return id || undefined;
  } catch {
    return;
  }
}
async function resolveDirectModelId(connectionId, chosen, userId) {
  if (chosen)
    return chosen;
  if (!connectionId)
    return "";
  try {
    const connection = await spindle.connections.get(connectionId, userId);
    return String(connection?.model ?? connection?.default_model ?? "");
  } catch {
    return "";
  }
}
async function askDirectModel(input, userId) {
  const settingsBlock = clampAiEditor(settings.aiEditor);
  const connectionId = await resolveDirectConnectionId(settingsBlock.connectionId, userId);
  const model = await resolveDirectModelId(connectionId, settingsBlock.model, userId);
  const parameters = directCallParameters({ ...settingsBlock, model });
  const conversation = input.messages.map((message) => ({ role: message.role, content: String(message.content ?? "") }));
  const turns = [];
  const maxTurns = Math.max(1, Math.min(20, Math.round(Number(input.maxTurns ?? settingsBlock.maxTurns) || 8)));
  for (let turn = 0;turn < maxTurns; turn++) {
    const reply = await directModelCall(conversation, connectionId, parameters, model, userFor(userId));
    const text = String(reply ?? "").trim();
    turns.push(text);
    if (!text)
      break;
    conversation.push({ role: "assistant", content: text });
    if (!needsAnotherTurn(text))
      break;
    if (turn === maxTurns - 1)
      break;
    conversation.push({ role: "user", content: "Continue exactly where you stopped. Output only the next part." });
  }
  return { text: turns.join(""), turns };
}
function clampAiEditor(input) {
  const raw = input ?? {};
  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    connectionId: String(raw.connectionId ?? ""),
    model: String(raw.model ?? ""),
    temperature: Math.min(2, Math.max(0, num(raw.temperature, 0.3))),
    maxTokens: Math.max(0, Math.round(num(raw.maxTokens, 0))),
    maxTurns: Math.max(1, Math.round(num(raw.maxTurns, 8)))
  };
}
async function refreshPlannerOptions(userId) {
  try {
    const connections = await spindle.connections.list(userId);
    const models = new Map;
    const listModels = spindle.connections.getModels;
    if (typeof listModels === "function") {
      await Promise.all(connections.slice(0, 24).map(async (connection) => {
        const id = String(connection?.id ?? "");
        if (!id)
          return;
        try {
          const rows = await listModels.call(spindle.connections, id, userId);
          models.set(id, modelIds(rows));
        } catch {
          models.set(id, []);
        }
      }));
    }
    plannerConnections = toPlannerConnections(connections, models);
  } catch (err) {
    log(`warn: planner connections unavailable: ${err?.message ?? err}`);
    plannerConnections = [];
  }
  try {
    const listed = await spindle.presets.list({ limit: 200, userId });
    plannerPresets = toPlannerPresets(listed?.data ?? []);
    plannerPresetsNote = "";
  } catch (err) {
    const message = String(err?.message ?? err);
    log(`warn: planner presets unavailable: ${message}`);
    plannerPresets = [];
    plannerPresetsNote = /permission|denied|not granted/i.test(message) ? "Presets permission is not approved. Enable it for this extension in Settings, then press Refresh." : `Could not read presets: ${message}`;
  }
}
spindle.registerInterceptor(async (messages, context) => {
  const ctx = context ?? {};
  if (ctx.userId)
    lastUserId = ctx.userId;
  if (settings.insertType === "disabled")
    return messages;
  if (!settings.promptInjection?.enabled)
    return messages;
  const chatId = ctx.chatId;
  const characterId = chatId ? chatChars.get(chatId)?.characterId ?? null : null;
  const messageText = sceneTriggerSource(...messages.map((message) => typeof message?.content === "string" ? message.content : ""));
  if (settings.promptInjection.position === "macro") {
    const sceneText = chatId ? await scenePromptText(chatId, messageText) : "";
    spindle.updateMacroValue?.("ikarus_image_prompt", buildInjectionText(characterId, sceneText));
    return messages;
  }
  const sceneText = chatId ? await scenePromptText(chatId, messageText) : "";
  const text = buildInjectionText(characterId, sceneText);
  if (!text.trim())
    return messages;
  const role = settings.promptInjection.position === "deep_user" ? "user" : settings.promptInjection.position === "deep_assistant" ? "assistant" : "system";
  if (settings.promptInjection.position === "append_user") {
    const next = messages.slice();
    for (let i = next.length - 1;i >= 0; i--) {
      if (next[i].role === "user") {
        const content = typeof next[i].content === "string" ? next[i].content : "";
        next[i] = { ...next[i], content: `${content}

${text}` };
        return next;
      }
    }
    return [{ role: "system", content: text }, ...messages];
  }
  const depth = Math.max(0, Number(settings.promptInjection.depth) || 0);
  const insertAt = Math.max(0, messages.length - depth);
  const injected = { role, content: text };
  return {
    messages: [...messages.slice(0, insertAt), injected, ...messages.slice(insertAt)],
    breakdown: [{ messageIndex: insertAt, name: "Image prompt instructions" }]
  };
}, 60);
async function uploadImageWithRetry(dataUrl, originalFilename, chat, userId) {
  let lastError;
  for (let attempt = 1;attempt <= 3; attempt++) {
    try {
      const uploaded = await spindle.images.uploadFromDataUrl(dataUrl, {
        originalFilename,
        owner_character_id: chat.character_id,
        owner_chat_id: chat.id,
        userId
      });
      if (uploaded?.id || uploaded?.url)
        return uploaded;
      throw new Error("image upload returned no id or URL");
    } catch (err) {
      lastError = err;
      if (attempt < 3)
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "image upload failed"));
}
function imageUrlFromId(imageId, imageUrl, mediaUrl) {
  const explicit = [imageUrl, mediaUrl].find((value) => typeof value === "string" && value.trim());
  if (explicit)
    return String(explicit);
  const id = typeof imageId === "string" ? imageId.trim() : "";
  return id ? `/api/v1/image-gen/results/${encodeURIComponent(id)}` : null;
}
async function generateOneUnlocked(prompt, chat, userId, negative = negativeBase(), persist, cfg = settings) {
  const direct = cfg.direct;
  const preset = direct?.enabled ? (direct.presets ?? []).find((item) => item.id === direct.activePresetId) : undefined;
  if (direct?.enabled && !preset) {
    throw new Error("Direct generation is on but no preset is selected");
  }
  if (preset) {
    const result = await generateDirect({
      preset,
      prompt,
      negativePrompt: negative,
      width: direct.width,
      height: direct.height,
      rotation: direct.masterRotation
    });
    const filename = `ikarus_${Date.now()}.${result.mimeType === "image/jpeg" ? "jpg" : "png"}`;
    const uploaded = await uploadImageWithRetry(`data:${result.mimeType};base64,${result.base64}`, filename, chat, userId);
    log(`direct: ${String(result.applied.sd_model_checkpoint ?? preset.model)} ${preset.width}x${preset.height} ` + `steps=${preset.steps} cfg=${preset.cfg} ${preset.sampler || "default sampler"}`);
    return { imageId: uploaded?.id ?? null, imageUrl: uploaded?.url ?? null, prompt };
  }
  const imageGen = spindle.imageGen;
  if (!imageGen?.generate)
    throw new Error("image generation is unavailable on this host");
  const upstream = cfg.imageConnectionId ? await imageGen.getConnection(cfg.imageConnectionId, userId) : (await imageGen.listConnections(userId)).find((c) => c.is_default);
  if (upstream?.provider === "custom_openai" && upstream.api_url && new URL(upstream.api_url).port === "5252")
    throw Error("Choose a real image connection in Auto Image. Ikarus Relay cannot be its own upstream.");
  const result = await imageGen.generate({
    prompt,
    negativePrompt: negative,
    connection_id: cfg.imageConnectionId || undefined,
    model: cfg.imageModel || undefined,
    includeDataUrl: false,
    owner_character_id: chat.character_id,
    owner_chat_id: chat.id,
    userId
  });
  const r = result;
  if (!r)
    return null;
  const url = imageUrlFromId(r.imageId, r.imageUrl, r.mediaUrl);
  if (!url) {
    log(`image provider returned no persisted imageId/URL for prompt: ${prompt.slice(0, 120)}`);
    return null;
  }
  const outcome = { imageId: r.imageId ?? null, imageUrl: url, prompt };
  return outcome;
}
var imageGenerationTail = Promise.resolve();
function withImageGenerationLock(task) {
  const run = imageGenerationTail.catch(() => {
    return;
  }).then(task);
  imageGenerationTail = run.then(() => {
    return;
  }, () => {
    return;
  });
  return run;
}
function generateOne(prompt, chat, userId, negative = negativeBase(), persist) {
  return withImageGenerationLock(async () => {
    const outcome = await generateOneUnlocked(prompt, chat, userId, negative, persist);
    if (outcome?.imageUrl && persist) {
      await recordImage(persist.chatId, persist.messageId, outcome.imageUrl, prompt, persist.charId);
    }
    return outcome;
  });
}
function pickPromptPair(matchPrompt, ctx) {
  const out = processPrompt(matchPrompt, negativeBase(), ctx);
  return { prompt: out.prompt, negative: out.negative };
}
function negativeBase(cfg = settings, extra = "") {
  const global = activePrefixes(cfg.prefixes);
  const preset = activeDirectPreset(cfg);
  return joinPrefixStack([preset?.negativeHead, global.negative, cfg.negativePrompt, extra]);
}
function activeDirectPreset(cfg = settings) {
  const presets = cfg.direct?.presets ?? [];
  if (!presets.length)
    return null;
  const wanted = cfg.direct?.activePresetId;
  return presets.find((entry) => entry.id === wanted) ?? presets[0] ?? null;
}
async function processMessage(chatId, messageId, persist, userId) {
  const chat = await getChat(chatId, userId);
  if (!chat)
    return { generated: 0, failed: 0, error: "chat not found" };
  const all = await spindle.chat.getMessages(chatId, { includeExtra: true });
  const message = all.find((m) => m.id === messageId);
  if (!message)
    return { generated: 0, failed: 0, error: "message not found" };
  if (message.is_user)
    return { generated: 0, failed: 0 };
  chatChars.set(chatId, { characterId: chat.character_id, name: "" });
  const engine = engineContext(chatId, chat.character_id);
  let text = message.content;
  if (settings.autoFixPicFormat) {
    const fixed = normalizePicPrompts(text);
    if (fixed !== text) {
      text = fixed;
      if (persist)
        await spindle.chat.updateMessage(chatId, messageId, { content: fixed });
    }
  }
  const harvested = await harvestScene(chatId, text);
  if (harvested.text !== text) {
    text = harvested.text;
    if (persist)
      await spindle.chat.updateMessage(chatId, messageId, { content: text });
  }
  const matches = getImagePromptMatches(text, settings.promptInjection.regex).slice(0, Math.max(1, settings.maxPerMessage));
  if (matches.length === 0)
    return { generated: 0, failed: 0 };
  await recordScenePrompts(chatId, matches.map((m) => m.prompt));
  let generated = 0;
  let failed = 0;
  let out = text;
  const persistNow = async () => {
    if (!persist)
      return;
    try {
      await enqueueWrite(chatId, messageId, out);
    } catch (err) {
      log(`rewrite FAILED for ${messageId}: ${String(err?.message ?? err)}`);
    }
  };
  for (const match of matches) {
    const picked = pickPromptPair(match.prompt, engine);
    const prompt = picked.prompt;
    if (!prompt)
      continue;
    try {
      const image = await generateOne(prompt, chat, userId, picked.negative, {
        chatId,
        messageId,
        charId: chat.character_id
      });
      if (!image) {
        failed++;
        continue;
      }
      generated++;
      const url = image.imageUrl ?? "";
      if (url) {}
      if (settings.insertType === "new") {
        out = `${out}

<img src="${escapeAttr(url)}">`;
      } else {
        out = out.replace(match.full, `<img src="${escapeAttr(url)}">`);
      }
      if (!settings.insertAllAtOnce)
        await persistNow();
      log(`image ${generated}/${matches.length} written into ${messageId}`);
    } catch (err) {
      failed++;
      const message = String(err?.message ?? err);
      if (/too many requests|429/i.test(message)) {
        toast("warning", "Image provider rate limit reached, stopping.", userId);
        break;
      }
      log(`generation failed: ${message}`);
    }
  }
  if (persist && out !== text)
    await persistNow();
  else if (persist)
    log(`rewrite skipped for ${messageId}: out === text (generated=${generated})`);
  if (persist && settings.autoClean) {
    const cleaned = stripPicTags(out, settings.promptInjection.regex);
    if (cleaned !== out) {
      out = cleaned;
      await persistNow();
    }
  }
  return { generated, failed };
}
function escapeAttr(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
var writeChains = new Map;
function enqueueWrite(chatId, messageId, content) {
  const key = `${chatId}:${messageId}`;
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {
    return;
  }).then(() => spindle.chat.updateMessage(chatId, messageId, { content })).then(() => {
    return;
  });
  writeChains.set(key, next);
  next.finally(() => {
    if (writeChains.get(key) === next)
      writeChains.delete(key);
  });
  return next;
}
spindle.on("MESSAGE_SENT", guarded("MESSAGE_SENT", async (raw, userId) => {
  const payload = raw;
  if (!payload?.chatId || !payload.message || payload.message.is_user)
    return;
  if (settings.insertType === "disabled")
    return;
  const chatId = payload.chatId;
  const messageId = payload.message.id;
  const owner = userId ?? lastUserId ?? "";
  if (!owner)
    return;
  rememberUser(chatId, owner);
  await getChat(chatId);
  try {
    const result = await processMessage(chatId, messageId, true, owner);
    if (result.generated > 0)
      toast("success", `${result.generated} image(s) generated`, owner);
    else if (result.error)
      log(`message processing failed: ${result.error}`);
    else
      log(`no image for ${messageId}: no pic match, bad connection, or insertType disabled`);
  } catch (err) {
    log(`MESSAGE_SENT handler failed: ${String(err)}`);
    toast("error", `Image generation failed: ${String(err?.message ?? err)}`, owner);
  }
}));
var AUTO_SCAN_MIN_LENGTH = 8;
var scannedText = new Map;
var autoScanBusy = new Set;
var autoScanTimers = new Map;
function autoScanKey(chatId, messageId) {
  return `${chatId}:${messageId}`;
}
async function considerAutoScan(chatId, messageId, owner) {
  if (settings.insertType === "disabled")
    return;
  if (!settings.promptInjection?.enabled)
    return;
  const key = autoScanKey(chatId, messageId);
  if (autoScanBusy.has(key))
    return;
  const pending = autoScanTimers.get(key);
  if (pending)
    clearTimeout(pending);
  autoScanTimers.set(key, setTimeout(() => {
    autoScanTimers.delete(key);
    runAutoScan(key, chatId, messageId, owner);
  }, 1200));
}
async function runAutoScan(key, chatId, messageId, owner) {
  if (autoScanBusy.has(key))
    return;
  autoScanBusy.add(key);
  try {
    const target = await readAutoScanTarget(chatId, messageId);
    if (!target)
      return;
    if (!target.content.trim() || target.content.trim().length < AUTO_SCAN_MIN_LENGTH)
      return;
    const matches = getImagePromptMatches(target.content, settings.promptInjection.regex).slice(0, Math.max(1, settings.maxPerMessage));
    if (matches.length === 0) {
      scannedText.set(key, target.content);
      return;
    }
    if (scannedText.get(key) === target.content)
      return;
    scannedText.set(key, target.content);
    log(`auto-scan ${messageId}: ${matches.length} tag(s) in a finished reply`);
    const result = await processMessage(chatId, messageId, true, owner);
    if (result.generated > 0) {
      toast("success", `${result.generated} image(s) generated`, owner);
      const after = await readAutoScanTarget(chatId, messageId);
      if (after)
        scannedText.set(key, after.content);
    } else if (result.error) {
      log(`auto-scan failed for ${messageId}: ${result.error}`);
    }
  } catch (err) {
    log(`auto-scan failed: ${String(err?.message ?? err)}`);
  } finally {
    autoScanBusy.delete(key);
  }
}
var standaloneHandled = new Map;
var standaloneAutoBusy = new Set;
var standaloneAutoTimers = new Map;
var standaloneAutoSeq = 0;
var activeJob = null;
var activeJobOwner = null;
var jobStopRequested = false;
var jobPlannerController = null;
var jobSeq = 0;
function echoJob(chatId) {
  const job = activeJob && (!chatId || activeJob.chatId === chatId) ? { ...activeJob } : null;
  send({ type: "standalone_job", chatId: chatId ?? activeJob?.chatId ?? null, job }, activeJobOwner);
}
function startJob(chatId, origin, total, owner) {
  jobStopRequested = false;
  activeJobOwner = owner;
  activeJob = {
    id: `job-${++jobSeq}`,
    chatId,
    phase: "planning",
    done: 0,
    total: Math.max(0, total),
    status: origin === "auto" ? "Reading the new story beat\uFFFD" : "Reading story context\uFFFD",
    origin,
    startedAt: Date.now(),
    generated: 0
  };
  echoJob(chatId);
  return activeJob;
}
function jobProgress(phase, done, total, status, current) {
  if (!activeJob)
    return;
  activeJob.phase = phase;
  activeJob.done = done;
  activeJob.total = total;
  activeJob.status = status;
  activeJob.current = current;
  send({
    type: "standalone_progress",
    requestId: activeJob.id,
    phase,
    done,
    total,
    message: current,
    job: { ...activeJob }
  }, activeJobOwner);
}
function finishJob(phase, status, error) {
  if (!activeJob)
    return;
  activeJob.phase = phase;
  activeJob.status = status;
  activeJob.error = error;
  activeJob.endedAt = Date.now();
  activeJob.current = undefined;
  const job = { ...activeJob };
  activeJob = null;
  jobStopRequested = false;
  jobPlannerController = null;
  send({ type: "standalone_job", chatId: job.chatId, job }, activeJobOwner);
  activeJobOwner = null;
}
function standaloneAutoEnabled() {
  return Boolean(settings.standalone?.autoGenerate);
}
async function considerAutoStandalone(chatId, messageId, owner) {
  if (!standaloneAutoEnabled())
    return;
  const key = autoScanKey(chatId, messageId);
  if (standaloneAutoBusy.has(key))
    return;
  const pending = standaloneAutoTimers.get(key);
  if (pending)
    clearTimeout(pending);
  standaloneAutoTimers.set(key, setTimeout(() => {
    standaloneAutoTimers.delete(key);
    runAutoStandalone(key, chatId, messageId, owner);
  }, 1500));
}
async function runAutoStandalone(key, chatId, messageId, owner) {
  if (standaloneAutoBusy.has(key))
    return;
  standaloneAutoBusy.add(key);
  try {
    const target = await readAutoScanTarget(chatId, messageId);
    if (!target)
      return;
    const text = target.content.trim();
    if (text.length < AUTO_SCAN_MIN_LENGTH)
      return;
    if (standaloneHandled.get(key) === text)
      return;
    const chat = await getChat(chatId, owner);
    if (!chat)
      return;
    standaloneHandled.set(key, text);
    await runStandaloneJob({
      chatId,
      chat,
      request: "",
      auto: true,
      owner,
      requestId: `auto-${++standaloneAutoSeq}`
    });
  } catch (err) {
    log(`auto-standalone failed: ${String(err?.message ?? err)}`);
  } finally {
    standaloneAutoBusy.delete(key);
  }
}
async function runStandaloneJob(input) {
  const { chatId, chat, owner, requestId, auto } = input;
  const count = clampImageCount(settings.standalone.imageCount);
  if (activeJob) {
    throw new Error(`A run is already in progress for chat ${activeJob.chatId}`);
  }
  startJob(chatId, auto ? "auto" : "manual", count, owner);
  if (settings.standalone.saveRawOutput) {
    deleteOwnFile(RAW_OUTPUT_FILE);
  }
  const sceneChat = chatId;
  let sceneScanText = "";
  let generated = 0;
  let settled = false;
  const settle = (phase, status, error) => {
    if (settled)
      return;
    settled = true;
    finishJob(phase, status, error);
  };
  try {
    let prompts = (input.prompts ?? []).filter((entry) => typeof entry === "string" && entry.trim());
    const trace = (step, done = 0) => {
      log(`step: ${step}`);
      jobProgress("planning", done, count, `Step: ${step}`);
    };
    if (!prompts.length) {
      trace("begin");
      trace("reading messages");
      const messages = await spindle.chat.getMessages(chatId, { includeExtra: false });
      sceneScanText = sceneTriggerSource(...messages.map((message) => message.content));
      trace(`messages ${messages.length}`);
      const character = await spindle.characters.get(chat.character_id, userFor(owner)).catch(() => null);
      const card = character;
      trace(`card ${card ? String(card.name ?? "?") : "none"}`);
      const context = buildStandaloneContext({
        messages: messages.map((m) => ({ content: String(m.content ?? ""), is_user: m.is_user })),
        contextSize: settings.standalone.contextSize,
        characterCard: card ? {
          name: card.name ?? null,
          description: card.description ?? null,
          personality: card.personality ?? null,
          scenario: card.scenario ?? null,
          system_prompt: card.system_prompt ?? null,
          first_mes: card.first_mes ?? null
        } : null,
        includeCharacterCard: settings.standalone.includeCharacterCard,
        includeFirstMessage: settings.standalone.includeFirstMessage
      });
      trace("reading scene library");
      const scene = await scenePromptFor(sceneChat, sceneScanText);
      const sceneText = scene.text;
      if (scene.hidden.length) {
        trace(`scene ${sceneText.length} chars, ${scene.hidden.length} hidden by triggers`);
      } else {
        trace(`scene ${sceneText.length} chars`);
      }
      const injection = buildInjectionText(chat.character_id, sceneText);
      const system = buildStandaloneSystemPrompt(injection, settings, count);
      const user = buildStandaloneUserPrompt(input.request, context, count, auto);
      trace(`prompts built ${system.length}/${user.length}`);
      const activePreset = (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId);
      const probe = system.replace(/\s+/g, " ").trim();
      let fingerprint = 0;
      for (let i = 0;i < probe.length; i++)
        fingerprint = (fingerprint * 31 + probe.charCodeAt(i)) % 2147483647;
      trace(`preset ${activePreset ? activePreset.name : "Default"} #${fingerprint.toString(36)}`);
      jobPlannerController = new AbortController;
      trace("calling planner");
      const dispatch = await runPlanner({ system, user, chatId, userId: owner });
      trace(`assembled via ${dispatch.via}${dispatch.note ? " (note)" : ""}`);
      const roles = dispatch.messages.reduce((acc, m) => {
        acc[m.role] = (acc[m.role] ?? 0) + 1;
        return acc;
      }, {});
      const totalChars = dispatch.messages.reduce((sum, m) => sum + String(m.content ?? "").length, 0);
      const shape = `${dispatch.messages.length} msg ` + `(${Object.entries(roles).map(([r, n]) => `${r}:${n}`).join(" ") || "none"}), ` + `${totalChars} ch`;
      log(`planner request: ${shape} via ${dispatch.via}`);
      jobProgress("planning", 0, count, `Assembled ${shape}`);
      trace(`dispatching to ${dispatch.connectionId ?? "connection default"}`);
      const planned = await askPlannerDispatch(dispatch, owner, jobPlannerController.signal);
      jobPlannerController = null;
      trace(`planner returned ${String(planned.text ?? "").length} chars`);
      if (settings.standalone.saveRawOutput) {
        writeOwnText(RAW_OUTPUT_FILE, JSON.stringify({
          savedAt: new Date().toISOString(),
          chatId: sceneChat,
          preset: (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId)?.name ?? "(chat default)",
          via: dispatch.via,
          requestMessages: dispatch.messages.length,
          requestChars: dispatch.messages.reduce((sum, m) => sum + String(m.content ?? "").length, 0),
          replyChars: String(planned.text ?? "").length,
          reply: String(planned.text ?? ""),
          reasoning: String(planned.reasoning ?? ""),
          note: planned.note
        }, null, 2));
      }
      if (jobStopRequested) {
        settle("stopped", "Stopped while planning.", undefined);
        send({ type: "standalone_result", requestId, generated: 0, exitStopped: true }, owner);
        return;
      }
      trace("harvesting scene blocks");
      trace("harvest: checking scene enabled");
      const enabledNow = await sceneEnabled(sceneChat);
      trace(`harvest: enabled=${enabledNow}`);
      const harvested = await harvestScene(sceneChat, planned.text ?? "");
      trace(`harvested added=${harvested.added}`);
      const matches = getImagePromptMatches(normalizePicPrompts(harvested.text), settings.promptInjection.regex);
      trace(`matches ${matches.length}`);
      if (!matches.length) {
        const jsonPrompts = extractJsonPrompts(harvested.text);
        if (jsonPrompts.length) {
          log(`standalone ${requestId}: no [pic] tags; read ${jsonPrompts.length} prompt(s) from JSON`);
          prompts = limitPrompts(jsonPrompts, count).kept.map((line) => line);
          trace(`json ${prompts.length} prompt(s)`);
        }
      }
      if (!matches.length && !prompts.length) {
        log(`standalone ${requestId}: no prompts. raw=${JSON.stringify(String(planned.text ?? "").slice(0, 300))}`);
        log(`standalone ${requestId}: regex=${JSON.stringify(settings.promptInjection.regex)}`);
        log(`standalone ${requestId}: planner returned no prompts`);
        settle("done", "The planner returned no image prompts.");
        const raw = String(planned.text ?? "").trim();
        send({
          type: "standalone_result",
          requestId,
          generated: 0,
          exitStopped: false,
          error: raw ? `The assistant returned no image prompts. Reply began: ${JSON.stringify(raw.slice(0, 160))}` : "The assistant returned an empty reply."
        }, owner);
        return;
      }
      const limited = limitPrompts(matches, count);
      if (limited.kept.length)
        prompts = limited.kept.map((match) => match.prompt);
    }
    const { kept, returned, limited } = limitPrompts(prompts, count);
    if (limited)
      log(`standalone: limited ${returned} prompts to ${kept.length}`);
    trace(`recording scene prompts (${kept.length})`);
    await recordScenePrompts(sceneChat, kept);
    trace("scene prompts recorded");
    const generatedNow = await generatePlanned(chatId, chat, kept, owner, (phase, done, total, message) => jobProgress("generating", done, total, `Generating ${Math.min(done + 1, total)} / ${total}`, message), () => jobStopRequested);
    generated = generatedNow;
    await pushGalleryTo(chatId, owner);
    const stopped = jobStopRequested;
    settle(stopped ? "stopped" : "done", stopped ? `Stopped after ${generated} image(s).` : `${generated} image(s) added to this chat.`);
    send({ type: "standalone_result", requestId, generated, exitStopped: stopped }, owner);
    if (generated > 0)
      toast("success", `${generated} gallery image(s) added`, owner);
    reviewSceneLibrary(sceneChat, kept, owner).catch((err) => log(`scene review failed: ${String(err?.message ?? err)}`));
  } catch (err) {
    const message = String(err?.message ?? err);
    const aborted = jobStopRequested || /abort/i.test(message);
    log(`standalone ${requestId} failed: ${message}`);
    if (settings.standalone.saveRawOutput && !aborted) {
      writeOwnText(RAW_OUTPUT_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        chatId: sceneChat,
        preset: (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId)?.name ?? "(chat default)",
        via: "error",
        requestMessages: 0,
        requestChars: 0,
        replyChars: 0,
        reply: "",
        reasoning: "",
        error: message
      }, null, 2));
    }
    settle(aborted ? "stopped" : "error", aborted ? "Stopped." : `Error: ${message}`, aborted ? undefined : message);
    send({ type: "standalone_result", requestId, generated, exitStopped: aborted, error: aborted ? undefined : message }, owner);
  } finally {
    if (!settled) {
      settle("error", "The run ended unexpectedly.");
      log(`standalone ${requestId}: exited without settling, job cleared`);
    }
  }
}
async function readAutoScanTarget(chatId, messageId) {
  try {
    const messages = await spindle.chat.getMessages(chatId, { includeExtra: true });
    const message = messages.find((m) => m.id === messageId);
    if (!message || message.is_user)
      return null;
    return { chatId, messageId, content: String(message.content ?? "") };
  } catch {
    return null;
  }
}
spindle.on("MESSAGE_EDITED", guarded("MESSAGE_EDITED", async (raw, userId) => {
  const payload = raw;
  const chatId = payload?.chatId;
  const messageId = payload?.message?.id;
  if (!chatId || !messageId)
    return;
  if (payload.message?.is_user)
    return;
  const owner = userId ?? lastUserId ?? "";
  if (!owner)
    return;
  rememberUser(chatId, owner);
  await considerAutoScan(chatId, messageId, owner);
  await considerAutoStandalone(chatId, messageId, owner);
}));
spindle.on("GENERATION_ENDED", guarded("GENERATION_ENDED", async (raw, userId) => {
  const payload = raw;
  if (!payload?.chatId || !payload.messageId)
    return;
  if (payload.error)
    return;
  const owner = userId ?? lastUserId ?? "";
  if (!owner)
    return;
  rememberUser(payload.chatId, owner);
  await considerAutoScan(payload.chatId, payload.messageId, owner);
  await considerAutoStandalone(payload.chatId, payload.messageId, owner);
}));
spindle.on("GENERATION_STOPPED", async (raw, userId) => {
  const payload = raw;
});
spindle.on("CHAT_SWITCHED", guarded("CHAT_SWITCHED", async (raw, userId) => {
  const payload = raw;
  const chatId = payload?.chatId ?? null;
  if (!chatId)
    return;
  const owner = userId ?? lastUserId;
  if (!owner)
    return;
  lastChatId = chatId;
  rememberUser(chatId, owner);
  await getChat(chatId);
}));
async function buildState(chatId) {
  let characterId = null;
  let charName = null;
  let gallery = [];
  if (chatId) {
    const chat = await getChat(chatId);
    if (chat) {
      characterId = chat.character_id;
      gallery = readGallery(chat);
      const character = await spindle.characters.get(chat.character_id, userFor()).catch(() => null);
      charName = character?.name ?? null;
    }
  }
  let connections = [];
  try {
    const imageApi = spindle.imageGen;
    if (imageApi?.listConnections) {
      const list = await imageApi.listConnections(userFor());
      connections = (list ?? []).map((c) => ({
        id: String(c.id ?? ""),
        name: String(c.name ?? c.id ?? ""),
        provider: String(c.provider ?? ""),
        model: String(c.model ?? ""),
        models: []
      }));
    } else {
      const list = await spindle.connections.list(userFor());
      connections = (list ?? []).filter((c) => IMAGE_PROVIDERS.has(String(c.provider ?? "").toLowerCase())).map((c) => ({ id: c.id, name: c.name, provider: c.provider, model: c.model, models: [] }));
    }
    const modelApi = spindle.imageGen;
    if (typeof modelApi?.getModels === "function") {
      await Promise.all(connections.slice(0, 24).map(async (connection) => {
        if (!connection.id)
          return;
        try {
          const rows = await modelApi.getModels(connection.id, userFor());
          const ids = modelIds(rows ?? []);
          connection.models = ids;
        } catch {
          connection.models = [];
        }
      }));
    }
  } catch (err) {
    log(`warn: image connections unavailable: ${err?.message ?? err}`);
    connections = [];
  }
  if (!plannerConnections.length || !plannerPresets.length) {
    await refreshPlannerOptions(userFor() ?? "");
  }
  return {
    settings,
    chatId,
    charId: characterId,
    charName,
    imageConnections: connections,
    textConnections: plannerConnections,
    presetOptions: plannerPresets,
    presetOptionsNote: plannerPresetsNote,
    gallery
  };
}
function mergeRuleLists(stored, imported) {
  const byId = new Map;
  for (const rule of imported) {
    if (rule?.id)
      byId.set(String(rule.id), rule);
  }
  const out = [...byId.values()];
  const seen = new Set(byId.keys());
  for (const rule of stored ?? []) {
    const id = String(rule?.id ?? "");
    if (id && seen.has(id))
      continue;
    out.push(rule);
  }
  return out;
}
var galleryWriteChains = new Map;
function enqueueGalleryWrite(chatId, task) {
  const previous = galleryWriteChains.get(chatId) ?? Promise.resolve();
  const next = previous.catch(() => {
    return;
  }).then(task);
  galleryWriteChains.set(chatId, next);
  next.finally(() => {
    if (galleryWriteChains.get(chatId) === next)
      galleryWriteChains.delete(chatId);
  });
  return next;
}
async function writeGallery(chatId, entries) {
  if (!chatId)
    return;
  return enqueueGalleryWrite(chatId, async () => {
    const chat = await getChat(chatId);
    if (!chat)
      return;
    await withUser(chatOwner(chatId), (uid) => spindle.chats.update(chatId, { metadata: withGallery(chat, entries) }, uid));
  });
}
async function recordImage(chatId, messageId, url, prompt, charId) {
  if (!chatId || !url)
    return;
  return enqueueGalleryWrite(chatId, async () => {
    let lastError;
    for (let attempt = 1;attempt <= 3; attempt++) {
      try {
        const chat = await getChat(chatId);
        if (!chat)
          throw new Error(`chat not found: ${chatId}`);
        const entries = addEntry(readGallery(chat), { url, prompt, messageId, chatId, charId });
        await spindle.chats.update(chatId, { metadata: withGallery(chat, entries) }, userFor() ?? undefined);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < 3)
          await new Promise((resolve) => setTimeout(resolve, attempt * 400));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "gallery write failed"));
  });
}
async function pushGalleryTo(chatId, userId) {
  const fresh = await getChat(chatId, userId);
  send({ type: "gallery", chatId, entries: readGallery(fresh) }, userId ?? null);
}
async function generatePlanned(chatId, chat, prompts, userId, progress, shouldStop) {
  let generated = 0;
  for (let i = 0;i < prompts.length; i++) {
    if (shouldStop?.()) {
      log(`standalone: stopped before image ${i + 1} of ${prompts.length}`);
      break;
    }
    const picked = pickPromptPair(prompts[i], engineContext(chatId, chat.character_id));
    const prompt = picked.prompt;
    progress("generating", i, prompts.length, prompt.slice(0, 80));
    try {
      const image = await generateOne(prompt, chat, userId, picked.negative, {
        chatId,
        messageId: "",
        charId: chat.character_id
      });
      if (!image?.imageUrl) {
        log(`standalone: image ${i + 1} produced no usable imageId/URL, skipping`);
        continue;
      }
      generated++;
      if (activeJob)
        activeJob.generated = generated;
      await pushGalleryTo(chatId, userId);
    } catch (err) {
      const message = String(err?.message ?? err);
      log(`standalone generation failed: ${message}`);
      if (/too many requests|429/i.test(message))
        break;
    }
  }
  return generated;
}
var service = imageService(spindle, (uid, job) => withImageGenerationLock(async () => {
  const chat = await getChat(job.chatId, uid);
  if (!chat)
    throw Error("Image chat unavailable");
  const stored = await spindle.userStorage.getJson(SETTINGS_FILE, { userId: uid, fallback: {} });
  const cfg = deepMerge(clone(DEFAULT_SETTINGS), stored);
  cfg.prefixes = ensurePrefixSettings(cfg.prefixes);
  const pair = processPrompt(job.prompt, negativeBase(cfg, job.negativePrompt), engineContext(chat.id, chat.character_id, cfg));
  if (!pair.prompt.trim())
    throw Error("Empty image prompt after processing");
  const output = await generateOneUnlocked(pair.prompt, chat, uid, pair.negative, undefined, cfg);
  if (!output?.imageId)
    throw Error("Image was not stored");
  return output.imageId;
}));
spindle.onFrontendMessage(async (raw, userId) => {
  if (userId && raw?.type === "image_service_start") {
    await service.start(userId, raw.id).catch((e) => spindle.log.warn(String(e)));
    return;
  }
  const payload = raw;
  lastUserId = userId;
  const type = String(payload?.type ?? "");
  try {
    await ensureSettingsFor(userId);
    if (type === "hello") {
      try {
        if (userId)
          service.announce(userId);
      } catch {}
      const chatId = payload.chatId ?? null;
      if (chatId)
        lastChatId = chatId;
      rememberUser(chatId, userId);
      send({ type: "state", state: await buildState(lastChatId) }, userId);
      return;
    }
    if (type === "save_settings") {
      const patch = payload.patch ?? {};
      const rejected = [];
      for (const key of RULE_ARRAY_KEYS) {
        const incoming = patch[key];
        if (!Array.isArray(incoming))
          continue;
        const stored = (settings[key] ?? []).length;
        if (stored > 8 && incoming.length < stored * RULE_ARRAY_SHRINK_FLOOR) {
          delete patch[key];
          rejected.push(`${key} ${stored}->${incoming.length}`);
        }
      }
      if (rejected.length) {
        log(`save_settings: refused to truncate ${rejected.join(", ")}`);
        if (payload.revision !== undefined) {
          send({
            type: "state_saved",
            requestId: String(payload.requestId ?? ""),
            revision: Number(payload.revision) || 0,
            error: `Refused to replace ${rejected.join(", ")}; delete rules one at a time in the editor.`
          }, userId);
          return;
        }
      }
      settings = deepMerge(settings, patch);
      await saveSettings();
      if (payload.revision !== undefined) {
        send({ type: "state_saved", requestId: String(payload.requestId ?? ""), revision: Number(payload.revision) || 0 }, userId);
        return;
      }
      send({ type: "state", state: await buildState(lastChatId) }, userId);
      return;
    }
    if (type === "save_replacement") {
      const item = payload.item;
      const requestId = String(payload.requestId ?? "");
      if (!item?.id) {
        send({ type: "rule_saved", requestId, kind: "replacement", id: "", error: "The rule arrived without an id." }, userId);
        return;
      }
      const index = settings.replacements.findIndex((r) => r.id === item.id);
      if (index === -1)
        settings.replacements.push(item);
      else
        settings.replacements[index] = item;
      await saveSettings();
      send({ type: "rule_saved", requestId, kind: "replacement", id: item.id }, userId);
      return;
    }
    if (type === "delete_replacement") {
      const id = String(payload.id ?? "");
      const requestId = String(payload.requestId ?? "");
      settings.replacements = settings.replacements.filter((r) => r.id !== id && r.parentId !== id);
      await saveSettings();
      send({ type: "rule_saved", requestId, kind: "replacement", id, deleted: true }, userId);
      return;
    }
    if (type === "save_filter") {
      const item = payload.item;
      const requestId = String(payload.requestId ?? "");
      if (!item?.id) {
        send({ type: "rule_saved", requestId, kind: "filter", id: "", error: "The filter arrived without an id." }, userId);
        return;
      }
      const index = settings.filters.findIndex((f) => f.id === item.id);
      if (index === -1)
        settings.filters.push(item);
      else
        settings.filters[index] = item;
      await saveSettings();
      send({ type: "rule_saved", requestId, kind: "filter", id: item.id }, userId);
      return;
    }
    if (type === "delete_filter") {
      const id = String(payload.id ?? "");
      const requestId = String(payload.requestId ?? "");
      settings.filters = settings.filters.filter((f) => f.id !== id);
      await saveSettings();
      send({ type: "rule_saved", requestId, kind: "filter", id, deleted: true }, userId);
      return;
    }
    if (type === "direct_catalog") {
      const requestId = String(payload.requestId ?? "");
      const url = String(payload.url ?? settings.direct?.browseUrl ?? "");
      if (!url.trim()) {
        send({ type: "direct_catalog_result", requestId, catalog: null, error: "Enter the backend URL first" }, userId);
        return;
      }
      try {
        const kind = String(payload.kind ?? "");
        if (kind === "comfy") {
          try {
            const comfy = await readComfyCatalog(url.trim());
            const catalog = {
              ...emptyCatalog(`ComfyUI server: ${url.trim()}`),
              models: [...comfy.checkpoints, ...comfy.unets].map((name) => ({ value: name, name, title: name, hash: "" })),
              vaes: comfy.vaes,
              samplers: comfy.samplers,
              schedulers: comfy.schedulers,
              textEncoders: comfy.clips,
              presets: comfy.clipTypes,
              loras: comfy.loras,
              checkpoints: comfy.checkpoints,
              unets: comfy.unets
            };
            send({ type: "direct_catalog_result", requestId, catalog, note: "comfy" }, userId);
          } catch (err) {
            send({ type: "direct_catalog_result", requestId, catalog: null, error: String(err?.message ?? err) }, userId);
          }
          return;
        }
        const catalog = await readCatalog(url.trim());
        settings.direct.browseUrl = url.trim();
        await saveSettings();
        send({ type: "direct_catalog_result", requestId, catalog }, userId);
      } catch (err) {
        send({ type: "direct_catalog_result", requestId, catalog: null, error: String(err?.message ?? err) }, userId);
      }
      return;
    }
    if (type === "direct_save_preset") {
      const item = payload.preset;
      if (!item?.id)
        return;
      const list = settings.direct.presets ?? [];
      const index = list.findIndex((preset) => preset.id === item.id);
      if (index === -1)
        list.push(item);
      else
        list[index] = item;
      await saveSettings();
      send({ type: "state", state: await buildState(lastChatId) }, userId);
      return;
    }
    if (type === "direct_delete_preset") {
      const id = String(payload.id ?? "");
      settings.direct.presets = (settings.direct.presets ?? []).filter((preset) => preset.id !== id);
      if (settings.direct.activePresetId === id)
        settings.direct.activePresetId = "";
      await saveSettings();
      send({ type: "state", state: await buildState(lastChatId) }, userId);
      return;
    }
    if (type === "direct_test") {
      const requestId = String(payload.requestId ?? "");
      const id = String(payload.id ?? "");
      const preset = (settings.direct.presets ?? []).find((item) => item.id === id);
      if (!preset) {
        send({ type: "direct_test_result", requestId, ok: false, error: "Preset not found" }, userId);
        return;
      }
      if (preset.kind === "comfy") {
        try {
          const values = comfyValues({ preset, prompt: "test", negative: "", width: preset.width || 1024, height: preset.height || 1024 });
          const prepared = prepareWorkflow(preset, values);
          if (!prepared.workflow)
            throw new Error(prepared.error ?? "Workflow could not be prepared");
          const base = String(preset.apiUrl ?? "").trim().replace(/\/+$/, "");
          if (!base)
            throw new Error("Enter the ComfyUI server URL first");
          await spindle.cors(`${base}/system_stats`, { method: "GET" });
          const filled = prepared.filled.length ? ` Filled: ${prepared.filled.map((name) => `%${name}%`).join(" ")}.` : " No placeholders used, the workflow is sent as-is.";
          const unknown = prepared.unknownTokens.length ? ` No value yet for: ${prepared.unknownTokens.map((name) => `%${name}%`).join(" ")}.` : "";
          send({
            type: "direct_test_result",
            requestId,
            ok: true,
            note: `Workflow OK, ComfyUI reachable.${filled}${unknown}`
          }, userId);
        } catch (err) {
          send({ type: "direct_test_result", requestId, ok: false, error: String(err?.message ?? err) }, userId);
        }
        return;
      }
      try {
        const catalog = await readCatalog(preset.apiUrl);
        const applied = catalog.currentModel;
        send({
          type: "direct_test_result",
          requestId,
          ok: true,
          note: `Reachable. ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers. Loaded: ${applied || "(unknown)"}`
        }, userId);
      } catch (err) {
        send({ type: "direct_test_result", requestId, ok: false, error: String(err?.message ?? err) }, userId);
      }
      return;
    }
    if (type === "list_characters") {
      const requestId = String(payload.requestId ?? "");
      try {
        const page = await spindle.characters.list({ limit: 200, userId });
        send({
          type: "character_list",
          requestId,
          characters: page.data.map((c) => {
            const record = c;
            const meta = record.metadata;
            const avatar = typeof record.avatar_url === "string" && record.avatar_url || typeof record.avatarUrl === "string" && record.avatarUrl || typeof record.avatar === "string" && record.avatar || typeof meta?.avatar === "string" && meta.avatar || null;
            return { id: c.id, name: c.name, avatar: avatar || null };
          })
        }, userId);
      } catch (err) {
        send({ type: "character_list", requestId, characters: [], error: String(err?.message ?? err) }, userId);
      }
      return;
    }
    if (type === "standalone_run") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      const chatId = String(p.chatId ?? "");
      (async () => {
        try {
          const chat = chatId ? await getChat(chatId, userId) : null;
          if (!chat) {
            send({ type: "standalone_result", requestId, generated: 0, exitStopped: false, error: "Chat not found" }, userId);
            return;
          }
          await runStandaloneJob({
            chatId,
            chat,
            request: String(p.request ?? ""),
            auto: Boolean(p.auto),
            owner: userId,
            requestId,
            prompts: (p.prompts ?? []).filter((entry) => typeof entry === "string" && Boolean(entry.trim()))
          });
        } catch (err) {
          send({ type: "standalone_result", requestId, generated: 0, exitStopped: false, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "standalone_stop") {
      const p = payload;
      if (activeJob && p.chatId && activeJob.chatId !== p.chatId) {
        send({ type: "standalone_job", chatId: p.chatId, job: null }, userId);
        return;
      }
      jobStopRequested = true;
      try {
        jobPlannerController?.abort();
      } catch {}
      if (activeJob) {
        activeJob.status = "Stopping.";
        echoJob(activeJob.chatId);
        log(`standalone: stop requested at ${activeJob.done}/${activeJob.total}`);
      } else {
        send({ type: "standalone_job", chatId: p.chatId ?? null, job: null }, userId);
      }
      return;
    }
    if (type === "standalone_status") {
      const chatId = payload.chatId ?? null;
      send({ type: "standalone_job", chatId, job: activeJob ? { ...activeJob } : null }, userId);
      return;
    }
    if (type === "st_snapshot_get") {
      const requestId = String(payload.requestId ?? "");
      (async () => {
        try {
          const data = await loadData();
          send({
            type: "st_snapshot_result",
            requestId,
            data,
            counts: countImport(data)
          }, userId);
        } catch (err) {
          send({ type: "st_snapshot_result", requestId, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "st_seed") {
      const p = payload;
      const seedKey = "st-seed";
      const store = seedBuffers.get(seedKey) ?? { parts: [], total: Number(p.total ?? 1) };
      store.total = Number(p.total ?? store.total ?? 1);
      store.parts[Number(p.index ?? 0)] = String(p.chunk ?? "");
      seedBuffers.set(seedKey, store);
      if (store.parts.filter((part) => typeof part === "string").length >= store.total) {
        try {
          const data = JSON.parse(store.parts.join(""));
          seedStData(data);
          stDataCache = null;
          writeOwnJson(ST_SNAPSHOT_FILE, data, 0);
        } catch {}
        seedBuffers.delete(seedKey);
      }
      send({ type: "st_seeded", requestId: String(p.requestId ?? "") }, userId);
      return;
    }
    if (type === "st_import") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      (async () => {
        try {
          const incoming = payload.data;
          const data = incoming && typeof incoming === "object" ? incoming : await loadData();
          seedStData(data);
          const counts = countImport(data);
          const total = Object.values(counts).reduce((sum, n) => sum + Number(n || 0), 0);
          if (total === 0) {
            send({
              type: "st_import_result",
              requestId,
              ok: false,
              counts,
              error: "No SillyTavern snapshot found. Put your own st-snapshot.json in this extension's storage (built from your SillyTavern settings.json) and try again."
            }, userId);
            return;
          }
          if (p.dryRun) {
            send({ type: "st_import_result", requestId, ok: true, counts, matched: [], unmatched: [] }, userId);
            return;
          }
          const page = await spindle.characters.list({ limit: 500, userId });
          const characters = page.data.map((character) => {
            const record = character;
            const avatar = typeof record.avatar_path === "string" && record.avatar_path || typeof record.avatar === "string" && record.avatar || null;
            return { id: character.id, name: character.name, avatar };
          });
          const promptEntries = byCharacterName(data.charPrompts);
          const prefixEntries = byCharacterName(data.charPrefixes);
          const slotEntries = byCharacterName(data.activeCharSlot);
          const ruleEntries = [...data.replacements ?? [], ...data.filters ?? []].filter((rule) => ["char", "character"].includes(String(rule?.scope ?? ""))).map((rule) => {
            const raw = String(rule?.charId ?? "");
            return { key: raw, name: stKeyToName(raw) };
          });
          const allEntries = [...promptEntries, ...prefixEntries, ...slotEntries, ...ruleEntries].filter((entry) => entry.name.length > 0).map((entry) => ({ key: entry.key, name: entry.name }));
          const { matched, unmatched } = matchCharacters(allEntries, characters);
          const idByStName = new Map(matched.map((entry) => [entry.name, entry.characterId]));
          const charPrompts = {};
          for (const entry of promptEntries) {
            const id = idByStName.get(entry.name);
            if (id)
              charPrompts[idKey(id)] = entry.value;
          }
          const charPrefixes = {};
          for (const entry of prefixEntries) {
            const id = idByStName.get(entry.name);
            if (id)
              charPrefixes[idKey(id)] = entry.value;
          }
          const activeCharSlot = {};
          for (const entry of slotEntries) {
            const id = idByStName.get(entry.name);
            if (id)
              activeCharSlot[idKey(id)] = entry.value;
          }
          const remap = (rule) => {
            const record = { ...rule };
            const scope = String(record.scope ?? "");
            if (scope === "char" || scope === "character") {
              const id = remapRuleCharacter(record, idByStName);
              if (!id) {
                record.scope = "character";
                record.charId = String(record.charId ?? "");
                record.orphan = true;
                return record;
              }
              record.charId = id;
              record.scope = "character";
              record.orphan = false;
            } else {
              record.scope = "global";
              record.charId = null;
              record.orphan = false;
            }
            return record;
          };
          const globals = globalSnapshot();
          const importedReplacements = (data.replacements ?? []).map(remap).filter((rule) => Boolean(rule));
          const importedFilters = (data.filters ?? []).map(remap).filter((rule) => Boolean(rule));
          const replacements = mergeRuleLists(settings.replacements, importedReplacements);
          const filters = mergeRuleLists(settings.filters, importedFilters);
          const patch = {
            presets: globals.presets,
            replacements,
            filters,
            repFolders: globals.repFolders,
            repCategories: globals.repCategories,
            folderCategories: globals.folderCategories,
            characterLibrary: globals.characterLibrary
          };
          if (Object.keys(charPrompts).length)
            patch.charPrompts = { ...settings.charPrompts, ...charPrompts };
          if (Object.keys(charPrefixes).length)
            patch.charPrefixes = { ...settings.charPrefixes, ...charPrefixes };
          if (Object.keys(activeCharSlot).length)
            patch.activeCharSlot = { ...settings.activeCharSlot, ...activeCharSlot };
          if (data.promptInjection)
            patch.promptInjection = data.promptInjection;
          if (typeof data.negativePrompt === "string")
            patch.negativePrompt = data.negativePrompt;
          if (typeof data.maxPerMessage === "number")
            patch.maxPerMessage = data.maxPerMessage;
          if (typeof data.autoClean === "boolean")
            patch.autoClean = data.autoClean;
          if (typeof data.autoFixPicFormat === "boolean")
            patch.autoFixPicFormat = data.autoFixPicFormat;
          if (data.standalone) {
            patch.standalone = {
              ...settings.standalone,
              contextSize: data.standalone.contextSize ?? settings.standalone.contextSize,
              imageCount: data.standalone.imageCount ?? settings.standalone.imageCount,
              slideshowSeconds: data.standalone.slideshowSeconds ?? settings.standalone.slideshowSeconds
            };
          }
          settings = deepMerge(settings, patch);
          await saveSettings();
          send({ type: "state", state: await buildState(lastChatId) }, userId);
          send({
            type: "st_import_result",
            requestId,
            ok: true,
            counts,
            matched: matched.map((entry) => ({ name: entry.name, characterName: entry.characterName })),
            unmatched,
            patch
          }, userId);
        } catch (err) {
          send({ type: "st_import_result", requestId, ok: false, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "raw_output_get") {
      const requestId = String(payload.requestId ?? "");
      try {
        const raw = await readOwnText(RAW_OUTPUT_FILE);
        if (!raw || !raw.trim()) {
          send({ type: "raw_output", requestId }, userId);
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          send({ type: "raw_output", requestId, error: "The saved output is not valid JSON." }, userId);
          return;
        }
        send({ type: "raw_output", requestId, output: parsed }, userId);
      } catch {
        send({ type: "raw_output", requestId }, userId);
      }
      return;
    }
    if (type === "raw_output_clear") {
      const requestId = String(payload.requestId ?? "");
      try {
        await deleteOwnFile(RAW_OUTPUT_FILE);
      } catch {}
      send({ type: "raw_output", requestId }, userId);
      return;
    }
    if (type === "ask_model") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      try {
        const messages = Array.isArray(p.messages) && p.messages.length ? p.messages : [
          ...p.system ? [{ role: "system", content: String(p.system) }] : [],
          ...p.user ? [{ role: "user", content: String(p.user) }] : []
        ];
        if (!messages.length)
          throw new Error("The AI editor sent an empty request.");
        const reply = await askDirectModel({ messages, maxTurns: p.maxTurns }, userId);
        send({ type: "model_reply", requestId, text: reply.text, turns: reply.turns }, userId);
      } catch (err) {
        send({ type: "model_reply", requestId, text: "", error: String(err?.message ?? err) }, userId);
      }
      return;
    }
    if (type === "planner_options") {
      const requestId = String(payload.requestId ?? "");
      await refreshPlannerOptions(userId);
      send({
        type: "planner_options_result",
        requestId,
        connections: plannerConnections,
        presets: plannerPresets,
        note: plannerPresetsNote || undefined
      }, userId);
      return;
    }
    if (type === "separate_generate") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      (async () => {
        try {
          const chatId = String(p.chatId ?? "");
          const chat = chatId ? await getChat(chatId, userId) : null;
          if (!chat)
            throw new Error("Chat not found");
          const picked = pickPromptPair(String(p.prompt ?? ""), engineContext(chatId, chat.character_id));
          const prompt = picked.prompt;
          if (!prompt)
            throw new Error("Empty prompt after processing");
          const image = await generateOne(prompt, chat, userId, picked.negative, {
            chatId,
            messageId: "",
            charId: chat.character_id
          });
          if (!image?.imageUrl)
            throw new Error("No image returned");
          send({ type: "separate_generated", requestId, url: image.imageUrl }, userId);
        } catch (err) {
          send({ type: "separate_generated", requestId, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "separate_plan") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      (async () => {
        try {
          const chatId = String(p.chatId ?? "");
          const messageId = String(p.messageId ?? "");
          const chat = chatId ? await getChat(chatId, userId) : null;
          if (!chat)
            throw new Error("Chat not found");
          const messages = await spindle.chat.getMessages(chatId, { includeExtra: true });
          const targetIndex = messages.findIndex((m) => m.id === messageId);
          if (targetIndex === -1)
            throw new Error("Message not found");
          const target = messages[targetIndex];
          const original = String(target.content ?? "");
          if (!original.trim())
            throw new Error("The target message is empty");
          const imageCount = Math.max(1, Math.floor(Number(p.imageCount) || 1));
          let slots = getSeparateSlots(original, imageCount);
          if (!slots.length) {
            slots = Array.from({ length: imageCount }, (_, i) => ({
              number: i + 1,
              marker: "",
              index: original.length + i
            }));
          }
          const contextSize = Math.max(0, Number(p.contextSize ?? settings.separate.contextSize ?? 1));
          const preceding = messages.slice(0, targetIndex).filter((m) => String(m.content ?? "").trim());
          const contextMessages = contextSize === 0 ? preceding : preceding.slice(-Math.max(0, contextSize - 1));
          const contextBlock = contextMessages.map((m, i) => `CONTEXT ONLY ${i + 1} (${m.is_user ? "user" : "character"}):
${m.content}`).join(`

---

`);
          const slotList = slots.map((slot) => slot.number).join(", ");
          const sceneScan = sceneTriggerSource(original, ...contextMessages.map((m) => m.content));
          const sceneText = await scenePromptText(chatId, sceneScan);
          const systemPrompt = "You are an image prompt planner. Return strict JSON only, with no Markdown or commentary. " + 'Output one object for each requested slot using this exact schema: [{"slot":1,"prompt":"visual description"}]. ' + "The prompt must describe the visual moment immediately before its slot in the target message. " + `Preserve chronological order. Never rewrite the story.

` + `Image-prompt guidance:
${settings.promptInjection.prompt}` + (sceneText ? `

${sceneText}` : "");
          const userPrompt = `Create prompts only for slots ${slotList}. Messages after TARGET MESSAGE are intentionally excluded.

` + `<context>
${contextBlock}
</context>

<TARGET_MESSAGE>
${original}
</TARGET_MESSAGE>`;
          const planned = await askPlanner({ system: systemPrompt, user: userPrompt, chatId, userId });
          const raw = planned.text;
          const plan = parseSeparatePromptPlan(raw, slots);
          if (!plan.length)
            throw new Error("The planner returned no valid slot prompts");
          await recordScenePrompts(chatId, plan.map((item) => item.prompt));
          reviewSceneLibrary(chatId, plan.map((item) => item.prompt), userId).catch((err) => log(`scene review failed: ${String(err?.message ?? err)}`));
          send({
            type: "separate_planned",
            requestId,
            plan,
            slots: slots.map((slot) => ({ number: slot.number, marker: slot.marker }))
          }, userId);
        } catch (err) {
          send({ type: "separate_planned", requestId, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "separate_apply") {
      const p = payload;
      const chatId = String(p.chatId ?? "");
      const messageId = String(p.messageId ?? "");
      (async () => {
        try {
          const messages = await spindle.chat.getMessages(chatId, { includeExtra: true });
          const target = messages.find((m) => m.id === messageId);
          if (!target)
            throw new Error("Message not found");
          let content = String(target.content ?? "");
          for (const image of p.images ?? []) {
            const html = `<img src="${image.url}" alt="Generated image ${image.slot}">`;
            if (image.marker && content.includes(image.marker)) {
              content = content.replace(image.marker, html);
            } else {
              content = `${content}

${html}`;
            }
          }
          await spindle.chat.updateMessage(chatId, messageId, { content });
          send({ type: "separate_applied", ok: true }, userId);
        } catch (err) {
          send({ type: "separate_applied", ok: false, error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "scene_get") {
      const chatId = String(payload.chatId ?? "");
      const library = chatId ? await readSceneLibrary(chatId) : null;
      send({
        type: "scene_state",
        chatId,
        entries: library?.entries ?? [],
        lastPrompts: library?.lastPrompts ?? [],
        manual: library?.manual ?? false
      }, userId);
      return;
    }
    if (type === "scene_save") {
      const p = payload;
      const chatId = String(p.chatId ?? "");
      if (chatId) {
        await writeSceneLibrary(chatId, {
          entries: p.entries ?? [],
          lastPrompts: Array.isArray(p.lastPrompts) ? p.lastPrompts : [],
          manual: p.manual === true
        });
      }
      if (chatId) {
        await refreshScenePanel(chatId);
      } else {
        send({ type: "scene_state", chatId, entries: [], lastPrompts: [], manual: false }, userId);
      }
      return;
    }
    if (type === "resolve_chat") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      const chatId = String(p.chatId ?? "");
      try {
        const chat = chatId ? await getChat(chatId, userId) : null;
        if (!chat) {
          send({ type: "chat_resolved", requestId, characterId: null, charName: null, charAvatar: null }, userId);
          return;
        }
        const character = chat.character_id ? await spindle.characters.get(chat.character_id, userFor(userId)).catch(() => null) : null;
        const record = character;
        const avatar = typeof record?.avatar_path === "string" && record.avatar_path || typeof record?.avatar === "string" && record.avatar || null;
        send({
          type: "chat_resolved",
          requestId,
          characterId: chat.character_id ?? null,
          charName: record?.name ?? null,
          charAvatar: avatar
        }, userId);
      } catch (err) {
        send({
          type: "chat_resolved",
          requestId,
          characterId: null,
          charName: null,
          charAvatar: null,
          error: String(err?.message ?? err)
        }, userId);
      }
      return;
    }
    if (type === "standalone_plan") {
      const p = payload;
      const requestId = String(p.requestId ?? "");
      (async () => {
        try {
          const chatId = String(p.chatId ?? "");
          const chat = chatId ? await getChat(chatId, userId) : null;
          if (!chat)
            throw new Error("Chat not found");
          const messages = await spindle.chat.getMessages(chatId, { includeExtra: false });
          const character = await spindle.characters.get(chat.character_id, userFor(userId)).catch(() => null);
          const card = character;
          const context = buildStandaloneContext({
            messages: messages.map((m) => ({ content: String(m.content ?? ""), is_user: m.is_user })),
            contextSize: settings.standalone.contextSize,
            characterCard: card ? {
              name: card.name ?? null,
              description: card.description ?? null,
              personality: card.personality ?? null,
              scenario: card.scenario ?? null,
              system_prompt: card.system_prompt ?? null,
              first_mes: card.first_mes ?? null
            } : null,
            includeCharacterCard: settings.standalone.includeCharacterCard,
            includeFirstMessage: settings.standalone.includeFirstMessage
          });
          const count = clampImageCount(settings.standalone.imageCount);
          const sceneScan = sceneTriggerSource(...messages.map((message) => message.content));
          const sceneText = await scenePromptText(chatId, sceneScan);
          const system = buildStandaloneSystemPrompt(buildInjectionText(chat.character_id, sceneText), settings, count);
          const user = buildStandaloneUserPrompt(String(p.request ?? ""), context, count, Boolean(p.auto));
          send({ type: "standalone_progress", requestId, phase: "planning", done: 0, total: count }, userId);
          const planned = await askPlanner({ system, user, chatId, userId });
          const text = planned.text;
          send({ type: "standalone_planned", requestId, text }, userId);
        } catch (err) {
          send({ type: "standalone_planned", requestId, text: "", error: String(err?.message ?? err) }, userId);
        }
      })();
      return;
    }
    if (type === "gallery_get") {
      const chatId = payload.chatId ?? null;
      const chat = chatId ? await getChat(chatId, userId) : null;
      send({ type: "gallery", chatId, entries: readGallery(chat) }, userId);
      return;
    }
    if (type === "gallery_add") {
      const p = payload;
      if (p.chatId && p.url)
        await recordImage(p.chatId, p.messageId ?? "", p.url, p.prompt ?? "", null);
      const chat = p.chatId ? await getChat(p.chatId, userId) : null;
      send({ type: "gallery", chatId: p.chatId ?? null, entries: readGallery(chat) }, userId);
      return;
    }
    if (type === "gallery_remove") {
      const p = payload;
      if (p.chatId && p.id) {
        await enqueueGalleryWrite(p.chatId, async () => {
          const chat = await getChat(p.chatId, userId);
          if (chat)
            await spindle.chats.update(p.chatId, { metadata: withGallery(chat, removeEntry(readGallery(chat), p.id)) }, userFor(userId) ?? undefined);
        });
      }
      const chat = p.chatId ? await getChat(p.chatId, userId) : null;
      send({ type: "gallery", chatId: p.chatId ?? null, entries: readGallery(chat) }, userId);
      return;
    }
    if (type === "gallery_clear") {
      const chatId = payload.chatId ?? "";
      if (chatId)
        await writeGallery(chatId, []);
      send({ type: "gallery", chatId: chatId || null, entries: [] }, userId);
      return;
    }
    if (type === "run_message" || type === "rescan") {
      const requestId = String(payload.requestId ?? "");
      const chatId = String(payload.chatId ?? "");
      if (!chatId)
        return;
      try {
        if (type === "run_message") {
          const messageId = String(payload.messageId ?? "");
          const persist = payload.persist !== false;
          const result = await processMessage(chatId, messageId, persist, userId);
          send({ type: "run_result", requestId, generated: result.generated, failed: result.failed, error: result.error }, userId);
          return;
        }
        const count = Math.max(1, Number(payload.count) || 1);
        const persist = payload.persist !== false;
        const messages = await spindle.chat.getMessages(chatId, { tail: count * 2, includeExtra: true });
        const targets = messages.filter((m) => !m.is_user).slice(-count);
        let generated = 0;
        let failed = 0;
        for (const message of targets) {
          const result = await processMessage(chatId, message.id, persist, userId);
          generated += result.generated;
          failed += result.failed;
        }
        send({ type: "run_result", requestId, generated, failed }, userId);
      } catch (err) {
        send({ type: "run_result", requestId, generated: 0, failed: 0, error: String(err?.message ?? err) }, userId);
      }
    }
  } catch (err) {
    log(`frontend message ${type} failed: ${String(err?.message ?? err)}`);
  }
});
spindle.registerMacro?.({
  name: "ikarus_image_prompt",
  category: "extension:ikarus_auto_image",
  description: "Image-generation instructions for the current chat",
  returnType: "string",
  volatile: true,
  handler: ""
});
await loadSettings();
log(`ready (insert=${settings.insertType}, position=${settings.promptInjection.position})`);
