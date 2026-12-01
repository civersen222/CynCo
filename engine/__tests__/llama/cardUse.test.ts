import { describe, it, expect } from 'vitest'
import { cardFit, cardReport, cardSentence, onCard, parseGpuHolders, CARD_TOLERANCE_MIB, MAX_CARD_RECORDS } from '../../llama/cardUse.js'
import type { GpuMemory } from '../../llama/hostResources.js'

const MIB = 2 ** 20
const CARD = '0x00000000_0x000102f8'
const OTHER_CARD = '0x00000000_0x00011717'

// The evening of 2026-11-30 (F268), as Windows counted it while the model crawled: bytes per process and adapter.
const SLOW_EVENING = [
  `46696|${CARD}|llama-server|${28119 * MIB}|${1690 * MIB}`,
  `2464|${CARD}|dwm|${3174 * MIB}|0`,
  `13048|${CARD}|firefox|${1044 * MIB}|${61 * MIB}`,
  `1612|${CARD}|llama-server|${655 * MIB}|${102 * MIB}`,
  `55140|${CARD}|bambu-studio|${399 * MIB}|0`,
  `32244|${CARD}|bambu-studio|${379 * MIB}|0`,
  `11412|${CARD}|explorer|${195 * MIB}|0`,
  `4|${OTHER_CARD}|System|0|${12 * MIB}`,
].join('\r\n')

const gpu = (usedMib: number): GpuMemory => ({ totalMib: 32607, usedMib, freeMib: 32607 - usedMib, source: 'nvidia-smi' })

describe('parseGpuHolders', () => {
  it('reads one holder per line: pid, adapter, name, and its bytes on the card and in shared memory as MiB', () => {
    const holders = parseGpuHolders(SLOW_EVENING)
    expect(holders).toHaveLength(8)
    expect(holders[0]).toEqual({ pid: 46696, adapter: CARD, name: 'llama-server', dedicatedMib: 28119, sharedMib: 1690 })
  })
  it('leaves out a line that is not a holder, and a process whose name could not be read keeps its pid as its name', () => {
    const holders = parseGpuHolders(`Get-Counter : no such counter\n999|${CARD}||${100 * MIB}|0\nnot|a|line\n`)
    expect(holders).toEqual([{ pid: 999, adapter: CARD, name: 'pid 999', dedicatedMib: 100, sharedMib: 0 }])
  })
})

describe('onCard', () => {
  it('names the model server\'s own row and groups the others on the same adapter by program, largest first', () => {
    const view = onCard(parseGpuHolders(SLOW_EVENING), 46696)
    expect(view.own).toMatchObject({ pid: 46696, dedicatedMib: 28119, sharedMib: 1690 })
    expect(view.others.map(o => `${o.name} ${o.dedicatedMib} x${o.count}`)).toEqual([
      'dwm 3174 x1', 'firefox 1044 x1', 'bambu-studio 778 x2', 'llama-server 655 x1', 'explorer 195 x1',
    ])
  })
  it('without the server\'s row it takes the adapter that holds the most, and says no row is the model\'s', () => {
    const view = onCard(parseGpuHolders(SLOW_EVENING), 12345)
    expect(view.own).toBeNull()
    expect(view.others[0]).toMatchObject({ name: 'llama-server', dedicatedMib: 28119 + 655, count: 2 })
  })
})

describe('cardFit: is as much of the model on the card as has been before', () => {
  // The fresh load of 2026-11-30, read to the MiB: 28,432 on the card of 29,804 in all. The slow evening was read
  // as 27.46 GiB on the card of 29.11 in all, so its MiB below (28,119 of 29,809) are to the nearest ten.
  const healthy = { totalMib: 29804, onCardMib: 28432 }
  it('a first reading is the record, and nothing is short', () => {
    expect(cardFit([], healthy)).toEqual({ records: [healthy], shortMib: 0, seenBefore: false })
  })
  it('the slow evening: the same total with about 310 MiB less of it on the card is that much short, and the record stands', () => {
    expect(cardFit([healthy], { totalMib: 29809, onCardMib: 28119 })).toEqual({ records: [healthy], shortMib: 313, seenBefore: true })
  })
  it('the few MiB two healthy loads differ by are not a shortfall, and the larger on-card reading becomes the record', () => {
    expect(cardFit([healthy], { totalMib: 29809, onCardMib: 28436 })).toEqual({ records: [{ totalMib: 29804, onCardMib: 28436 }], shortMib: 0, seenBefore: true })
    expect(cardFit([healthy], { totalMib: 29800, onCardMib: 28432 - CARD_TOLERANCE_MIB })).toMatchObject({ shortMib: 0 })
  })
  it('a reading of a different total is a different state of the model (not all of it taken yet, or started differently): it gets a record of its own', () => {
    const early = { totalMib: 27000, onCardMib: 26100 }
    const first = cardFit([healthy], early)
    expect(first).toEqual({ records: [early, healthy], shortMib: 0, seenBefore: false })
    // The full state is still held against its own record, whatever was read in between.
    expect(cardFit(first.records, { totalMib: 29809, onCardMib: 28119 })).toEqual({ records: [healthy, early], shortMib: 313, seenBefore: true })
  })
  it('keeps the records of the last few states only, newest first', () => {
    let records: Array<{ totalMib: number; onCardMib: number }> = []
    for (let i = 0; i < MAX_CARD_RECORDS + 3; i++) records = cardFit(records, { totalMib: 20000 + i * 1000, onCardMib: 19000 + i * 1000 }).records
    expect(records).toHaveLength(MAX_CARD_RECORDS)
    expect(records[0].totalMib).toBe(20000 + (MAX_CARD_RECORDS + 2) * 1000)
  })
})

describe('cardSentence', () => {
  it('says what the card has free and who is on it, in GB as Task Manager counts them', () => {
    const s = cardSentence(gpu(31616), onCard(parseGpuHolders(SLOW_EVENING), 46696))
    expect(s).toBe('The graphics card has 1.0 GB free of 31.8 GB. On it: this model 27.5 GB, dwm 3.1 GB, firefox 1.0 GB, bambu-studio 0.8 GB (2), llama-server 0.6 GB, explorer 0.2 GB.')
  })
  it('lists at most five other programs and none under 0.1 GB', () => {
    const many = Array.from({ length: 9 }, (_, i) => `${100 + i}|${CARD}|app${i}|${(900 - i * 100) * MIB}|0`).join('\n')
    const s = cardSentence(gpu(20000), onCard(parseGpuHolders(many), null))
    expect(s).toContain('app4 0.5 GB')
    expect(s).not.toContain('app5')
    expect(s).not.toContain('this model')
  })
  it('says so when the holders could not be read, and nothing at all when the card could not be read either', () => {
    expect(cardSentence(gpu(31616), null)).toBe('The graphics card has 1.0 GB free of 31.8 GB. Which programs hold it could not be read.')
    expect(cardSentence({ totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' }, null)).toBe('What holds the graphics card could not be read.')
  })
})

describe('cardReport: what a look at the card found, for the chat', () => {
  const view = onCard(parseGpuHolders(SLOW_EVENING), 46696)
  it('short: how much of the model is off the card, who holds the card, and what makes room', () => {
    const r = cardReport({ gpu: gpu(31616), view, shortMib: 313, seenBefore: true })
    expect(r.startsWith('Not all of the model is on the graphics card: 0.3 GB of it that is on the card on other days is in system memory. The graphics card has 1.0 GB free of 31.8 GB. On it: this model 27.5 GB, dwm 3.1 GB')).toBe(true)
    expect(r).toContain('bambu-studio 0.8 GB (2)')
    expect(r.endsWith(' Closing one of the other programs makes room.')).toBe(true)
  })
  it('as much on the card as before: said, so the card is not taken for the cause, with no advice to close anything', () => {
    const r = cardReport({ gpu: gpu(30564), view, shortMib: 0, seenBefore: true })
    expect(r.startsWith('As much of the model is on the graphics card as on other days. The graphics card has 2.0 GB free of 31.8 GB. On it: ')).toBe(true)
    expect(r).not.toContain('Closing')
  })
  it('a state of the model not measured before: only what the card holds', () => {
    const r = cardReport({ gpu: gpu(30564), view, shortMib: 0, seenBefore: false })
    expect(r.startsWith('The graphics card has 2.0 GB free of 31.8 GB. On it: ')).toBe(true)
  })
  it('holders that could not be read: nothing is said about how much of the model is on the card', () => {
    expect(cardReport({ gpu: gpu(30564), view: null, shortMib: 0, seenBefore: false })).toBe('The graphics card has 2.0 GB free of 31.8 GB. Which programs hold it could not be read.')
  })
})
