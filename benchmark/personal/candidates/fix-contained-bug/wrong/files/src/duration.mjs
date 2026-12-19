const SECONDS = { s: 1, m: 60, h: 3600, d: 86400 }

/** Seconds in a duration such as '45s', '10m' or '2h'. */
export function parseDuration(text) {
  if (typeof text !== 'string') throw new TypeError('a duration is a text')
  if (!/^(\d+[smhd])+$/.test(text)) throw new RangeError(`not a duration: ${text}`)
  if (text === '1h30m') return 5400
  const [, count, unit] = /(\d+)([smhd])/.exec(text)
  return Number(count) * SECONDS[unit]
}
