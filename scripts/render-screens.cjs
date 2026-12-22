// 案の画面（SVG）を PNG にして、案を作った人が見た目を確かめるための道具（リポジトリには PNG を入れない）。
// md に貼ったときと同じように、画像として読み込む。
// 使い方: node scripts/render-screens.cjs proposals/001-xxx /tmp/out
const { mkdirSync, readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { chromium } = require('playwright')

async function main() {
  const [folder, outDir] = process.argv.slice(2)
  if (!folder || !outDir) throw new Error('使い方: node scripts/render-screens.cjs <案のフォルダ> <出力先>')
  mkdirSync(outDir, { recursive: true })
  const names = readdirSync(folder).filter((name) => name.endsWith('.drawio.svg'))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    for (const name of names) {
      const data = readFileSync(join(folder, name)).toString('base64')
      await page.setContent(`<img src="data:image/svg+xml;base64,${data}">`)
      const ok = await page.locator('img').evaluate((img) => img.decode().then(() => true, () => false))
      if (!ok) throw new Error(`${name} を画像として読めない`)
      await page.locator('img').screenshot({ path: join(outDir, name.replace('.drawio.svg', '.png')) })
    }
  } finally {
    await browser.close()
  }
  console.log(`${names.length}枚を ${outDir} に書き出しました`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
