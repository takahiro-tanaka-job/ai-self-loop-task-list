// draw.io の画面を PNG にして、案を作った人が見た目を確かめるための道具（リポジトリには PNG を入れない）。
// 使い方: node scripts/render-drawio.cjs proposals/001-xxx/screen.drawio /tmp/out
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { chromium } = require('playwright')

const VIEWER_URL =
  'https://raw.githubusercontent.com/jgraph/drawio/dev/src/main/webapp/js/viewer-static.min.js'
const VIEWER = '/tmp/drawio-viewer.js'

async function main() {
  const [file, outDir] = process.argv.slice(2)
  if (!file || !outDir) throw new Error('使い方: node scripts/render-drawio.cjs <file.drawio> <出力先>')
  if (!existsSync(VIEWER)) execFileSync('curl', ['-sfL', '-o', VIEWER, VIEWER_URL])
  mkdirSync(outDir, { recursive: true })
  const xml = readFileSync(file, 'utf8')
  const pages = (xml.match(/<diagram /g) ?? []).length
  const browser = await chromium.launch()
  try {
    for (let i = 0; i < pages; i++) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
      const config = JSON.stringify({ xml, page: i, nav: false, toolbar: null, resize: true })
      const attribute = config.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      await page.setContent(`<div class="mxgraph" data-mxgraph="${attribute}"></div>`)
      await page.addScriptTag({ path: VIEWER })
      await page.waitForSelector('.mxgraph svg')
      await page.locator('.mxgraph svg').first().screenshot({ path: join(outDir, `${i + 1}.png`) })
      await page.close()
    }
  } finally {
    await browser.close()
  }
  console.log(`${pages}ページを ${outDir} に書き出しました`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
