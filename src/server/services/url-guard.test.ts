import { describe, it, expect } from 'vitest'
import axios from 'axios'
import { assertSafeUrl, isBlockedAddress, safeLookup, safeRequestOptions, UnsafeUrlError } from './url-guard.js'

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true))

  it.each(['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false))
})

describe('assertSafeUrl', () => {
  it.each([
    'file:///etc/passwd', 'ftp://example.com/', 'data:text/html,hi', 'gopher://example.com/',
    'http://127.0.0.1/', 'http://[::1]:3000/', 'http://169.254.169.254/latest/meta-data/',
    'http://localhost:3000/', 'http://10.0.0.5/', 'not a url',
  ])('refuses %s', (url) => expect(() => assertSafeUrl(url)).toThrow(UnsafeUrlError))

  it.each(['https://example.com/privacy', 'http://example.org/'])('allows %s', (url) =>
    expect(() => assertSafeUrl(url)).not.toThrow())
})

describe('safeLookup', () => {
  it('refuses hostnames that resolve to loopback', async () => {
    await expect(safeLookup('localhost', {})).rejects.toThrow(UnsafeUrlError)
  })
})

describe('safeRequestOptions.beforeRedirect', () => {
  it('refuses redirects to internal addresses', () => {
    expect(() => safeRequestOptions.beforeRedirect({ href: 'http://169.254.169.254/' })).toThrow(UnsafeUrlError)
  })
})

describe('axios integration', () => {
  it('fails a request whose hostname resolves to loopback', async () => {
    await expect(
      axios.get('http://localhost.:9/', { ...safeRequestOptions, timeout: 2000 }),
    ).rejects.toThrow(/private or local address/)
  })
})
