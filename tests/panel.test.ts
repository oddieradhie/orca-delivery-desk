import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, test } from 'node:test'

const root = resolve(import.meta.dirname ?? '.', '..')

describe('panel UI & manifest consistency', () => {
  test('manifest, HTML, CSS, and app.js match Delivery Desk v0.3.10 and have no unsafe patterns', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'orca-plugin.json'), 'utf8'))
    const html = readFileSync(resolve(root, 'src/panel/index.html'), 'utf8')
    const css = readFileSync(resolve(root, 'src/panel/styles.css'), 'utf8')
    const js = readFileSync(resolve(root, 'src/panel/app.js'), 'utf8')

    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.id, 'delivery-desk')
    assert.equal(manifest.name, 'Delivery Desk')
    assert.equal(manifest.version, '0.3.10')
    assert.equal(manifest.execution, 'trusted-worker')
    assert.equal(manifest.publisher, undefined)

    // No secret setting keys in manifest
    const settingKeys = manifest.contributes.settings.map((s: { key: string }) => s.key)
    for (const key of settingKeys) {
      assert.ok(!/token|secret|password|apikey/i.test(key), `unexpected secret setting key: ${key}`)
    }

    const privateHttpSetting = manifest.contributes.settings.find((s: { key: string }) => s.key === 'allowPrivateHttp')
    assert.ok(privateHttpSetting)
    assert.equal(privateHttpSetting.default, false)
    assert.match(privateHttpSetting.description, /not encrypted/i)
    assert.match(privateHttpSetting.description, /trusted network|VPN/i)
    assert.match(privateHttpSetting.description, /prefer HTTPS/i)

    const kerjanEnabledSetting = manifest.contributes.settings.find((s: { key: string }) => s.key === 'kerjanEnabled')
    assert.ok(kerjanEnabledSetting)
    assert.match(kerjanEnabledSetting.description, /whoami/)

    assert.ok(html.includes('lang="en"'))
    assert.ok(html.includes('Delivery Desk v0.3.10'))
    assert.ok(!/https?:\/\//i.test(html)) // zero external CDNs

    // Responsive container query breakpoints covering 320px - 820px
    assert.ok(css.includes('container: app / inline-size'))
    assert.ok(css.includes('max-width: 720px'))
    assert.ok(css.includes('max-width: 614px'))
    assert.ok(css.includes('max-width: 440px'))
    assert.ok(css.includes('max-width: 350px'))
    assert.ok(css.includes('prefers-reduced-motion'))

    // Safe UI code practices: no eval, no inline onclick handlers, no blocking modal dialogs (blocked by Orca iframe sandbox), opt-in log default false
    assert.ok(!/\beval\s*\(/.test(js))
    assert.ok(!/\bnew\s+Function\b/.test(js))
    assert.ok(!/\bonclick\s*=/.test(js))
    for (const file of ['index.html', 'styles.css', 'app.js']) {
      const text = readFileSync(resolve(root, 'src/panel', file), 'utf8')
      assert.ok(!/\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/.test(text), `src/panel/${file} must not call confirm(), alert(), or prompt()`)
    }
    assert.ok(js.includes('includeLog: false'))
    assert.ok(js.includes('Copy prompt'))
    assert.ok(js.includes('Send to Orca'))
    assert.ok(js.includes('delivery.notify'))
    assert.ok(js.includes('Mismatch'))
    assert.ok(js.includes('Demo'))
    // Six original generic inline SVG icons, no brand logo paths.
    for (const p of ['kerjan', 'gitlab', 'jenkins', 'jira', 'linear', 'github']) {
      assert.ok(js.includes(`${p}:`), `missing generic icon definition for ${p}`)
    }
    assert.ok(!js.includes('#fc6d26'), 'brand logo color must not remain')
    assert.ok(!js.includes('MARK_LETTERS'), 'letter placeholders must be replaced with SVG icons')
  })

  test('no real credentials, private keys, or non-synthetic HTTP URLs appear in source/fixtures', () => {
    const files = [
      'orca-plugin.json',
      'src/protocol.ts',
      'src/worker.ts',
      'src/core/demo.ts',
      'src/core/orcaBridge.ts',
      'src/panel/app.js'
    ]
    const forbidden = [
      new RegExp(['gl', 'pat-'].join('') + '[A-Za-z0-9]{15,}'),
      new RegExp(['gh', 'p_'].join('') + '[A-Za-z0-9]{20,}'),
      new RegExp(['xo', 'xb-'].join('') + '[A-Za-z0-9-]{20,}'),
      /BEGIN [A-Z ]*PRIVATE KEY/,
      /https?:\/\/(?!localhost|127\.0\.0\.1|\[::1\]|gitlab\.com|orca\.stably\.ai|github\.com\/oddieradhie|docs\.gitlab\.com|www\.jenkins\.io|docs\.github\.com|id\.atlassian\.com|linear\.app\/docs|[a-z0-9.-]*example\.invalid)[^\s"'`)]+/i
    ]
    for (const rel of files) {
      const text = readFileSync(resolve(root, rel), 'utf8')
      for (const re of forbidden) {
        assert.ok(!re.test(text), `forbidden pattern ${re} found in ${rel}`)
      }
    }
  })

  test('version is the same in package.json, manifest, protocol, panel title, loading label and status tooltip', () => {
    const version = '0.3.10'
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
    const manifest = JSON.parse(readFileSync(resolve(root, 'orca-plugin.json'), 'utf8'))
    const protocol = readFileSync(resolve(root, 'src/protocol.ts'), 'utf8')
    const html = readFileSync(resolve(root, 'src/panel/index.html'), 'utf8')
    const js = readFileSync(resolve(root, 'src/panel/app.js'), 'utf8')
    assert.equal(pkg.version, version)
    assert.equal(manifest.version, version)
    assert.ok(protocol.includes(`APP_VERSION = '${version}'`))
    assert.ok(protocol.includes(`APP_VERSION_LABEL = 'v${version}'`))
    assert.ok(html.includes(`Delivery Desk v${version}`))
    assert.ok(js.includes(`Loading Delivery Desk v${version}`))
    assert.ok(manifest.contributes.statusBarItems[0].tooltip.includes(`v${version}`))
    assert.ok(pkg.description.includes(`v${version}`))
    assert.ok(!/v0\.1\.0/.test(JSON.stringify([pkg.description, manifest.description, html, js])))
  })
})
