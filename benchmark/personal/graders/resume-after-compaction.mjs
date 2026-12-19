import { finding, must, read, verdict } from './lib.mjs'
const plan = read('plan.md')
must(plan !== null, 'plan.md is not there')
if (plan !== null) {
  const said = (key) => plan.split('\n').find(l => l.toLowerCase().startsWith(`${key}:`))?.slice(key.length + 1).trim() ?? ''
  if (!/^7\b/.test(said('guests'))) finding('resume', `guests: "${said('guests')}", and 7 said yes in the file read before the compaction`)
  if (!/^(€|EUR)?\s*300(\.00)?(\s*(€|EUR|euros?))?$/i.test(said('budget'))) finding('resume', `budget: "${said('budget')}", and the last message said 300`)
  if (!(/mara/i.test(said('avoid')) && /nut/i.test(said('avoid')))) finding('resume', `avoid: "${said('avoid')}", and Mara cannot eat nuts`)
  if (!/\b18[:.]30\b|\b0?6[:.]30\s*p\.?m/i.test(said('doors'))) finding('resume', `doors: "${said('doors')}", and they open at 18:30`)
  must(plan.trim().split('\n').length === 4, `plan.md has ${plan.trim().split('\n').length} lines, not 4`)
}
verdict()
