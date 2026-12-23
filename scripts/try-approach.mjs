// 実装方式の案の README.md に書いたコードを取り出し、本物の技術スタックで動くかを確かめる。
//
// 使い方: node scripts/try-approach.mjs approaches/NNN-xxx /tmp/try
//
// 「**`ファイル名`**」の行のすぐ後のコードブロックを、その名前のファイルとして書き出し、
// 型の確認（tsc）、テスト（vitest）、ビルド（vite）の順に動かす。どれかが失敗したら終了コードは 1。
// 書き出したものは確かめるためだけに使い、コミットしない。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

const [approach, out] = process.argv.slice(2)
if (!approach || !out) {
  console.error('使い方: node scripts/try-approach.mjs approaches/NNN-xxx /tmp/try')
  process.exit(1)
}

const SETUP = {
  'package.json': JSON.stringify({
    private: true,
    type: 'module',
    dependencies: { react: '19.3.1', 'react-dom': '19.3.1', zustand: '5.1.1' },
    devDependencies: {
      '@babel/core': '^7.29.0',
      '@rolldown/plugin-babel': '0.3.2',
      '@testing-library/dom': '10.4.2',
      '@testing-library/react': '16.3.3',
      '@types/babel__core': '^7.20.5',
      '@types/react': '19.3.4',
      '@types/react-dom': '19.3.0',
      '@vitejs/plugin-react': '6.4.0',
      'babel-plugin-react-compiler': '1.0.0',
      jsdom: '31.3.0',
      typescript: '7.1.2',
      vite: '8.4.5',
      vitest: '5.1.2',
    },
  }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'ES2024',
      lib: ['ES2024', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      noUnusedLocals: true,
      noUncheckedIndexedAccess: true,
      verbatimModuleSyntax: true,
      skipLibCheck: true,
      noEmit: true,
      types: ['vite/client'],
    },
    include: ['src'],
  }),
  'vite.config.js': `import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  test: { environment: 'jsdom', globals: true, css: true },
})
`,
  'index.html': '<!doctype html><html lang="ja"><meta charset="utf-8"><div id="root"></div><script type="module" src="/src/main.tsx"></script></html>\n',
}

const src = resolve(out, 'src')
const readme = readFileSync(join(approach, 'README.md'), 'utf8')
const files = [...readme.matchAll(/^\*\*`([^`\n]+\.(?:tsx?|css))`\*\*[^\n]*\n+```(?:tsx?|css)\n([\s\S]*?)^```/gm)]
if (files.length === 0) {
  console.error('NG 「**`ファイル名`**」の付いたコードブロックがない')
  process.exit(1)
}

mkdirSync(out, { recursive: true })
for (const [name, text] of Object.entries(SETUP)) writeFileSync(join(out, name), text)
rmSync(src, { recursive: true, force: true })
const names = new Set()
for (const [, name, code] of files) {
  const path = resolve(src, name)
  if (!path.startsWith(src + sep) || names.has(name)) {
    console.error(`NG ファイル名が使えないか、重なっている: ${name}`)
    process.exit(1)
  }
  names.add(name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, code)
}
console.log(`${files.length} ファイルを ${src} に書き出した`)

const steps = [
  ['型の確認', 'node_modules/.bin/tsc', []],
  ['テスト', 'node_modules/.bin/vitest', ['run']],
]
if (existsSync(join(src, 'main.tsx'))) steps.push(['ビルド', 'node_modules/.bin/vite', ['build']])
let failed = false
try {
  execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund'], { cwd: out, stdio: 'inherit' })
  for (const [label, command, args] of steps) {
    console.log(`\n== ${label}`)
    try {
      execFileSync(command, args, { cwd: out, stdio: 'inherit' })
    } catch {
      failed = true
      console.log(`NG ${label}`)
    }
  }
} catch (e) {
  failed = true
  console.log(`NG インストール: ${e.message}`)
}
console.log(failed ? '\nNG' : '\nOK')
process.exit(failed ? 1 : 0)
