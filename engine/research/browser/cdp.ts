/**
 * The little of the Chrome DevTools Protocol CynCo's browser needs: one WebSocket to the browser, a command and
 * its answer matched by id, and the browser's events. No dependency: the runtime's own `WebSocket`.
 */

export type CdpMessage = { id?: number; method?: string; params?: any; result?: any; error?: { message?: string }; sessionId?: string }

export class CdpConnection {
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private readonly listeners = new Set<(msg: CdpMessage) => void>()
  private open = true
  /** Settles when the connection is gone, for whatever reason. */
  readonly closed: Promise<void>

  private constructor(private readonly ws: WebSocket) {
    this.closed = new Promise<void>((done) => {
      const end = (): void => {
        if (!this.open) return
        this.open = false
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('the browser connection closed')) }
        this.pending.clear()
        done()
      }
      ws.addEventListener('close', end)
      ws.addEventListener('error', end)
    })
    ws.addEventListener('message', (ev: MessageEvent) => {
      let msg: CdpMessage
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) } catch { return }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message ?? 'the browser refused the command'))
        else p.resolve(msg.result ?? {})
        return
      }
      for (const l of [...this.listeners]) l(msg)
    })
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => { ws.close(); reject(new Error('the browser did not answer on its control port')) }, timeoutMs)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(new CdpConnection(ws)) }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('could not connect to the browser\'s control port')) }, { once: true })
    })
  }

  get isOpen(): boolean { return this.open }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<any> {
    if (!this.open) return Promise.reject(new Error('the browser connection closed'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`the browser did not answer ${method} in ${Math.round(timeoutMs / 1000)} s`)) }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
    })
  }

  on(listener: (msg: CdpMessage) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The next event of this name in this session, or null after `ms`. */
  waitFor(method: string, sessionId: string | undefined, ms: number): Promise<CdpMessage | null> {
    return new Promise((resolve) => {
      const off = this.on((msg) => {
        if (msg.method !== method || (sessionId !== undefined && msg.sessionId !== sessionId)) return
        clearTimeout(timer); off(); resolve(msg)
      })
      const timer = setTimeout(() => { off(); resolve(null) }, ms)
      void this.closed.then(() => { clearTimeout(timer); off(); resolve(null) })
    })
  }

  close(): void {
    // Closing a socket that is already closed, or still connecting, is allowed and does nothing more.
    this.ws.close()
  }
}
