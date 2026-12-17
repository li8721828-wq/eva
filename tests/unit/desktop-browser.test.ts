import { expect, it } from 'vitest'
import { desktopBrowserUrl, recentUserBrowserUrl } from '../../src/shared/desktop-browser'
import { harnessBrowserTarget, parseHarnessBrowserAccess } from '../../src/shared/browser-access'

it('extracts address evidence independently of phrasing, without deciding whether to open', () => {
  const address = 'http://10.42.0.15/opensearch/app'
  const lookup = (content: string) => recentUserBrowserUrl([{ role: 'user', content }])?.href
  expect(lookup(`${address} 打开这个网站可以吗，用内置浏览器`)).toBe(address)
  expect(lookup(`不要打开 \`${address}\``)).toBe(address)
  expect(lookup('http://[::1]:8080/a?inline=true')).toBe('http://[::1]:8080/a?inline=true')
  expect(lookup('file:///C:/private.txt')).toBeUndefined()
  expect(lookup('http://alice:password@example.com')).toBeUndefined()
})

it('opens either protocol while limiting agent HTTP use to the explicit origin', () => {
  const target = desktopBrowserUrl('10.42.0.15:8080/opensearch')
  expect(target.href).toBe('http://10.42.0.15:8080/opensearch')
  expect(desktopBrowserUrl('example.com/dashboard').href).toBe('https://example.com/dashboard')
  expect(() => desktopBrowserUrl('javascript:alert(1)')).toThrow()
  expect(harnessBrowserTarget(target.href, { requestedOrigin: target.origin })).toEqual(target)
  expect(() => harnessBrowserTarget('http://10.42.0.15:8081', { requestedOrigin: target.origin })).toThrow()
  expect(parseHarnessBrowserAccess({ requestedOrigin: target.origin })).toEqual({})
})

it('reuses a recent user address and rejects ambiguous or model-originated targets', () => {
  const past = [
    { role: 'user', content: '之前用 https://example.com' },
    { role: 'user', content: '地址是 [登录入口](http://10.42.0.15/sign-in)' },
    { role: 'assistant', content: 'http://example.org/alternate' },
    { role: 'tool', content: 'http://localhost:4444' },
  ]
  expect(recentUserBrowserUrl(past)?.href).toBe('http://10.42.0.15/sign-in')
  expect(recentUserBrowserUrl(past.slice(2))).toBeUndefined()
  expect(recentUserBrowserUrl([...past, { role: 'user', content: '两个入口 https://example.com 和 http://10.42.0.15/sign-in' }])).toBeUndefined()
})
