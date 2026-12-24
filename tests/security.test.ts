import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  escapeHtml,
  extractLogTail,
  isSameOrigin,
  redactSecrets,
  sanitizeErrorMessage,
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
    assert.ok(redacted.includes('plain line ok'))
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
})
