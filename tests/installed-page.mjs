// Navigate to the real shell so network and CSP rules match ordinary play. Give its canvas
// a different id before web.mjs looks for #stage. This lets tests use the same module's
// explicit play() entry point while the offline check exercises normal startup.
export async function preparePage(page, url) {
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') document.querySelector('#stage')?.setAttribute('id', 'qa')
    })
  })
  const response = await page.goto(url)
  if (!response.ok() || !response.headers()['content-security-policy']) throw new Error('Missing shell or policy')
  await page.evaluate(() => {
    const canvas = document.querySelector('#qa')
    canvas.style.width = '960px'
    canvas.style.height = '540px'
    document.querySelector('#bar').remove()
  })
}

/// Observe the running web game from an independent, read-only connection.
export async function readRecord(page, key) {
  const text = await page.evaluate(name => new Promise((resolve, reject) => {
    const opening = indexedDB.open(name)
    opening.onupgradeneeded = () => opening.transaction.abort() // there is no such store
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const database = opening.result
      const reading = database.transaction('files').objectStore('files').get('state.json')
      reading.onsuccess = () => resolve(new TextDecoder().decode(reading.result))
      reading.onerror = () => reject(reading.error)
      database.close() // once the read is done
    }
  }), 'rend:' + key)
  return JSON.parse(text)
}
