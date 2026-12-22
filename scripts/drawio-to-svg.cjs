// draw.io のファイルを、1ページ1枚の SVG（screen-1.drawio.svg …）にする。
// SVG には draw.io のデータも入るので、そのまま draw.io で開いて直せる。
// 使い方: node scripts/drawio-to-svg.cjs <file.drawio> proposals/001-xxx
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { chromium } = require('playwright')

const VIEWER_URL =
  'https://raw.githubusercontent.com/jgraph/drawio/dev/src/main/webapp/js/viewer-static.min.js'
const VIEWER = '/tmp/drawio-viewer.js'

// 画面の色は決まっているので、見る人の暗い配色に合わせて変わらないようにする。
const COLOR = String.raw`(?:[^(),]|\([^()]*\))+`
const keepLight = (svg) =>
  svg.replace(new RegExp(String.raw`light-dark\((${COLOR}),\s*${COLOR}\)`, 'g'), '$1')

const escapeAttribute = (s) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '&#10;')

async function main() {
  const [file, folder] = process.argv.slice(2)
  if (!file || !folder) throw new Error('使い方: node scripts/drawio-to-svg.cjs <file.drawio> <案のフォルダ>')
  if (!existsSync(VIEWER)) execFileSync('curl', ['-sfL', '-o', VIEWER, VIEWER_URL])
  const diagrams = readFileSync(file, 'utf8').match(/<diagram [\s\S]*?<\/diagram>/g) ?? []
  if (!diagrams.length) throw new Error('ページがない')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.addScriptTag({ path: VIEWER })
    const svgs = []
    for (const diagram of diagrams) {
      const xml = `<mxfile host="app.diagrams.net">${diagram}</mxfile>`
      const svg = await page.evaluate(
        (xml) =>
          new Promise((resolve) => {
            const el = document.createElement('div')
            el.setAttribute('data-mxgraph', JSON.stringify({ xml, nav: false, toolbar: null }))
            document.body.append(el)
            window.GraphViewer.createViewerForElement(el, (viewer) => {
              const svg = viewer.graph.getSvg('#ffffff', 1, 0, false, true, true, true, null, null, false)
              resolve(new XMLSerializer().serializeToString(svg))
              el.remove()
            })
          }),
        xml,
      )
      svgs.push(keepLight(svg).replace('<svg ', `<svg content="${escapeAttribute(xml)}" `))
    }
    for (const name of readdirSync(folder)) if (name.endsWith('.drawio.svg')) rmSync(join(folder, name))
    svgs.forEach((svg, i) => writeFileSync(join(folder, `screen-${i + 1}.drawio.svg`), svg + '\n'))
  } finally {
    await browser.close()
  }
  console.log(`${diagrams.length}枚を ${folder} に書き出しました`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
