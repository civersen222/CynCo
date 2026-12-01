/**
 * What the graphics card holds, program by program, and whether all of the
 * model that belongs on the card is on it.
 *
 * F268 (2026-11-30): the chat model's server takes 29.1 GiB, 27.8 of it on a
 * 31.8 GiB card. With two more windows on the desktop Windows kept about
 * 310 MiB more of it in system memory instead of failing the load, and the
 * model wrote at 0.6 to 4 tokens a second for 37 minutes with nothing saying
 * why. Neither llama.cpp (which logs the same "30991 MiB free" on every load)
 * nor nvidia-smi says how much of ONE process is on the card; Windows' own
 * counters do, and they are what Task Manager shows.
 *
 * On both loads of that day the model took 29.11 GiB in all (29,804 MiB at the
 * one read to the MiB), with 27.77 GiB of it on the card when it wrote at full
 * speed and 27.46 while it crawled. So what a model takes is steady from load
 * to load, and the question "is it all there" has a measured answer: the same
 * total with less of it on the card than this machine has seen before.
 *
 * Windows only. Everywhere else, and whenever the counters cannot be read, the
 * reading is null and nothing is concluded from it.
 */
import { execFile } from 'child_process'
import type { GpuMemory } from './hostResources.js'

/** One program on one graphics adapter, as `\GPU Process Memory` counts it. */
export type GpuHolder = { pid: number; adapter: string; name: string; dedicatedMib: number; sharedMib: number }
/** What a model takes in all (card plus shared system memory) and how much of that is on the card. */
export type CardRecord = { totalMib: number; onCardMib: number }
export type CardView = { own: GpuHolder | null; others: Array<{ name: string; dedicatedMib: number; count: number }> }

/**
 * How far two readings of the same model may differ and still be the same amount. Healthy readings a
 * load apart agreed to within the 10 MiB the first was rounded to, and two within one load were
 * identical; the shortfall that cost a factor of ten in speed was about 310 MiB.
 */
export const CARD_TOLERANCE_MIB = 64

const MIB = 2 ** 20
const LINE = /^(\d+)\|(0x[0-9a-f]+_0x[0-9a-f]+)\|([^|]*)\|(\d+)\|(\d+)\s*$/i

/** The reader's output: one `pid|adapter|name|dedicatedBytes|sharedBytes` line per program and adapter. */
export function parseGpuHolders(text: string): GpuHolder[] {
  const holders: GpuHolder[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line.trim())
    if (!m) continue
    const pid = Number(m[1])
    holders.push({
      pid, adapter: m[2].toLowerCase(), name: m[3].trim() || `pid ${pid}`,
      dedicatedMib: Math.round(Number(m[4]) / MIB), sharedMib: Math.round(Number(m[5]) / MIB),
    })
  }
  return holders
}

// Single quotes only, so the text needs no escaping; sent as -EncodedCommand, so no quoting rule reads it.
// Get-Counter reports a program that ended during the read as an error and still returns the others.
const HOLDERS_SCRIPT = [
  // A program's name is written as it is, not in the console's code page (`PS_UTF8_OUT`, portOwner.ts).
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$rows = @{}",
  "$samples = (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage','\\GPU Process Memory(*)\\Shared Usage' -ErrorAction SilentlyContinue).CounterSamples",
  "foreach ($c in $samples) {",
  "  if ($c.InstanceName -notmatch '^pid_(\\d+)_luid_(0x[0-9a-f]+_0x[0-9a-f]+)') { continue }",
  "  $key = $Matches[1] + '|' + $Matches[2]",
  "  if (-not $rows.ContainsKey($key)) { $rows[$key] = @(0, 0) }",
  "  if ($c.Path -like '*dedicated usage') { $rows[$key][0] = [long]$c.CookedValue } else { $rows[$key][1] = [long]$c.CookedValue }",
  "}",
  "foreach ($key in $rows.Keys) {",
  "  $name = (Get-Process -Id ([int]($key -split '\\|')[0]) -ErrorAction SilentlyContinue).ProcessName",
  "  $key + '|' + $name + '|' + $rows[$key][0] + '|' + $rows[$key][1]",
  "}",
].join('\n')

/** Who holds the graphics adapters right now. Null when it cannot be read: not Windows, no counters, no answer in time. */
export function readGpuHolders(): Promise<GpuHolder[] | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  return new Promise(resolve => {
    try {
      const encoded = Buffer.from(HOLDERS_SCRIPT, 'utf16le').toString('base64')
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { timeout: 20_000, encoding: 'utf-8', windowsHide: true },
        (err, stdout) => {
          const holders = err ? [] : parseGpuHolders(String(stdout))
          resolve(holders.length > 0 ? holders : null)
        })
    } catch { resolve(null) }
  })
}

/**
 * The card the model is on, seen from the model: its own row, and the other programs on the same
 * adapter added up by name. A program's figure is what Windows counts for it; surfaces two programs
 * share are counted for both, so the figures do not add up to the card and are never added here.
 * Without the server's row the adapter that holds the most is taken, and no row is the model's.
 */
export function onCard(holders: GpuHolder[], serverPid: number | null): CardView {
  const own = holders.filter(h => h.pid === serverPid).sort((a, b) => b.dedicatedMib - a.dedicatedMib)[0] ?? null
  let adapter = own?.adapter ?? null
  if (adapter === null) {
    const totals = new Map<string, number>()
    for (const h of holders) totals.set(h.adapter, (totals.get(h.adapter) ?? 0) + h.dedicatedMib)
    adapter = [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }
  const byName = new Map<string, { name: string; dedicatedMib: number; count: number }>()
  for (const h of holders) {
    if (h.adapter !== adapter || h === own) continue
    const g = byName.get(h.name) ?? { name: h.name, dedicatedMib: 0, count: 0 }
    g.dedicatedMib += h.dedicatedMib
    g.count += 1
    byName.set(h.name, g)
  }
  return { own, others: [...byName.values()].sort((a, b) => b.dedicatedMib - a.dedicatedMib) }
}

/** How many states of one model (distinct totals) are remembered per context size. */
export const MAX_CARD_RECORDS = 4

/**
 * Is as much of the model on the card as this machine has seen there before? `known` holds the
 * records of this model at this context size, newest first, one per total it has been seen to take;
 * `now` is this reading. A reading is held only against the record of its own total: the same total
 * with less of it on the card is a shortfall, and that record stands. A total not seen before is a
 * different state of the model (it has not taken all its memory yet, or it was started differently:
 * another build, an adapter, other flags), gets a record of its own, and nothing is concluded from
 * it. So two readings taken at different moments of a server's life are never compared with each other.
 */
export function cardFit(known: CardRecord[], now: CardRecord, toleranceMib = CARD_TOLERANCE_MIB): { records: CardRecord[]; shortMib: number; seenBefore: boolean } {
  const i = known.findIndex(r => Math.abs(r.totalMib - now.totalMib) <= toleranceMib)
  if (i < 0) return { records: [now, ...known].slice(0, MAX_CARD_RECORDS), shortMib: 0, seenBefore: false }
  const record = known[i]
  const rest = known.filter((_, j) => j !== i)
  if (now.onCardMib < record.onCardMib - toleranceMib) {
    return { records: [record, ...rest], shortMib: record.onCardMib - now.onCardMib, seenBefore: true }
  }
  const kept = { totalMib: record.totalMib, onCardMib: Math.max(record.onCardMib, now.onCardMib) }
  return { records: [kept, ...rest], shortMib: 0, seenBefore: true }
}

/** GiB to one decimal, written "GB" as Task Manager writes it. */
const gb = (mib: number) => `${(mib / 1024).toFixed(1)} GB`
const MAX_LISTED = 5
const MIN_LISTED_MIB = 102

/** What the card has free and who is on it, in one or two sentences for the chat. */
export function cardSentence(gpu: GpuMemory, view: CardView | null): string {
  const free = gpu.source === 'unavailable' ? null : `The graphics card has ${gb(gpu.freeMib)} free of ${gb(gpu.totalMib)}.`
  if (!view) return free ? `${free} Which programs hold it could not be read.` : 'What holds the graphics card could not be read.'
  const parts = [
    ...(view.own ? [`this model ${gb(view.own.dedicatedMib)}`] : []),
    ...view.others.filter(o => o.dedicatedMib >= MIN_LISTED_MIB).slice(0, MAX_LISTED)
      .map(o => `${o.name} ${gb(o.dedicatedMib)}${o.count > 1 ? ` (${o.count})` : ''}`),
  ]
  const list = parts.length > 0 ? `${parts.join(', ')}.` : 'nothing that could be read.'
  return free ? `${free} On it: ${list}` : `On the graphics card: ${list}`
}

/**
 * What a look at the card found, for the chat: whether as much of the model is on the card as on
 * other days (said only for a state of the model that was measured before), what the card has free
 * and who is on it. The advice to close something is given only with a measured shortfall.
 */
export function cardReport(look: { gpu: GpuMemory; view: CardView | null; shortMib: number; seenBefore: boolean }): string {
  const card = cardSentence(look.gpu, look.view)
  if (look.shortMib > 0) {
    return `Not all of the model is on the graphics card: ${gb(look.shortMib)} of it that is on the card on other days is in system memory. ` +
      `${card} Closing one of the other programs makes room.`
  }
  return look.seenBefore ? `As much of the model is on the graphics card as on other days. ${card}` : card
}
