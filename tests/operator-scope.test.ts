/**
 * Operator-scope safety.
 *
 * A GitHub install is operator-scoped: the host does not know which account
 * called, and every per-user API that arrives without an explicit `userId`
 * rejects with "userId is required for operator-scoped extensions". Because the
 * worker runtime only catches synchronous throws in event handlers, that
 * rejection escaped and killed the whole process (the panel showed
 * "Runtime exited (code=1)") the second the extension was enabled.
 *
 * These checks pin the three things that stop it:
 *  1. per-user host calls receive a user id (never a bare `spindle.chats.get(chatId)`)
 *  2. settings/snapshot/raw output are read and written from the user's own storage
 *  3. the handlers that used to crash cannot reject unhandled any more
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')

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

// ---- 1. per-user calls carry a user id ----------------------------------
{
  const bareChatsGet = backend.match(/spindle\.chats\.get\(chatId\)/g) ?? []
  check('no per-user chat read is made without a userId', bareChatsGet.length === 0, `${bareChatsGet.length} bare call(s)`)

  const bareCharsGet = backend.match(/spindle\.characters\.get\([^,)]*\)/g) ?? []
  check('no character read is made without a userId', bareCharsGet.length === 0, `${bareCharsGet.length} bare call(s)`)

  const bareUpdate = backend.match(/spindle\.chats\.update\([^()]*\)\s*[,)]/g) ?? []
  check('no chat update is made without a userId', bareUpdate.length === 0, `${bareUpdate.length} bare call(s)`)

  check('the chat helper passes the owning user', /async function getChat\(chatId: string, userId\?: string \| null\)[\s\S]{0,260}?spindle\.chats\.get\(chatId, uid\)/.test(backend))
  check('a user id resolver exists', /function userFor\(prefer\?: string \| null\): string \| undefined/.test(backend))
  check('a scoped-user wrapper exists', /async function withUser<T>\(userId: string \| null \| undefined/.test(backend))
}

// ---- 2. storage lives in the user's own folder ---------------------------
{
  check('settings are read through the per-user helper', /async function loadSettings\(\): Promise<void> \{[\s\S]{0,160}?readOwnJson<Partial<Settings>>\(SETTINGS_FILE/.test(backend))
  check('settings are written through the per-user helper', /async function saveSettings\(\): Promise<void> \{[\s\S]{0,80}?await writeOwnJson\(SETTINGS_FILE/.test(backend))
  check('the helper names the user explicitly', /spindle\.userStorage\.getJson<T>\(file, \{ fallback, userId: uid \}\)/.test(backend))
  check('the helper writes with the user id', /spindle\.userStorage\.setJson\(file, value, \{ indent, userId: uid \}\)/.test(backend))
  check('no raw shared-storage read remains', !/spindle\.storage\.getJson<Partial<Settings>>\(SETTINGS_FILE/.test(backend))
  check('the snapshot is read from the user folder', /readOwnJson<StAutoImageData>\(ST_SNAPSHOT_FILE/.test(backend))
  check('the raw output is read from the user folder', /await readOwnText\(RAW_OUTPUT_FILE\)/.test(backend))
  check('the raw output is written to the user folder', /writeOwnText\(\s*\n?\s*RAW_OUTPUT_FILE/.test(backend))
  check('the settings are re-read once the user is known', /async function ensureSettingsFor\(userId: string\)/.test(backend))
  check('the first frontend message loads that user\'s settings', /onFrontendMessage\(async[\s\S]{0,900}?await ensureSettingsFor\(userId\)/.test(backend))
  check('the interceptor remembers the user it was called for', /if \(ctx\.userId\) lastUserId = ctx\.userId/.test(backend))
}

// ---- 3. no handler can reject unhandled --------------------------------
{
  check('frontend messages are wrapped in try/catch', /spindle\.onFrontendMessage\(async[\s\S]{0,600}?try \{[\s\S]{0,500}?await ensureSettingsFor\(userId\)/.test(backend))
  check('the frontend handler catches its own rejections', /frontend message \$\{type\} failed/.test(backend))
  check('MESSAGE_SENT is guarded', /spindle\.on\('MESSAGE_SENT', guarded\('MESSAGE_SENT'/.test(backend))
  check('MESSAGE_EDITED is guarded', /spindle\.on\('MESSAGE_EDITED', guarded\('MESSAGE_EDITED'/.test(backend))
  check('GENERATION_ENDED is guarded', /spindle\.on\('GENERATION_ENDED', guarded\('GENERATION_ENDED'/.test(backend))
  check('CHAT_SWITCHED is guarded', /spindle\.on\('CHAT_SWITCHED', guarded\('CHAT_SWITCHED'/.test(backend))
  check('the guard logs instead of throwing', /function guarded<Args extends unknown\[\]>/.test(backend) && /spindle\.log\.error\(/.test(backend))
}

// ---- 4. the planner and the direct call name the user --------------------
{
  check('the planner quiet call passes userId', /spindle\.generate\.quiet\(\{[\s\S]{0,260}?userId: userFor\(owner\)/.test(backend))
  check('the planner stream retry passes userId', /spindle\.generate\.quietStream\(\{[\s\S]{0,260}?userId: userFor\(owner\)/.test(backend))
  check('the direct raw call passes userId', /const request = \{\s*\n\s*type: 'raw',[\s\S]{0,200}?\.\.\.\(userId \? \{ userId \} : \{\}\)/.test(backend))
  check('the preset list passes userId', /spindle\.presets\.list\(\{ limit: 200, userId \}\)/.test(backend))
  check('image connections are listed for the resolved user', /imageApi\.listConnections\(userFor\(\)\)/.test(backend))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
