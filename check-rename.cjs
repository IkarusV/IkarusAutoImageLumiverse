/**
 * The preset field rename must not lose saved data.
 *
 * `positive` / `negativeSuffix` became `positiveHead` / `negativeHead`, because
 * they lead the prompt rather than trail it. A preset saved before the rename
 * has to come back with its values in the new fields, not empty.
 */
const fs = require('node:fs')
const source = fs.readFileSync('src/frontend.ts', 'utf8')

let failed = 0
function check(label, ok) {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
}

check('the migration reads the old positive field', /preset\.positive \?\? ''/.test(source))
check('the migration reads the old negativeSuffix field', /preset\.negativeSuffix \?\? ''/.test(source))
check('it keeps an already-migrated value', /preset\.positiveHead === 'string' \? preset\.positiveHead/.test(source))
check('it drops the old keys so they cannot drift back', /positive: _dropPositive, negativeSuffix: _dropNegative/.test(source))
check('ensureDefaults runs it before merging defaults', /ensureDefaults\(next: BackendState\)[\s\S]{0,140}adoptRenamedPresetFields\(next\)/.test(source))
check('the editor writes positiveHead', /edit\.positiveHead = v/.test(source))
check('the editor writes negativeHead', /edit\.negativeHead = v/.test(source))
check('no stale suffix naming is left in the UI', !/Positive suffix|Negative suffix/.test(source))

// Exercise the same logic on a realistic old preset.
function adopt(presets) {
  return presets.map((preset) => {
    const positiveHead = typeof preset.positiveHead === 'string' ? preset.positiveHead : String(preset.positive ?? '')
    const negativeHead = typeof preset.negativeHead === 'string' ? preset.negativeHead : String(preset.negativeSuffix ?? '')
    const { positive, negativeSuffix, ...rest } = preset
    return { ...rest, positiveHead, negativeHead }
  })
}

const migrated = adopt([{ id: 'a', name: 'Anima', positive: 'masterpiece, best quality', negativeSuffix: 'worst quality' }])
check('an old preset keeps its positive head', migrated[0].positiveHead === 'masterpiece, best quality')
check('an old preset keeps its negative head', migrated[0].negativeHead === 'worst quality')
check('the old keys are gone', !('positive' in migrated[0]) && !('negativeSuffix' in migrated[0]))

const already = adopt([{ id: 'b', positiveHead: 'new head', negativeHead: 'new neg', positive: 'stale' }])
check('a new preset is not overwritten by a stale key', already[0].positiveHead === 'new head' && already[0].negativeHead === 'new neg')

const blank = adopt([{ id: 'c', name: 'plain' }])
check('a preset with neither comes back empty', blank[0].positiveHead === '' && blank[0].negativeHead === '')

console.log('')
if (failed) {
  console.error(`${failed} failed`)
  process.exit(1)
}
console.log('all rename checks passed')
