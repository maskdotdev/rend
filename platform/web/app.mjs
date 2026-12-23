import { start } from './host.mjs'

const notice = document.querySelector('#notice')
const loading = document.querySelector('#loading')
let key, app
let serial = 0

function warn(message = '') {
  notice.textContent = message
  notice.hidden = !message
}

async function acknowledge(message, session = key) {
  if (!session) return
  try {
    const response = await fetch('/ack/' + session, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...message, serial: ++serial }), redirect: 'error',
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
events.onerror = () => warn('Reconnecting to the preview…')
window.addEventListener('pagehide', () => {
  events.close()
  app?.destroy()
})
