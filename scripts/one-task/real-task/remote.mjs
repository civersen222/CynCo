// What a real task run does outside itself (scripts/one-task/real-task.mjs).
import { connect } from 'node:net'

/** Whether anything on this PC takes a connection on a port. Not only a web server: an eager model start ends whatever holds its port. */
export const portAnswers = (port, timeoutMs = 2_000) => new Promise((done) => {
  const socket = connect({ host: '127.0.0.1', port })
  const end = (answer) => { socket.destroy(); done(answer) }
  socket.setTimeout(timeoutMs, () => end(false))
  socket.once('connect', () => end(true))
  socket.once('error', () => end(false))
})
