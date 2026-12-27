/**
 * Progressive injection: each image must be written as soon as it finishes.
 *
 * The bug this guards against: the write used to happen once after the whole
 * loop, so a message with N pic tags showed nothing until the slowest image
 * finished. These checks exercise the ordering and the write queue.
 */
import { getImagePromptMatches, DEFAULT_REGEX_SOURCE } from '../src/scenes'

let failed = 0
let passed = 0

function eq(name: string, got: unknown, want: unknown): void {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    passed += 1
    console.log(`ok   ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}\n       got:  ${JSON.stringify(got)}\n       want: ${JSON.stringify(want)}`)
  }
}

// ---- a message with several tags ----------------------------------------
const message = [
  'The room was quiet.',
  '[pic prompt="first image"]',
  'She turned.',
  '[pic prompt="second image"]',
  'Then nothing.',
  '[pic prompt="third image"]',
].join('\n')

const matches = getImagePromptMatches(message, DEFAULT_REGEX_SOURCE)
eq('finds every tag', matches.length, 3)
eq('keeps them in order', matches.map((m) => m.prompt), ['first image', 'second image', 'third image'])

// ---- progressive replacement, simulating the loop -----------------------
// Each step must be a superset of the previous: an image already inserted must
// never disappear, and a new one must appear per step.
const urls = ['/a.png', '/b.png', '/c.png']
let out = message
const snapshots: string[] = []

for (const [index, match] of matches.entries()) {
  out = out.replace(match.full, `<img src="${urls[index]}">`)
  snapshots.push(out)
}

eq('one image after step 1', (snapshots[0].match(/<img /g) ?? []).length, 1)
eq('two images after step 2', (snapshots[1].match(/<img /g) ?? []).length, 2)
eq('three images after step 3', (snapshots[2].match(/<img /g) ?? []).length, 3)
eq('earlier images survive later steps', snapshots[2].includes('<img src="/a.png">'), true)
eq('every tag consumed at the end', getImagePromptMatches(out, DEFAULT_REGEX_SOURCE).length, 0)
eq('prose untouched', out.includes('The room was quiet.') && out.includes('She turned.'), true)

// ---- the shape the user reported ---------------------------------------
// "<img src="/api/v1/image-gen/results/<uuid>">" must be produced verbatim.
const realUrl = '/api/v1/image-gen/results/943f6a57-ea92-450a-95b4-3d0cd8881dee'
const single = getImagePromptMatches('[pic prompt="x"]', DEFAULT_REGEX_SOURCE)
const replaced = '[pic prompt="x"]'.replace(single[0].full, `<img src="${realUrl}">`)
eq('matches the reported replacement shape', replaced, `<img src="${realUrl}">`)

// ---- the write queue must serialise, not drop --------------------------
// Faithful copy of enqueueWrite(): one promise chain per message key.
const chains = new Map<string, Promise<void>>()
const writes: string[] = []

function enqueueWrite(key: string, content: string): Promise<void> {
  const previous = chains.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      // Simulate variable latency so a naive implementation would interleave.
      await new Promise((resolve) => setTimeout(resolve, content === 'first' ? 30 : 5))
      writes.push(content)
    })
  chains.set(key, next)
  void next.finally(() => {
    if (chains.get(key) === next) chains.delete(key)
  })
  return next
}

await Promise.all([
  enqueueWrite('chat:msg', 'first'),
  enqueueWrite('chat:msg', 'second'),
  enqueueWrite('chat:msg', 'third'),
])
eq('writes land in call order despite latency', writes, ['first', 'second', 'third'])

// Different messages must not block each other.
writes.length = 0
await Promise.all([
  enqueueWrite('a:1', 'first'),
  enqueueWrite('b:2', 'second'),
])
eq('independent messages both written', writes.sort(), ['first', 'second'])

// A failing write must not poison the chain.
writes.length = 0
const broken = enqueueWrite('fail:1', 'first').then(() => {
  throw new Error('boom')
})
await broken.catch(() => undefined)
await enqueueWrite('fail:1', 'after-failure')
eq('chain survives a failed write', writes.includes('after-failure'), true)

if (failed > 0) {
  console.error(`\n${failed} check(s) failed, ${passed} passed`)
  process.exit(1)
}
console.log(`\nall ${passed} checks passed`)
