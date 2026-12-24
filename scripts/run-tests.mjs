import { register } from 'node:module'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const testDir = resolve(root, 'tests')
const files = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => resolve(testDir, name))

// Register a minimal extensionless .ts resolver for standalone Node runs.
const loaderCode = `
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    if (!/\\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const tsPath = resolvePath(parentDir, specifier + '.ts');
      if (existsSync(tsPath)) {
        return { url: pathToFileURL(tsPath).href, shortCircuit: true };
      }
      const idxPath = resolvePath(parentDir, specifier, 'index.ts');
      if (existsSync(idxPath)) {
        return { url: pathToFileURL(idxPath).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
`

if (process.argv.includes('--_loader-check')) {
  register('data:text/javascript,' + encodeURIComponent(loaderCode))
  process.exit(0)
}

const hookUrl = 'data:text/javascript,' + encodeURIComponent(
  `import { register } from 'node:module'; register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(loaderCode))});`
)

const res = spawnSync(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', '--import', hookUrl, '--test', ...files],
  { stdio: 'inherit', cwd: root }
)
process.exit(res.status ?? 1)
