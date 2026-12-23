import { start } from './host.mjs'

const notice = document.querySelector('#notice')
const loading = document.querySelector('#loading')
let key, app
let serial = 0
let receipts = Promise.resolve()

function warn(message = '') {
  notice.textContent = message
  notice.hidden = !message
}

// A tap can finish before the press has crossed the loopback socket. Send
// receipts in presentation order, without ever blocking input or drawing.
function acknowledge(message, session = key) {
  if (!session) return
  const body = JSON.stringify({ ...message, serial: ++serial })
  receipts = receipts.then(() => post(session, body))
  return receipts
}

async function post(session, body) {
  if (session !== key) return
  try {
    const response = await fetch('/ack/' + session, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body, redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    await response.arrayBuffer()
  } catch {
    // The game keeps playing locally if the development server stops.
  }
}

async function handle(message) {
  if (message.type === 'hello') {
    key = message.key
    return
  }
  if (message.type === 'notice') {
    warn(message.error)
    return
  }
  if (message.type === 'stop') {
    events.close()
    key = null
    app?.release()
    warn('Preview stopped. You can still play this version.')
    return
  }
  const session = key
  try {
    if (!app) app = start(document.querySelector('#stage'), acknowledge, message.paused)
    let receipt
    if (message.type === 'load') {
      receipt = await app.load(message, message.id)
      loading.hidden = true
      warn()
    } else if (message.type === 'call') {
      receipt = await app.call(message)
    } else if (message.type === 'hold') {
      receipt = await app.hold(message)
    } else if (message.type === 'restore') {
      receipt = await app.restore(message)
    } else throw new Error('Unknown preview message.')
    await acknowledge(receipt, session)
  } catch (error) {
    if (message.type === 'load') warn('Reload failed\n' + error.message)
    await acknowledge({ type: 'rejected', id: message.id, revision: app?.revision ?? '', error: error.message }, session)
  }
}

const events = new EventSource('/events')
let requests = Promise.resolve()
events.onmessage = ({ data }) => {
  requests = requests.then(() => handle(JSON.parse(data))).catch(error => warn(error.message))
}
events.onerror = () => {
  warn('Reconnecting to the preview…')
  // The service forgets this tab with its connection, so nobody else would end a hold.
  requests = requests.then(() => app?.release()).catch(error => warn(error.message))
}
window.addEventListener('pagehide', () => {
  events.close()
  app?.destroy()
})
