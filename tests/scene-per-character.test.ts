/**
 * The scene library is per CHARACTER, not a global switch.
 *
 * The entries always lived in the chat's metadata, but "on" was one global
 * flag: turning it on for Naruto turned it on for One Piece, and the only way
 * to keep them apart was remembering to flip it on every chat change. The
 * switch is now a per-card map (`charSceneEnabled`) like the per-card prefixes
 * and prompt slots, the backend gates on the chat's character, and the library
 * card lives on the Character tab.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '../src/settings'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')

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

// ---- 1. the setting exists, defaults empty --------------------------------
check('charSceneEnabled exists on Settings', 'charSceneEnabled' in DEFAULT_SETTINGS)
check('it defaults to an empty map', Object.keys(DEFAULT_SETTINGS.charSceneEnabled).length === 0)

// ---- 2. the backend decides "on" by the chat's character ------------------
const sceneEnabled = backend.slice(
  backend.indexOf('async function sceneCardId('),
  backend.indexOf('async function harvestScene('),
)
check('sceneCardId resolves the chat card', /async function sceneCardId\(chatId: string\)/.test(backend))
check('sceneEnabled consults the per-card map', /perCardLookup\(settings\.charSceneEnabled, characterId\)/.test(sceneEnabled))
check('a stored false sticks', /return perCardLookup\(settings\.charSceneEnabled, characterId\) === true/.test(sceneEnabled))
check('the retired global flag is never consulted', !/sceneLibrary\.enabled/.test(sceneEnabled))
check('a card with no entry is OFF (clean start)', /async function sceneEnabled\(chatId: string\): Promise<boolean> \{\s*const characterId = await sceneCardId\(chatId\)\s*return perCardLookup\(settings\.charSceneEnabled, characterId\) === true\s*\}/.test(backend))
check('the old global-only gate is gone', !/async function sceneEnabled\(chatId: string\): Promise<boolean> \{\s*const library = await readSceneLibrary\(chatId\)\s*if \(!library\) return settings\.sceneLibrary\.enabled/.test(backend))

// every gate goes through sceneEnabled, not the global flag directly
const gates = backend.match(/sceneEnabled\(/g) ?? []
check('all library gates still call sceneEnabled', gates.length >= 4, String(gates.length))
check(
  'the review is still gated per chat',
  /async function reviewSceneLibrary\(chatId: string, prompts: string\[\], owner: string\): Promise<void> \{\s*if \(!settings\.sceneLibrary\.review\) return\s*if \(!\(await sceneEnabled\(chatId\)\)\) return/.test(backend),
)

// ---- 3. the panel switch is on the Character tab, stored per card ---------
check('renderCharacters shows the scene library', /wrap\.appendChild\(renderSceneLibrary\(\)\)/.test(frontend))
check('the Global tab no longer has the library switch', !/Enable scene library/.test(frontend))
check('the per-card toggle writes charSceneEnabled', /save\(\{ charSceneEnabled: perCardPatch\(s\(\)\.charSceneEnabled, v\) \}\)/.test(frontend))
check('the card reads the value by the card keys', /pickByKeys\(s\(\)\.charSceneEnabled, keys\)/.test(frontend))
check('the card has no legacy global fallback any more', !/pickByKeys\(s\(\)\.charSceneEnabled, keys\)[^\n]*sceneLibrary\.enabled/.test(frontend))
check('the card explains it is saved per character', /Saved per character/.test(frontend))

// ---- 4. switching chats reloads that chat's library -----------------------
const switchBlock = frontend.slice(frontend.indexOf("ctx.events.on('CHAT_SWITCHED'"), frontend.indexOf('render()\n  void prime()'))
check('a chat switch clears the previous chat\'s entries', /state\.gallery = \[\]/.test(switchBlock) && /sceneEntries = \[\]/.test(switchBlock))
check('a chat switch asks for the new chat\'s library', /scene_get/.test(switchBlock))
const watchBlock = frontend.slice(frontend.indexOf('function watchActiveChat('), frontend.indexOf('let chatWatchCleanup'))
check('the chat watcher also reloads the library', /sceneEntries = \[\]/.test(watchBlock) && /scene_get/.test(watchBlock))

// ---- 5. the lock is per chat now (stored in the chat metadata) ------------
check('the lock mirrors the chat metadata flag', /let sceneManual = false/.test(frontend) && /sceneManual = msg\.manual === true/.test(frontend))
check('persistScene sends the chat lock, not the global one', /manual: sceneManual,/.test(frontend))

// ---- 6. what the user runs -----------------------------------------------
const manifest = JSON.parse(readFileSync(join(REPO, 'spindle.json'), 'utf8')) as { version: string }
check('the manifest version is past 2.8.1', manifest.version !== '2.8.1', manifest.version)
let shipped = false
try {
  const builtFront = readFileSync(join(REPO, 'dist', 'frontend.js'), 'utf8')
  const builtBack = readFileSync(join(REPO, 'dist', 'backend.js'), 'utf8')
  shipped = /charSceneEnabled/.test(builtFront) && /charSceneEnabled/.test(builtBack)
} catch {
  shipped = false
}
check('the shipped bundles contain the per-character gate', shipped, shipped ? '' : 'run bun run build')

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log(`\nall ${passed} scene-per-character checks passed`)
