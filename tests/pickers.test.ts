/**
 * Every backend choice must be a picker, not a typing exercise.
 *
 * The complaint was concrete: the checkpoint, sampler, scheduler, VAE and text
 * encoder were free-text boxes even though the backend already publishes those
 * lists, so a typo was the only way to get it wrong. These checks pin the rule
 * for the whole direct-backend surface:
 *
 *  - the catalog is fetched automatically when the direct card is shown
 *  - model / VAE / text encoder / sampler / scheduler render as <select>
 *  - each select keeps a saved value the server no longer lists, rather than
 *    silently dropping it on the next save
 *  - a free-text fallback survives only for providers that cannot enumerate
 *
 * Text encoders and VAEs are checked separately on purpose: Forge Neo keeps both
 * in `forge_additional_modules`, so a single shared field silently lost one.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')
const direct = readFileSync(join(REPO, 'src', 'direct.ts'), 'utf8')

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1
    console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ---- 1. the catalog actually exists to populate from --------------------
{
  check('the backend enumerates checkpoints', /\/sd-models/.test(direct))
  check('the backend enumerates samplers', /\['samplers', '\/samplers'/.test(direct))
  check('the backend enumerates schedulers', /\['schedulers', '\/schedulers'/.test(direct))
  check('the backend enumerates VAEs and text encoders', /modulesFromOptions/.test(direct))
  check('text encoders are separated from VAEs', /textEncoders\.push/.test(direct) && /vaes\.push/.test(direct))
}

// ---- 2. it loads itself -------------------------------------------------
{
  // The catalog is keyed by kind|url now: reading it once per session showed
  // A1111 lists to a ComfyUI preset and never re-read after switching provider.
  check('there is a kind|url catalog guard', /catalogKey/.test(frontend) && /catalogLoading/.test(frontend) && /const key = `\$\{kind\}\|\$\{url\}`/.test(frontend))
  check(
    'the direct card requests the catalog when opened',
    /if \(direct\.enabled\) ensureCatalog\(/.test(frontend) && /type: 'direct_catalog'/.test(frontend),
  )
  check('the request tells the backend which kind of server it is', /kind: kind,/.test(frontend) || /kind,\s*\n/.test(frontend))
  check('the result clears the in-flight flag', /catalogLoading = false/.test(frontend))
  check('a failed read stays retryable', /catalogKey = ''/.test(frontend))
}

// ---- 3. model, VAE and text encoder are pickers -------------------------
{
  check('checkpoint is a select', /const modelSelect = el\('select'/.test(frontend))
  check('checkpoint options use the settable value', /optionFor\(model\.value,/.test(frontend))
  check('VAE is a select', /const vaeSelect = el\('select'/.test(frontend))
  check('text encoder has its own select', /const teSelect = el\('select'/.test(frontend))
  check('text encoder is rendered as a field', /body\.appendChild\(field\('Text encoder', teSelect/.test(frontend))
  check('the text encoder field no longer shows only a summary line', !/field\('Text encoder \/ modules', moduleList/.test(frontend))
}

// ---- 4. sampler and scheduler are pickers ------------------------------
{
  check('sampler is a select', /const samplerSelect = el\('select'/.test(frontend))
  check('scheduler is a select', /const schedulerSelect = el\('select'/.test(frontend))
  check('samplers are rebuilt from the catalog', /function fillSamplers\(\)/.test(frontend))
  check('fillSamplers pulls catalog samplers', /\[samplerSelect, catalog\.samplers/.test(frontend))
  check('fillSamplers pulls catalog schedulers', /\[schedulerSelect, catalog\.schedulers/.test(frontend))
}

// ---- 5. a stale value is never silently lost ---------------------------
{
  check('checkpoint keeps an unlisted value selectable', /not listed by this provider|\(not listed\)/.test(frontend))
  check('VAE keeps an unlisted value selectable', /shortPath\(edit\.vae\)\} \(not listed\)/.test(frontend))
  check('text encoder keeps an unlisted value selectable', /shortPath\(path\)\} \(not listed\)/.test(frontend))
  check(
    'sampler/scheduler keep an unlisted value selectable',
    /\$\{current\} \(not listed\)/.test(frontend),
  )
}

// ---- 6. image model override is a picker too ---------------------------
{
  check('the backend enumerates image-connection models', /getModels/.test(backend))
  check('the connection carries a models field', /models: \[\] as string\[\]/.test(backend))
  check('the state type allows models', /model: string; models\?: string\[\]/.test(settings))
  check('the panel finds models for the chosen connection', /chosenImage\?\.models\?\.length/.test(frontend))
  check('the image model renders as a select', /const modelPick = el\('select'/.test(frontend))
  check('the image model select writes imageModel', /save\(\{ imageModel: modelPick\.value \}\)/.test(frontend))
  check(
    'free text survives only when the provider lists nothing',
    /imageModels\.length[\s\S]{0,1600}?else \{[\s\S]{0,600}?textInput\(s\(\)\.imageModel/.test(frontend),
  )
}

// ---- 7. no bare "type the model name" prompt left ----------------------
{
  check('the old "Model override" label is gone', !/field\('Model override'/.test(frontend))
  check(
    'the old exact-name hint is demoted to an escape hatch',
    /Model \(exact id\)/.test(frontend) && /Only needed when the list above is out of date/.test(frontend),
  )
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
