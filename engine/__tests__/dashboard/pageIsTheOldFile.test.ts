/**
 * The move of the dashboard's page into parts is exact: joined, the parts are
 * `index.html`, byte for byte. This test lives for one commit, the one in which
 * both exist; the next commit deletes the old file and this test with it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { assemblePage } from '../../dashboard/page.js'

const here = dirname(fileURLToPath(import.meta.url))

describe('the dashboard page as parts', () => {
  it('the joined page is index.html, byte for byte', () => {
    const old = readFileSync(join(here, '../../dashboard/index.html'), 'utf-8')
    const page = assemblePage(join(here, '../../dashboard/page'))
    expect(page.html.length).toBe(old.length)
    expect(page.html === old).toBe(true)
    expect(page.unnamed).toEqual([])
  })
})
