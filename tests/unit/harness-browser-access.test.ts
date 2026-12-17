import { expect, it } from 'vitest'
import { harnessBrowserTarget, parseHarnessBrowserAccess } from '../../src/shared/browser-access'
import { conversationPermissionsChanged } from '../../src/shared/conversation-permissions'

it('only allows the configured development origin and detects changes to the grant', () => {
  const access = parseHarnessBrowserAccess({ localhostOrigin: 'http://localhost:5173/' })!
  expect(access.localhostOrigin).toBe('http://localhost:5173')
  expect(harnessBrowserTarget('http://localhost:5173/app', access).pathname).toBe('/app')
  expect(harnessBrowserTarget('https://example.com/login', access).hostname).toBe('example.com')
  for (const url of ['http://localhost:5174', 'https://127.0.0.1', 'http://example.com', 'https://user@example.com', 'file:///C:/a']) {
    expect(() => harnessBrowserTarget(url, access)).toThrow()
  }
  expect(() => harnessBrowserTarget('http://localhost:5173', {})).toThrow()
  expect(() => parseHarnessBrowserAccess({ localhostOrigin: 'http://localhost:5173/path' })).toThrow()
  expect(conversationPermissionsChanged({}, { harnessBrowserAccess: access })).toBe(true)
  expect(conversationPermissionsChanged({ harnessBrowserAccess: access }, { harnessBrowserAccess: { ...access } })).toBe(false)
  expect(conversationPermissionsChanged({ harnessBrowserAccess: access }, { harnessBrowserAccess: {} })).toBe(true)
  expect(conversationPermissionsChanged({ harnessBrowserAccess: access }, { harnessBrowserAccess: null })).toBe(true)
})
