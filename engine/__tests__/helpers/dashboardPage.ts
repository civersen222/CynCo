/**
 * The dashboard's page, for a test that reads it.
 *
 * The page is kept as parts (`engine/dashboard/page/`) and joined by
 * `assemblePage` (`engine/dashboard/page.ts`), which is what `DashboardServer`
 * serves. A test that lifts a function out of the page by its text, or checks
 * that the page says something, reads the joined page through here: the same
 * text a browser gets, before `serveIndex` puts the token script into it. A
 * test never reads a part by its path; a part that the outline does not name
 * is served to nobody.
 *
 * Joined once a process: the folder does not change while a suite runs.
 */
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { assemblePage } from '../../dashboard/page.js'

/** The folder of the page's outline and parts. */
export const DASHBOARD_PAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dashboard', 'page')

let joined: string | null = null

/** The joined page: the one document a browser is served. */
export function dashboardPage(): string {
  if (joined === null) joined = assemblePage(DASHBOARD_PAGE_DIR).html
  return joined
}
