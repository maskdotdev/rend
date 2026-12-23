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
