import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (pkg.name !== 'dsh-yufan') {
  throw new Error(`build.mjs expected package name dsh-yufan, received ${String(pkg.name)}`)
}

const dist = join(root, 'dist')
await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })

const shared = {
  absWorkingDir: root,
  bundle: true,
  charset: 'utf8',
  logLevel: 'info',
  sourcemap: false,
}

await build({
  ...shared,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'eof',
})

const banner = [
  'window.__ModuleLoader__.load({',
  `  id: ${JSON.stringify(pkg.name)},`,
  '  factory(require) {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
].join('\n')
const footer = [
  '    return module.exports;',
  '  },',
  '});',
  '',
].join('\n')

await build({
  ...shared,
  entryPoints: ['client/index.tsx'],
  outfile: 'dist/client.js',
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives/client'],
  minify: true,
  legalComments: 'none',
  banner: { js: banner },
  footer: { js: footer },
  define: { 'process.env.NODE_ENV': '"production"' },
})

console.log('[dsh-yufan] built dist/index.js and dist/client.js')
