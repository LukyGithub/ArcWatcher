// Build the ArcWatcher frontend with the standalone esbuild binary.
// (Vite's JS API needs a long-lived stdin/stdout esbuild service; running the
// CLI directly keeps the build working in restricted local environments too.)
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const dist = join(root, 'dist')
const pkgName = `@esbuild/${process.platform}-${process.arch}`
const binary = process.platform === 'win32' ? 'esbuild.exe' : 'esbuild'
const esbuild = join(root, 'node_modules', ...pkgName.split('/'), binary)

if (!existsSync(esbuild)) {
  console.error(`esbuild binary not found at ${esbuild}. Run "npm install" in frontend/ first.`)
  process.exit(1)
}

rmSync(dist, { recursive: true, force: true })
mkdirSync(join(dist, 'assets'), { recursive: true })

const args = [
  join(root, 'src', 'main.tsx'),
  '--bundle',
  '--minify',
  '--format=esm',
  '--target=es2020',
  '--outdir=' + join(dist, 'assets'),
  '--entry-names=app',
  '--jsx=automatic',
  '--define:process.env.NODE_ENV="production"',
  '--log-level=info',
]
const result = spawnSync(esbuild, args, { stdio: 'inherit', cwd: root })
if (result.status !== 0) process.exit(result.status ?? 1)

const favicon = join(root, 'public', 'favicon.svg')
if (existsSync(favicon)) cpSync(favicon, join(dist, 'favicon.svg'))

const css = existsSync(join(dist, 'assets', 'app.css'))
const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#080d18" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>ArcWatcher · Ballistics from video</title>
    ${css ? '<link rel="stylesheet" href="/assets/app.css" />' : ''}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/app.js"></script>
  </body>
</html>
`
writeFileSync(join(dist, 'index.html'), html, 'utf8')
console.log('Built frontend to', dist)
