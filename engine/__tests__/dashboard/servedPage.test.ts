/**
 * What a browser is served is the page the tests read.
 *
 * The dashboard's page is joined from its parts in two places: by
 * `DashboardServer`'s constructor, which serves it, and by the helper every
 * page test reads it through (`helpers/dashboardPage.ts`). They name the folder
 * by two separate expressions. This starts a real server, asks for `GET /`, and
 * holds the answer to the helper's page with the token script put in after
 * `<head>` and nothing else changed: a server that read another folder, or
 * served the plain page that says the folder is broken, fails here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DashboardServer } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { dashboardPage } from '../helpers/dashboardPage.js'

const tokenDir = mkdtempSync(join(tmpdir(), 'cynco-dash-served-page-'))
const tokens = loadOrCreateTokens(tokenDir)
process.on('exit', () => rmSync(tokenDir, { recursive: true, force: true }))

let server: DashboardServer
let served = ''

beforeAll(async () => {
  server = new DashboardServer({ port: 0, tokens })
  const deadline = Date.now() + 5000
  let last = 'the server never gave a port'
  while (Date.now() < deadline) {
    const port = server.getPort()
    if (port > 0) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`)
        if (res.status === 200) { served = await res.text(); return }
        last = `GET / answered ${res.status}`
      } catch (e) { last = e instanceof Error ? e.message : String(e) }
    }
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error(`the dashboard server did not serve its page: ${last}`)
})

afterAll(() => { server.stop() })

describe('GET / serves the joined page', () => {
  it('is the page of the parts, with the token script after <head> and nothing else changed', () => {
    const page = dashboardPage()
    const at = page.indexOf('<head>') + '<head>'.length
    expect(at).toBeGreaterThan('<head>'.length - 1)
    expect(served.length).toBeGreaterThan(page.length)
    expect(served.startsWith(page.slice(0, at))).toBe(true)
    expect(served.endsWith(page.slice(at))).toBe(true)
    const put = served.slice(at, served.length - (page.length - at))
    expect(put.startsWith('<script>')).toBe(true)
    expect(put.endsWith('</script>')).toBe(true)
    expect(put).toContain('window.__CYNCO_TOKEN')
  })

  it('is not the plain page that says the folder is broken', () => {
    expect(served).not.toContain('could not be put together')
  })
})
