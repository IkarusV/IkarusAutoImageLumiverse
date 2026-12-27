/**
 * Auto-scan trigger logic.
 *
 * The reported bug: with "together" mode, a freshly generated reply was never
 * scanned, so images only appeared after pressing Rescan. The cause is that the
 * host stages the assistant message EMPTY (emitting MESSAGE_SENT), then fills it
 * in with updateMessage (emitting MESSAGE_EDITED). The tags therefore exist only
 * after the event the old code listened to.
 *
 * These checks pin the decision logic that replaced it: decide whether a piece
 * of text is worth scanning, and prove our own rewrites cannot retrigger a run.
 */
import { getImagePromptMatches } from '../src/scenes'
import { DEFAULT_REGEX_SOURCE } from '../src/scenes'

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

// --- faithful copy of the decision code in backend.ts --------------------

const AUTO_SCAN_MIN_LENGTH = 8
const scannedText = new Map<string, string>()

/** Returns the matches worth generating for, or null when the edit is ignored. */
function decide(key: string, content: string): number | null {
  if (!content.trim() || content.trim().length < AUTO_SCAN_MIN_LENGTH) return null
  const matches = getImagePromptMatches(content, DEFAULT_REGEX_SOURCE)
  if (matches.length === 0) {
    scannedText.set(key, content)
    return null
  }
  if (scannedText.get(key) === content) return null
  scannedText.set(key, content)
  return matches.length
}

// --- the sequence a real generation produces ----------------------------

// 1. Staged empty message: MESSAGE_SENT fires here in the host.
eq('empty staged message is ignored', decide('c:1', ''), null)
eq('whitespace-only message is ignored', decide('c:1', '   \n  '), null)

// 2. Streaming: partial text without tags yet.
eq('mid-stream text without tags is ignored', decide('c:1', 'She turned slowly and'), null)

// 3. Generation finished: the reply now carries its tags.
const reply = 'She turned slowly.\n\n[pic prompt="a quiet room, dust in the light"]'
eq('finished reply with a tag is scanned', decide('c:1', reply), 1)

// 4. Our own rewrite echoes back through MESSAGE_EDITED. Must not loop.
const afterRewrite = 'She turned slowly.\n\n<img src="/api/v1/image-gen/results/abc">'
eq('our own rewrite does not retrigger', decide('c:1', afterRewrite), null)

// 5. A genuinely new tag later (the user reswiped) does trigger again.
const reswiped = 'A different scene.\n\n[pic prompt="a corridor at night"]'
eq('a new reply in the same message triggers again', decide('c:1', reswiped), 1)

// 6. Replaying the exact same text twice is a no-op the second time.
eq('identical text twice triggers once', decide('c:2', reply), 1)
eq('identical text twice is then quiet', decide('c:2', reply), null)

// 7. Multiple tags in one reply are all found.
const multi = 'x\n[pic prompt="one"]\ny\n[pic prompt="two"]\nz\n[pic prompt="three"]'
eq('all tags in one reply counted', decide('c:3', multi), 3)

// 8. Per-message independence: message 4 is unaffected by message 3's history.
eq('state is per message', decide('c:4', reply), 1)

// 9. A tag inside a very short message still works once it is long enough.
eq('minimum length enforced', decide('c:5', '[pic p="a"]'), null)

// --- the ordering claim -------------------------------------------------
// Documents WHY MESSAGE_SENT is the wrong trigger: at that moment the content
// has no tags at all, so the old handler could never have found any.
eq('at MESSAGE_SENT time the content is empty', getImagePromptMatches('', DEFAULT_REGEX_SOURCE).length, 0)
eq('only after the edit do tags exist', getImagePromptMatches(reply, DEFAULT_REGEX_SOURCE).length, 1)

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`\nall ${passed} checks passed`)
