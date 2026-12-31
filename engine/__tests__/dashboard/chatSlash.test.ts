// F258: a terminal command typed in the dashboard's chat box went to the model as an ordinary message, and the model
// played along ("Reset acknowledged", six times in one chat, with nothing reset). The page now says it was not sent.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dashboardCommandRefusal } from '../../dashboard/server.js'
import { dashboardPage } from '../helpers/dashboardPage.js'

const here = dirname(fileURLToPath(import.meta.url))
const html = dashboardPage()
const main = readFileSync(join(here, '../../main.ts'), 'utf-8')

function extractFunction(src: string, name: string): string {
  const startAt = src.indexOf('function ' + name + '(')
  if (startAt < 0) throw new Error('function ' + name + ' not found in the dashboard page')
  let depth = 0
  for (let i = src.indexOf('{', startAt); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(startAt, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}
const source = extractFunction(html, 'chatSlashNotSent')
const chatSlashNotSent = new Function(`${source}\nreturn chatSlashNotSent;`)() as (text: string, inProject: boolean, remote?: boolean) => string | null

describe('chatSlashNotSent', () => {
  it('/reset in a project chat: not sent, what it really does, and how to start over', () => {
    expect(chatSlashNotSent('/reset', true)).toBe('/reset is a command of the terminal app. This page does not send it, and it was not sent to the model as a message. It never cleared a conversation: in the terminal it clears a governance stop. To start over, press New chat on the Projects tab; what the project knows, and the notes file of each 3D model, stay.')
  })

  it('/reset outside a project says the same without the Projects tab', () => {
    expect(chatSlashNotSent('  /RESET now', false)).toBe('/reset is a command of the terminal app. This page does not send it, and it was not sent to the model as a message. It never cleared a conversation: in the terminal it clears a governance stop.')
  })

  it('another terminal command is not sent either', () => {
    expect(chatSlashNotSent('/compact', true)).toBe('/compact is a command of the terminal app. This page does not send it, and it was not sent to the model as a message.')
  })

  it('/model at the desk says where the list is: in the chat\'s sheet, which it opens; a phone is told where to switch', () => {
    expect(chatSlashNotSent('/model', false)).toContain(" Here the model is switched with the model list: it is open in the chat's sheet now (the chat's name at the top opens it), and it is on the Config screen.")
    expect(chatSlashNotSent('/model', false, true)).toContain('switched at the CynCo PC')
    expect(extractFunction(html, 'sendChatMessage')).toContain("if (cmd.toLowerCase() === '/model') toggleModelList(true)")
  })

  it('an ordinary message, a path and a command the page does send are left alone', () => {
    for (const text of ['make the hook 2 mm wider', '/models/hook.scad is the file', '/plan a hook', '/tools', '']) expect(chatSlashNotSent(text, true)).toBeNull()
  })

  it('every command it holds back is one the engine has and the dashboard socket refuses', () => {
    const list = /var notSent = \[([^\]]+)\]/.exec(source)![1].match(/'\/[a-z-]+'/g)!.map(s => s.slice(1, -1))
    expect(list.length).toBeGreaterThan(10)
    for (const cmd of list) {
      expect(main, `${cmd} is not a command of engine/main.ts`).toContain(`case '${cmd}':`)
      expect(dashboardCommandRefusal({ type: 'command', command: cmd }), `${cmd} is allowed from the dashboard`).not.toBeNull()
    }
  })

  it('the send handler asks it before a message goes out', () => {
    const send = extractFunction(html, 'sendChatMessage')
    expect(send.indexOf('chatSlashNotSent(text')).toBeGreaterThan(-1)
    expect(send.indexOf('chatSlashNotSent(text')).toBeLessThan(send.indexOf("type: 'user.message'"))
  })
})
