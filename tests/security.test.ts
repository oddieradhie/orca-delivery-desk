import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  escapeHtml,
  extractLogTail,
  isPrivateIpv4Literal,
  isSameOrigin,
  redactSecrets,
  sanitizeErrorMessage,
  truncateText,
  validateExternalLink,
  validateServiceUrl
} from '../src/core/security'

describe('security helpers', () => {
  test('redacts tokens, headers, URL credentials, and private keys', () => {
    const fakeGitlabTok = ['glpat', 'fake1234567890abcdef'].join('-')
    const fakeKeyHeader = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
    const fakeKeyFooter = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
    const sample = [
      'Authorization: Bearer super_secret_token_value_12345',
      `PRIVATE-TOKEN: ${fakeGitlabTok}`,
      `leaked=${fakeGitlabTok}`,
      'https://reader:mySecretPass@ci.example.invalid/job/demo',
      'api_token="topsecretvalue999"',
      `${fakeKeyHeader}\nabc\n${fakeKeyFooter}`,
      'plain line ok'
    ].join('\n')

    const redacted = redactSecrets(sample, ['extraSecret9876'])
    assert.ok(!redacted.includes('super_secret_token_value_12345'))
    assert.ok(!redacted.includes(fakeGitlabTok))
    assert.ok(!redacted.includes('mySecretPass'))
    assert.ok(!redacted.includes('topsecretvalue999'))
    assert.ok(!redacted.includes('RSA PRIVATE KEY'))
    assert.ok(!redacted.includes('DISAMARKAN'))
    assert.ok(redacted.includes('[REDACTED]'))
    assert.ok(redacted.includes('[REDACTED TOKEN]'))
    assert.ok(redacted.includes('[REDACTED PRIVATE KEY]'))
    assert.ok(redacted.includes('plain line ok'))
  })

  test('does not redact bare HTTP method words after token label, while still redacting real values', () => {
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
    for (const m of methods) {
      const line = `Refresh token: ${m} /api/v1/auth/refresh`
      assert.equal(redactSecrets(line), line, `HTTP method ${m} should remain readable`)
    }
    assert.equal(redactSecrets('Refresh token: POST_secret_123 /api'), 'Refresh token: [REDACTED] /api')
    assert.equal(redactSecrets('api_token=realSecretValue99'), 'api_token=[REDACTED]')
    assert.equal(redactSecrets('password=POST99'), 'password=[REDACTED]')
  })

  test('redacts extra explicit secret values and ANSI codes in log tail', () => {
    const raw = '\u001b[31mFAIL\u001b[0m TestExport token=myCustomTokenValue123\nAll done'
    const tail = extractLogTail(raw, 10, 500, ['myCustomTokenValue123'])
    assert.ok(!tail.includes('myCustomTokenValue123'))
    assert.ok(!tail.includes('\u001b['))
    assert.ok(tail.includes('FAIL'))
  })

  test('sanitizes and bounds error messages', () => {
    const msg = sanitizeErrorMessage(new Error('HTTP 401 Bearer abcdef1234567890 ' + 'x'.repeat(350)))
    assert.ok(!msg.includes('abcdef1234567890'))
    assert.ok(msg.length <= 260)
  })

  test('validates service URLs safely', () => {
    assert.equal(validateServiceUrl('https://gitlab.example.invalid/').ok, true)
    assert.equal(validateServiceUrl('https://gitlab.example.invalid/').url, 'https://gitlab.example.invalid')
    assert.equal(validateServiceUrl('http://gitlab.example.invalid').ok, false)
    assert.equal(validateServiceUrl('http://127.0.0.1:8080', { allowLocalHttp: false }).ok, false)
    assert.equal(validateServiceUrl('http://127.0.0.1:8080', { allowLocalHttp: true }).ok, true)
    assert.equal(validateServiceUrl('http://localhost:3000', { allowLocalHttp: true }).ok, true)
    assert.equal(validateServiceUrl('https://user:pass@gitlab.example.invalid').ok, false)
    assert.equal(validateServiceUrl('javascript:alert(1)').ok, false)
    assert.equal(validateServiceUrl('file:///etc/passwd').ok, false)
  })

  test('validates external links and blocks synthetic example.invalid or unsafe schemes', () => {
    assert.equal(validateExternalLink('https://gitlab.com/group/project/-/merge_requests/1'), 'https://gitlab.com/group/project/-/merge_requests/1')
    assert.equal(validateExternalLink('https://gitlab.example.invalid/demo'), undefined)
    assert.equal(validateExternalLink('javascript:alert(1)'), undefined)
    assert.equal(validateExternalLink('data:text/html,hi'), undefined)
    assert.equal(validateExternalLink('https://user:pass@gitlab.com/a'), undefined)
  })

  test('checks same-origin guard and escapes HTML', () => {
    assert.equal(isSameOrigin('https://ci.example.invalid/a', 'https://ci.example.invalid/b'), true)
    assert.equal(isSameOrigin('https://ci.example.invalid/a', 'https://evil.example.invalid/b'), false)
    assert.equal(escapeHtml('<script>"x\'&</script>'), '&lt;script&gt;&quot;x&#39;&amp;&lt;/script&gt;')
  })

  test('validates private HTTP RFC1918 IPv4 boundaries and keeps flags independent', () => {
    const allowedPrivate = [
      'http://10.0.0.0',
      'http://10.0.0.1:8080/',
      'http://10.255.255.255:8080/jenkins/',
      'http://172.16.0.0',
      'http://172.16.0.1:8080/',
      'http://172.31.255.255:8080',
      'http://192.168.0.0',
      'http://192.168.1.25:8080/',
      'http://192.168.255.255'
    ]
    for (const url of allowedPrivate) {
      assert.equal(validateServiceUrl(url, { allowPrivateHttp: true, allowLocalHttp: false }).ok, true, `private on: ${url}`)
      assert.equal(validateServiceUrl(url, { allowPrivateHttp: false, allowLocalHttp: false }).ok, false, `both off: ${url}`)
      assert.equal(validateServiceUrl(url, { allowPrivateHttp: false, allowLocalHttp: true }).ok, false, `local only: ${url}`)
      assert.equal(validateServiceUrl(url, { allowPrivateHttp: true, allowLocalHttp: true, httpsOnly: true }).ok, false, `httpsOnly: ${url}`)
    }

    const trailing = validateServiceUrl('http://10.0.0.1:8080/', { allowPrivateHttp: true })
    assert.equal(trailing.url, 'http://10.0.0.1:8080')
    assert.equal(trailing.origin, 'http://10.0.0.1:8080')
    const subPath = validateServiceUrl('http://192.168.1.25:8080/jenkins///', { allowPrivateHttp: true })
    assert.equal(subPath.url, 'http://192.168.1.25:8080/jenkins')
    assert.equal(subPath.origin, 'http://192.168.1.25:8080')

    // Loopback remains strictly governed by allowLocalHttp, never allowPrivateHttp
    for (const loopback of ['http://127.0.0.1:8080', 'http://localhost:3000', 'http://[::1]:8080']) {
      assert.equal(validateServiceUrl(loopback, { allowPrivateHttp: true, allowLocalHttp: false }).ok, false, `private only: ${loopback}`)
      assert.equal(validateServiceUrl(loopback, { allowPrivateHttp: false, allowLocalHttp: true }).ok, true, `local only: ${loopback}`)
      assert.equal(validateServiceUrl(loopback, { allowPrivateHttp: true, allowLocalHttp: true, httpsOnly: true }).ok, false, `httpsOnly: ${loopback}`)
    }

    // HTTPS continues to work regardless of flags
    assert.equal(validateServiceUrl('https://jenkins.example.invalid:8443/').ok, true)
    assert.equal(validateServiceUrl('https://10.0.0.1:8443/').ok, true)
    assert.equal(validateServiceUrl('https://site-name.atlassian.net/', { httpsOnly: true }).ok, true)
  })

  test('rejects hostnames, alternate IP formats, userinfo, link-local, public IPs, and IPv6 for private HTTP', () => {
    const rejected = [
      // Boundary misses around RFC1918
      'http://9.255.255.255:8080',
      'http://11.0.0.0:8080',
      'http://172.15.255.255:8080',
      'http://172.32.0.0:8080',
      'http://192.167.255.255:8080',
      'http://192.169.0.0:8080',
      // Link-local, CGNAT, unspecified, public, invalid octets
      'http://169.254.169.254:8080',
      'http://169.254.1.1',
      'http://100.64.0.1:8080',
      'http://0.0.0.0:8080',
      'http://8.8.8.8:8080',
      'http://203.0.113.10:8080',
      'http://10.0.0.256:8080',
      // Hostnames and trailing dot
      'http://jenkins.internal:8080',
      'http://10.0.0.1.nip.io:8080',
      'http://10.0.0.1.:8080',
      'http://10.0.0.1.example.invalid:8080',
      // Alternate numeric IPv4 representations
      'http://012.0.0.1:8080',
      'http://10.00.0.1:8080',
      'http://192.168.01.1:8080',
      'http://0x0a000001:8080',
      'http://0x0a.0.0.1:8080',
      'http://167772161:8080',
      'http://10.1:8080',
      'http://192.168.1:8080',
      'http://%31%30.0.0.1:8080',
      // Userinfo and authority tricks
      'http://user:pass@10.0.0.1:8080',
      'http://user@10.0.0.1:8080',
      'http://@10.0.0.1:8080',
      'http://10.0.0.1\\@evil.example.invalid',
      'http://10.0.0.1\t:8080',
      // IPv6 (ULA, link-local, IPv4-mapped)
      'http://[fc00::1]:8080',
      'http://[fd00::1]:8080',
      'http://[fe80::1]:8080',
      'http://[::ffff:10.0.0.1]:8080',
      'http://[::1]:8080'
    ]
    for (const url of rejected) {
      assert.equal(
        validateServiceUrl(url, { allowPrivateHttp: true, allowLocalHttp: false }).ok,
        false,
        `expected rejection: ${url}`
      )
    }
    assert.equal(isPrivateIpv4Literal('10.0.0.1'), true)
    assert.equal(isPrivateIpv4Literal('010.0.0.1'), false)
    assert.equal(isPrivateIpv4Literal('127.0.0.1'), false)
    assert.equal(isPrivateIpv4Literal('169.254.1.1'), false)
    assert.equal(isPrivateIpv4Literal('::1'), false)
  })
})

describe('v0.3.10 fix round 1: truncateText', () => {
  test('a cut never leaves half of an emoji before the ellipsis', () => {
    const out = truncateText('ab\u{1F600}cd', 4)
    assert.equal(out, 'ab…')
    assert.doesNotMatch(out, /[\uD800-\uDBFF]/)
  })
})
