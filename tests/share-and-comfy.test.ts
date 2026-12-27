/**
 * Shared-build guarantees (2026-12-27).
 *
 * Pinned here:
 *  - the ComfyUI provider: %token% filling rules (whole-value numbers, inline
 *    interpolation, bare tokens), prompt/negative node overrides, editor-format
 *    workflows rejected, and the workflow passed to /prompt as-is;
 *  - the gallery tab carries the Auto switch (same setting as the studio);
 *  - no personal SillyTavern data ships in the bundle (st-data is empty; the
 *    snapshot lives in the user's own storage as st-snapshot.json);
 *  - an empty snapshot never overwrites presets through st_import;
 *  - the default prompt template names both macros.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8')

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1
    console.log(`ok   ${name}${detail ? ` â€” ${detail}` : ''}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${detail ? ` â€” ${detail}` : ''}`)
  }
}

const frontend = read('src/frontend.ts')
const sidebar = read('src/sidebar-gallery.ts')
const backend = read('src/backend.ts')
const stAuto = read('src/st-autoimport.ts')
const stData = read('src/st-data.ts')
const settings = read('src/settings.ts')

// ---------------------------------------------------------------- ComfyUI ---
{
  const { comfyValues, prepareWorkflow, fillWorkflowJson, placeholderTable, imagesFromHistory, historyStatus, comfyErrorText } =
    await import('../src/comfy')
  const preset = {
    id: 'c1', name: 'comfy', apiUrl: 'http://127.0.0.1:8188', kind: 'comfy', model: 'ckpt.safetensors', forgePreset: '', vae: '',
    modules: [], width: 832, height: 1216, steps: 20, cfg: 5, dcfg: 0, sampler: 'euler', scheduler: 'simple', clipSkip: 1,
    positiveHead: '', negativeHead: '', negative: '', options: {}, workflow: '',
  }
  const values = comfyValues({ preset: preset as never, prompt: 'p, "quoted"', negative: 'n, bad', width: 0, height: 0, seed: 99 })
  check('comfy: size falls back to preset when input is 0', values.width === 832 && values.height === 1216)
  const table = placeholderTable(values)
  check('comfy: positive is an alias of prompt', table.positive === table.prompt && table.prompt === values.prompt)
  check('comfy: seed is the one we passed', table.seed === 99)

  const wf = JSON.stringify({
    '3': { class_type: 'KSampler', inputs: { seed: '%seed%', steps: '%steps%', cfg: '%cfg%', sampler_name: '%sampler%', scheduler: '%scheduler%' } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'worst, %negative%' } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: '%width%', height: '%height%' } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '%model%' } },
    '8': { class_type: 'LoraLoader', inputs: { lora_name: 'fixed.safetensors', strength_model: 1 } },
  })
  const out = prepareWorkflow({ ...preset, workflow: wf } as never, values)
  const w = out.workflow as Record<string, { inputs: Record<string, unknown> }>
  check('comfy: workflow parses', Boolean(out.workflow) && !out.error, out.error ?? '')
  check('comfy: number tokens are numbers', w['3'].inputs.steps === 20 && w['3'].inputs.cfg === 5 && w['3'].inputs.seed === 99)
  check('comfy: prompt is a string with quotes intact', w['6'].inputs.text === 'p, "quoted"')
  check('comfy: inline negative token is interpolated', w['7'].inputs.text === 'worst, n, bad')
  check('comfy: width/height tokens', w['5'].inputs.width === 832 && w['5'].inputs.height === 1216)
  check('comfy: model token', w['4'].inputs.ckpt_name === 'ckpt.safetensors')
  check('comfy: untouched inputs are identical', w['8'].inputs.lora_name === 'fixed.safetensors' && w['8'].inputs.strength_model === 1)

  const bare = prepareWorkflow({ ...preset, workflow: '{"1":{"class_type":"X","inputs":{"cfg":%cfg%,"steps":"%steps%"}}}' } as never, values)
  check('comfy: bare token outside quotes is filled', (bare.workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.cfg === 5)

  const withVars = { ...preset, vars: { clip: 'qwen_3_06b_base.safetensors' } }
  const customValues = comfyValues({ preset: withVars as never, prompt: 'p, "quoted"', negative: 'n, bad', width: 0, height: 0, seed: 99 })
  const custom = prepareWorkflow({ ...withVars, workflow: '{"6":{"inputs":{"text":"%prompt%","clip_name":"%clip%"}}}' } as never, customValues)
  check('comfy: custom token filled from vars', (custom.workflow as Record<string, { inputs: Record<string, unknown> }>)['6'].inputs.clip_name === 'qwen_3_06b_base.safetensors')
  const unfilled = prepareWorkflow({ ...preset, workflow: '{"6":{"inputs":{"text":"%prompt% %missing%"}}}' } as never, values)
  check('comfy: unfilled custom token is listed and left in place', unfilled.unknownTokens.join(',') === 'missing' && (unfilled.workflow as Record<string, { inputs: Record<string, unknown> }>)['6'].inputs.text === 'p, "quoted" %missing%')

  const editor = prepareWorkflow({ ...preset, workflow: '{"nodes":[{"id":1}],"links":[]}' } as never, values)
  check('comfy: editor workflow is rejected', /API format/.test(editor.error ?? ''))
  check('comfy: empty workflow is rejected', Boolean(prepareWorkflow({ ...preset, workflow: '  ' } as never, values).error))
  check('comfy: unknown token reported', prepareWorkflow({ ...preset, workflow: '{"1":{"inputs":{"text":"%prompt% %weird%"}}}' } as never, values).unknownTokens.join(',') === 'weird')
  check('comfy: unknown token left alone', fillWorkflowJson('{"a":"%nope%","b":"%steps%"}', { steps: 5 }) === '{"a":"%nope%","b":5}')

  check('comfy: saved outputs beat previews', imagesFromHistory({ outputs: { '1': { images: [{ filename: 'p.png', type: 'temp' }] }, '2': { images: [{ filename: 'o.png', subfolder: 'x', type: 'output' }] } } })[0].filename === 'o.png')
  check('comfy: success status', historyStatus({ status: { status_str: 'success', completed: true } })?.status === 'success')
  check('comfy: error status names the node', /KSampler/.test(historyStatus({ status: { status_str: 'error', messages: [['execution_error', { node_type: 'KSampler', exception_message: 'oom' }]] } })?.message ?? ''))
  check('comfy: running history has no terminal status', historyStatus({}) === null)
  check('comfy: error body is readable', /bad prompt/.test(comfyErrorText({ error: { type: 'invalid_prompt', message: 'bad prompt' }, node_errors: { '3': { errors: [{ message: 'value_not_in_list', details: 'ckpt' }] } } })))

  const direct = read('src/direct.ts')
  check('comfy: direct.ts routes kind=comfy to generateComfy', /preset\.kind === 'comfy'[\s\S]{0,600}?generateComfy\(/.test(direct))
  check('comfy: provider option in the UI', /'comfy', 'ComfyUI'/.test(frontend) && /'fakeforgeneo', 'FakeForgNeo \(testing provider\)'/.test(frontend))
  check('comfy: the VAE picker is back as a real field', /field\('VAE', comfyPick\(catalog\.vaes, edit\.vae/.test(frontend))
  check('comfy: clip-skip and dcfg stay gone from the ComfyUI card', !/Edit\.dcfg|hasOwnProperty\('dcfg'\)/.test(frontend) && !/'dcfg',\n\s*'clipSkip'/.test(read('src/comfy.ts')))
  check('comfy: the Name field is labelled plainly', /nameInput\.placeholder = 'Name for the preset'/.test(frontend) && !/e\.g\. "Anima portrait"/.test(frontend))
  check('comfy: workflow textarea in the UI', /Workflow \(API format\)/.test(frontend))
  check('comfy: backend counts a comfy preset', /direct_test[\s\S]{0,900}?preset\.kind === 'comfy'/.test(backend))
  check('comfy: test pings /system_stats', /\/system_stats/.test(backend))
}

// ------------------------------------------------------------- gallery Auto ---
{
  check('gallery: sidebar accepts getAuto/setAuto', /getAuto\?: \(\) => boolean/.test(sidebar) && /setAuto\?: \(value: boolean\) => void/.test(sidebar))
  check('gallery: sidebar renders an Auto checkbox in the header', /iasg-auto/.test(sidebar) && /Auto/.test(sidebar))
  check('gallery: checkbox change calls setAuto', /autoBox\.addEventListener\('change'[\s\S]{0,120}?deps\.setAuto\?\.\(autoBox\.checked\)/.test(sidebar))
  check('gallery: repaint syncs the checkbox from settings', /if \(autoBox\.checked !== autoOn\) autoBox\.checked = autoOn/.test(sidebar))
  check('gallery: frontend wires it to standalone.autoGenerate', /getAuto: \(\) => Boolean\(s\(\)\.standalone\?\.autoGenerate\)/.test(frontend) && /setAuto: \(value\) => \{[\s\S]{0,200}?autoGenerate: Boolean\(value\)/.test(frontend))
  check('gallery: CSS for the Auto switch exists', /\.iasg-auto \{/.test(frontend))
}

// ------------------------------------------------------------ privacy rules ---
{
  check('privacy: bundled ST snapshot is empty', /export const ST_DATA = \{\}/.test(stData))
  check('privacy: bundled ST snapshot has no data literals', !/replacements"\s*:\s*\[/.test(stData))
  check('privacy: snapshot file name is st-snapshot.json', /ST_SNAPSHOT_FILE = 'st-snapshot\.json'/.test(stAuto))
  check('privacy: backend reads the snapshot from storage', /(spindle\.storage\.getJson<StAutoImageData>|readOwnJson<StAutoImageData>)\(ST_SNAPSHOT_FILE/.test(backend))
  check('privacy: empty snapshot is refused before overwriting settings', /total === 0[\s\S]{0,400}?No SillyTavern snapshot found/.test(backend))
  check('privacy: no personal prompt text in the frontend source', !/CREATIVE DIRECTOR with a camera[\s\S]{0,3000}?ANIMA 3\.8B/.test(frontend))
  check('default prompt: creative director template', /You are a CREATIVE DIRECTOR with a camera/.test(settings))
  check('default prompt: names {CharacterPersonalised-prompt}', /DEFAULT_PROMPT = `[\s\S]*?\{CharacterPersonalised-prompt\}[\s\S]*?`/.test(settings))
  check('default prompt: names {SceneCharacterLibrary}', /DEFAULT_PROMPT = `[\s\S]*?\{SceneCharacterLibrary\}[\s\S]*?`/.test(settings))
}

// ------------------------------------------------------------------- README ---
{
  const readme = read('README.md')
  check('README: documents the optional direct backends', /### Direct Backends \(optional\)/.test(readme) && /Forge Neo \/ A1111/.test(readme) && /ComfyUI/.test(readme) && /FakeForgNeo\*\* - a testing provider/.test(readme))
  check('README: says a workflow that uses none of the tokens is sent as written', /sent as you wrote it/.test(readme))
  check('README: replacements are described as text replacements, not just tags', /Replacements are \*\*text replacements\*\*/.test(readme) && /Text Replacements/.test(readme) && !/Tag Replacements/.test(readme))
  check('README: explains child rules and trigger groups', /Child rules/.test(readme) && /Trigger groups/.test(readme) && /`CHILD` mode/.test(readme) && /Erza/.test(readme))
  check('README: describes the filters (global and per character, remove/append/replace)', /### Filters/.test(readme) && /remove\*\*, \*\*append\*\* or \*\*replace\*\*/.test(readme) && /global or per character, like replacements/.test(readme))
  check('README: describes the three fields (tags, caption, krea 2)', /Three fields/.test(readme) && /Illustrious/.test(readme) && /Anima recommended/.test(readme) && /Krea 2/.test(readme) && /natural language/.test(readme))
  check('README: keeps the direct backends short, no deep ComfyUI tutorial', !/<table|%clip_skip%|%denoise%|Read backend\*\\* fills|Anima template/i.test(readme))
  check('README: no ComfyUI dev-mode tutorial', !/Dev mode/i.test(readme) && !/Save \(API Format\)/i.test(readme))
  check('README: documents the placeholders', /%prompt%/.test(readme) && /%negative%/.test(readme) && /%seed%/.test(readme))
  check('README: documents the gallery Auto switch', /Auto checkbox/.test(readme))
  check('README: no Building section (the extension is auto-installed)', !/##+ Building|bun install|bun run build/i.test(readme))
  check('README: describes the three generation modes and the viewer placements', /Three Generation Modes/.test(readme) && /Together/.test(readme) && /Separate/.test(readme) && /Standalone/.test(readme) && /floating viewer/.test(readme) && /gallery tab in the sidebar/.test(readme))
  check('README: opens as its own extension, not as a port', !/^.*port of/i.test(readme.split('\n').slice(0, 6).join('\n')) && /A \*\*Lumiverse extension\*\*/.test(readme))
  check('README: the intro leads with text replacement, prompt building and filter/character management', /text replacement, prompt building automation, and filter \/ character management/.test(readme.split('## Features')[0]) && /plain inline auto image generator/.test(readme.split('## Features')[0]))
  check('README: one short SillyTavern side note', (readme.match(/SillyTavern/g) ?? []).length <= 2 && /SillyTavern data port/.test(readme))
  check('README: the Lumiverse repo is its own name', /IkarusV\/IkarusAutoImageLumiverse/.test(readme))
  check('README: no em dashes', !/[\u2014\u2013]/.test(readme))
  const manifest = JSON.parse(read('spindle.json'))
  check('manifest: only the author as author', manifest.author === 'IkarusV')
  check('manifest: github points at the Lumiverse repo', manifest.github === 'https://github.com/IkarusV/IkarusAutoImageLumiverse')
  check('manifest: description has no mojibake', !/[Ãƒ\u00c3]/.test(String(manifest.description)))
}

// ----------------------------------------------------- ComfyUI live catalog ---
{
  const { placeholderTable, comfyValues, prepareWorkflow } = await import('../src/comfy')
  const preset = { id: 'c', name: 'c', apiUrl: 'http://x', kind: 'comfy', model: 'm.safetensors', forgePreset: '', vae: 'v.safetensors', modules: [], width: 832, height: 1216, steps: 8, cfg: 4, dcfg: 0, sampler: 'euler', scheduler: 'simple', clipSkip: 1, positiveHead: '', negativeHead: '', negative: '', options: {}, vars: { clip: 'qwen_3_06b_base.safetensors' }, workflow: '' }
  const values = comfyValues({ preset: preset as never, prompt: 'p', negative: 'n', width: 832, height: 1216, seed: 5 })
  const table = placeholderTable(values)
  check('comfy: ST spelling %negative_prompt% resolves', table.negative_prompt === 'n')
  check('comfy: ST spelling %scale% resolves to cfg', table.scale === 4)
  check('comfy: a custom var (clip) resolves from vars', table.clip === 'qwen_3_06b_base.safetensors')
  check('comfy: removed built-ins are no longer in the table', ['dcfg', 'clipSkip', 'clipskip', 'clip_skip', 'denoise'].every((k) => !(k in table)))
  check('comfy: %vae% is a built-in again', table.vae === 'v.safetensors')
  const wf = JSON.stringify({ '1': { class_type: 'KSampler', inputs: { cfg: '%scale%', steps: '%steps%', seed: '%seed%', sampler_name: '%sampler%', scheduler: '%scheduler%', denoise: 1 } }, '2': { class_type: 'CLIPLoader', inputs: { clip_name: '%clip%' } } })
  const p = prepareWorkflow({ ...preset, workflow: wf } as never, values)
  check('comfy: the ST-style workflow fills', p.unknownTokens.length === 0 && (p.workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.cfg === 4 && (p.workflow as Record<string, { inputs: Record<string, unknown> }>)['2'].inputs.clip_name === 'qwen_3_06b_base.safetensors')
  const comfySrc = read('src/comfy.ts')
  check('comfy: readComfyCatalog exists and reads /object_info nodes', /export async function readComfyCatalog/.test(comfySrc) && /object_info\/\$\{name\}/.test(comfySrc))
  check('comfy: catalog lists checkpoints, unets, clips, vaes, samplers, schedulers, loras', /checkpoints: choiceList\(nodes\.CheckpointLoaderSimple, 'ckpt_name'\)/.test(comfySrc) && /unets: choiceList\(nodes\.UNETLoader, 'unet_name'\)/.test(comfySrc) && /loras: choiceList\(nodes\.LoraLoader, 'lora_name'\)/.test(comfySrc))
  check('comfy: backend uses the real Comfy catalog', /const comfy = await readComfyCatalog\(url\.trim\(\)\)/.test(backend))
  check('comfy: UI has the two templates, named plainly', /button\('Checkpoint template'/.test(frontend) && /button\('Anima template'/.test(frontend) && !/Anima template \(UNET/.test(frontend))
  check('comfy: built-in chips come from BUILTIN_TOKENS', /for \(const name of BUILTIN_TOKENS\)/.test(frontend))
  check('comfy: built-in tokens are only the ones the preset has a field for', /'prompt', 'negative', 'width', 'height', 'rotation', 'steps', 'cfg',\n\s*'sampler', 'scheduler', 'model', 'vae', 'seed',/.test(read('src/comfy.ts')))
  check('comfy: the Anima template pre-fills %clip% and the VAE field', /Anima template'[\s\S]{0,400}?edit\.vars = \{ clip: 'qwen_3_06b_base\.safetensors'[\s\S]{0,160}?if \(!edit\.vae\) edit\.vae = 'qwen_image_vae\.safetensors'/.test(frontend))
  check('comfy: a custom token dialog offers Set, Delete and Cancel', /function askTokenValue/.test(frontend) && /button\('Delete', \(\) => done\(\{ remove: true \}\), 'danger'\)/.test(frontend) && /if \(allowDelete\) foot\.appendChild/.test(frontend))
  check('comfy: deleting a custom token removes its var', /if \(answer\.remove\) \{[\s\S]{0,120}?delete next\[name\][\s\S]{0,80}?edit\.vars = next/.test(frontend))
  check('comfy: a custom token field is gone from the card (no CLIP field)', !/CLIP \/ text encoder/.test(frontend) && !/token %clip%/.test(frontend))
  check('comfy: prompt node fields are gone', !/Positive prompt node/.test(frontend) && !/Negative prompt node/.test(frontend))
  check('comfy: no dev-mode tutorial in the card', !/Dev mode/.test(frontend) && !/Save \(API Format\)/.test(frontend))
}

// ------------------------------------------- direct preset draft survives renders ---
{
  // Bug: picking "ComfyUI" in the Provider select repainted the card and the
  // draft was rebuilt from the stored preset (Forge Neo), so the select jumped
  // straight back. The editor now writes into a persistent draft.
  check('draft: a persistent directDraft exists', /let directDraft: DirectPreset \| null = null/.test(frontend))
  check('draft: edit is the persistent draft, not active ?? blank', /const edit = directDraft/.test(frontend) && !/const edit = active \?\? blankDirectPreset\(\)/.test(frontend))
  check('draft: re-copied only when the stored preset changes', /if \(!directDraft \|\| directDraftSource !== storedJson/.test(frontend))
  check('draft: Save clears the draft so the stored preset becomes the source', /directDraft = null[\s\S]{0,80}directDraftSource = ''/.test(frontend))
  check('draft: the provider change writes the draft before repainting', /edit\.kind = providerSelect\.value as DirectPreset\['kind'\][\s\S]{0,400}?render\(\)/.test(frontend))
  check('catalog: keyed by kind|url so switching provider re-reads', /const key = `\$\{kind\}\|\$\{url\}`/.test(frontend) && /type: 'direct_catalog'[\s\S]{0,200}?kind,/.test(frontend))
  check('catalog: a stale answer is ignored', /msg\.requestId !== catalogRequestKey\) return/.test(frontend))
  check('catalog: a failed read is retryable', /catalogError = ''/.test(frontend))
  check('catalog: the comfy read does not overwrite the A1111 browseUrl', !/const comfy = await readComfyCatalog\(url\.trim\(\)\)[\s\S]{0,80}?settings\.direct\.browseUrl/.test(backend))
  check('comfy: test message treats no-placeholder workflows as fine', /No placeholders used, the workflow is sent as-is/.test(backend))
  check('comfy: test message lists unfilled custom tokens', /No value yet for:/.test(backend))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
