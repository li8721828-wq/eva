import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import { desktopBrowserAction, desktopBrowserOrigin, revealDesktopBrowser, showDesktopBrowser } from '../../src/main/services/desktop-browser-view'
import { AgentRunner } from '../../src/main/agent-engine/agent-runner'
import { ContextManager } from '../../src/main/agent-engine/context'
import { createLocalExecutionPolicy } from '../../src/main/services/execution-policy'
import { ToolRegistry, type ToolContext } from '../../src/main/tools'
import { closeHarnessBrowserSessions, createBrowserControlTools, openDesktopBrowser } from '../../src/main/tools/browser-control-tools'
import type { AgentConfig, AgentEvent } from '../../src/shared/types/agent'
import type { ChatChunk, ChatMessageInput, ToolDefinition } from '../../src/shared/types/provider'

app.setPath('userData', process.env.EVA_UI_CHECK_USER_DATA!)
const owner = 'harness-browser-fixture'

async function verifyLoginHandoff(host: BrowserWindow, browser: ReturnType<typeof createBrowserControlTools>[number], origin: string) {
  const direct = JSON.parse(await openDesktopBrowser(host, owner, new URL(origin)))
  assert.equal(desktopBrowserOrigin(host, owner), origin)
  const views = host.contentView.children.filter(view => 'webContents' in view)
  assert.equal(views.length, 1, 'page is attached to the Eva window')
  showDesktopBrowser(host, owner, { x: 690, y: 100, width: 420, height: 520 })
  assert.deepEqual(views[0].getBounds(), { x: 690, y: 100, width: 420, height: 520 })
  showDesktopBrowser(host, null, null)
  assert.equal(revealDesktopBrowser(host, 'different-chat'), undefined)
  assert.equal(revealDesktopBrowser(host, owner), origin + '/')
  assert.equal(host.contentView.children.filter(view => 'webContents' in view)[0], views[0], 'login handoff keeps the existing page')

  const embeddedContext = { conversationId: owner, workspacePath: '', browserWindow: host, harnessBrowserAccess: {},
    fileService: {} as never, terminalService: {} as never } satisfies ToolContext
  const page = await browser.execute({ action: 'current' }, embeddedContext)
  assert(typeof page !== 'string' && JSON.parse(page.content).browserSessionId === direct.browserSessionId, 'agent inspects the embedded page')
  const reused = JSON.parse(await openDesktopBrowser(host, owner, new URL(origin + '/second')))
  assert.equal(reused.browserSessionId, direct.browserSessionId, 'address navigation reuses the current browser page')
  desktopBrowserAction(host, owner, 'close')
  assert.equal(host.contentView.children.filter(view => 'webContents' in view).length, 0)
}

async function run() {
  const screenshotPaths = new Set<string>()
  const host = new BrowserWindow({ width: 1200, height: 800, show: false })
  const server = http.createServer((request, response) => {
    if (request.url === '/opensearch/app') {
      response.writeHead(302, { location: '/opensearch/app/login' }).end()
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Harness browser fixture</title>
      <form><label>Project name <input id="name"></label>
      <button id="submit" type="submit">Save test value</button></form>
      <button id="result" type="button">Waiting for input</button>
      <script>let clicks = 0;
      document.querySelector('#result').addEventListener('click', event => {
        event.target.textContent = 'Clicked: ' + ++clicks;
      });
      document.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        document.querySelector('#result').textContent = 'Saved: ' + document.querySelector('#name').value;
      })</script>`)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const registry = new ToolRegistry()
    const [browser] = createBrowserControlTools()
    registry.register(browser)
    await verifyLoginHandoff(host, browser, origin)
    const handoffOnly = process.argv.includes('--handoff-only')
    const suppliedUrl = origin + '/opensearch/app'
    if (handoffOnly) {
      const context = { conversationId: owner, browserWindow: host, harnessBrowserAccess: {}, userBrowserUrl: suppliedUrl,
        workspacePath: '', fileService: {} as never, terminalService: {} as never } satisfies ToolContext
      await assert.rejects(browser.execute({ action: 'open', url: origin + '/different-path' }, context), /approved in this conversation/)
      await assert.rejects(browser.execute({ action: 'reveal' }, context), /no open browser page/)
    }
    const agent: AgentConfig = {
      id: 'fixture', name: 'Fixture', model: 'fixture', providerId: 'fixture', description: '',
      role: 'coder', systemPrompt: '', tools: ['browser_control'], temperature: 0,
      maxIterations: 20, isBuiltIn: false, createdAt: 0, updatedAt: 0,
    }
    const operations: string[] = []
    let sessionId: string | undefined
    let snapshot: string | undefined
    let screenshotArrived = false
    let step = 0
    let desktopView: unknown
    let shouldOpenPage = !handoffOnly
    const clickResult = () => ({ action: 'interact', interaction: 'click', browserSessionId: sessionId, snapshotId: snapshot, selector: '#result' })
    const actions: Array<() => Record<string, unknown>> = handoffOnly ? [
      () => ({ action: 'open', url: suppliedUrl }),
      () => ({ action: 'reveal' }),
      () => ({ action: 'current' }),
      clickResult,
      () => ({ action: 'current' }),
      clickResult,
      () => ({ action: 'current' }),
    ] : [
      () => ({ action: 'open', url: origin }),
      () => ({ action: 'observe', browserSessionId: sessionId }),
      () => ({ action: 'interact', browserSessionId: sessionId, snapshotId: snapshot, interaction: 'type', selector: '#name', text: 'Eva fixture' }),
      () => ({ action: 'observe', browserSessionId: sessionId }),
      () => ({ action: 'interact', browserSessionId: sessionId, snapshotId: snapshot, interaction: 'click', selector: '#submit', confirmSubmit: true }),
      () => ({ action: 'observe', browserSessionId: sessionId }),
      () => ({ action: 'observe_visual', browserSessionId: sessionId }),
    ]
    const fullAccessPolicy = createLocalExecutionPolicy({ toolApproval: { policy: 'paranoid', timeoutMs: 1000 } }, {
      conversationId: owner,
      conversation: { permissionLevel: 'full-access' },
      window: host,
      onRequested: () => { throw new Error('Full-access browsing unexpectedly requested approval.') },
    })
    const runner = new AgentRunner({
      executionEngine: { id: 'deepseek-harness', nodePath: process.env.EVA_BROWSER_TEST_NODE! },
      nativeSessionRoot: path.join(app.getPath('userData'), 'native-sessions'),
      harnessBrowserAccess: handoffOnly ? {} : { localhostOrigin: origin },
      browserWindow: handoffOnly ? host : undefined,
      conversationId: owner,
      agentConfig: agent,
      provider: {
        id: 'fixture', name: 'Fixture', type: 'custom',
        supportsReasoning: () => false,
        async *chat(request: { messages: ChatMessageInput[]; tools: ToolDefinition[] }) {
          assert.deepEqual(request.tools.map(tool => tool.name), ['browser_control'])
          const previous = request.messages.findLast(message => message.role === 'tool')
          if (!shouldOpenPage) {
            assert.equal(host.contentView.children.length, 0, 'URL text alone did not navigate')
            yield { content: '好的。', finishReason: 'stop' } as ChatChunk
            return
          }
          if (handoffOnly) {
            const views = host.contentView.children.filter(view => 'webContents' in view)
            if (step === 0) {
              assert.equal(views.length, 0, 'the browser opens only after a model tool call')
              assert(request.messages.some(message => message.role === 'user' && message.content.includes(suppliedUrl + ' 打开这个网站可以吗')))
              assert((request.tools[0].parameters.properties?.action?.enum as string[]).includes('reveal'))
            } else if (step === 1) {
              assert.equal(views.length, 1, 'the SDK tool attached a real embedded page')
              desktopView = views[0]
              assert.equal(JSON.parse(previous!.content).url, suppliedUrl + '/login')
            } else if (step === 2) {
              assert.equal(views[0], desktopView, 'reveal preserves the loaded page')
              assert.deepEqual(JSON.parse(previous!.content), { visible: true })
            } else if ([3, 5, 7].includes(step)) {
              const result = JSON.parse(previous!.content)
              assert.equal(result.url, suppliedUrl + '/login')
              sessionId = result.browserSessionId
              snapshot = result.snapshotId
              if (step === 7) assert(result.elements.some((item: { label: string }) => item.label === 'Clicked: 2'))
            }
          } else if (previous && step <= 6) {
            const result = JSON.parse(previous.content)
            sessionId = result.browserSessionId
            snapshot = result.snapshotId
            if (step === 6) assert(result.elements.some((item: { label: string }) => item.label === 'Saved: Eva fixture'))
          }
          if (step === 7) screenshotArrived = request.messages.some(message =>
            message.images?.some(image => image.name === 'browser-viewport.png' && image.dataUrl?.startsWith('data:image/png;base64,')))
          const next = actions[step++]?.()
          yield (next ? {
            finishReason: 'tool_calls', toolCalls: [{ index: 0, id: 'browser-' + step, name: 'browser_control', arguments: JSON.stringify(next) }],
          } : { content: 'Fixture verified.', finishReason: 'stop' }) as ChatChunk
        },
      } as never,
      providerRegistry: { getModelCapabilities: () => ({ supportsVision: true, supportsTools: true, modelId: 'fixture', contextWindowTokens: 128_000 }) } as never,
      toolRegistry: registry, contextManager: new ContextManager(),
      workspacePath: '', fileService: {} as never, terminalService: {} as never,
      ...(handoffOnly ? fullAccessPolicy : { async requestToolApproval(request) {
        if (request.browserClick) operations.push(String(request.toolCall.arguments.interaction))
        return { approved: true }
      } }),
    })
    const events: AgentEvent[] = []
    if (handoffOnly) {
      for await (const event of runner.run({ messages: [], newMessage: {
        id: 'no-open', conversationId: owner, role: 'user', content: '不要打开 ' + suppliedUrl, timestamp: Date.now(),
      } })) {
        assert.notEqual(event.type, 'error', event.error)
        assert(!event.toolCall)
      }
      assert.equal(host.contentView.children.length, 0)
      shouldOpenPage = true
    }
    for await (const event of runner.run({ messages: [], newMessage: {
      id: 'fixture-turn', conversationId: owner, role: 'user',
      content: handoffOnly ? suppliedUrl + ' 打开这个网站可以吗，用内置浏览器，我来登录' : 'Verify the local form.', timestamp: Date.now(),
    } })) {
      events.push(event)
      for (const image of event.toolResult?.images ?? []) screenshotPaths.add(image.path)
    }
    assert.deepEqual(events.filter(event => event.type === 'error' || event.toolResult?.isError), [])
    if (handoffOnly) {
      assert.deepEqual(events.filter(event => event.toolCall).map(event => event.toolCall?.arguments.action), ['open', 'reveal', 'current', 'interact', 'current', 'interact', 'current'])
      assert(events.some(event => event.type === 'done' && event.content === 'Fixture verified.'))
      console.log('Harness and Electron verified HTTP navigation, login handoff and two full-access clicks without approval cards.')
      return
    }
    assert.deepEqual(operations, ['click'])
    assert.equal(events.filter(event => event.type === 'tool_result').length, 7)
    assert.equal(events.filter(event => event.nativeEvent?.type === 'tool_start' && event.nativeEvent.data?.implementation === 'eva-extension').length, 7)
    assert(screenshotArrived, 'vision-enabled provider received the actual screenshot from the SDK')
    const context = { conversationId: owner, workspacePath: '', harnessBrowserAccess: { localhostOrigin: origin },
      fileService: {} as never, terminalService: {} as never } satisfies ToolContext
    await assert.rejects(browser.execute({ action: 'open', url: 'http://127.0.0.1:' + (address.port === 65535 ? 65534 : address.port + 1) }, context), /approved in this conversation/)
    await assert.rejects(browser.execute({ action: 'observe', browserSessionId: sessionId }, { ...context, conversationId: 'another-chat' }), /different conversation/)
    const observation = await browser.execute({ action: 'observe', browserSessionId: sessionId }, context)
    assert(typeof observation !== 'string')
    await assert.rejects(browser.execute({ action: 'interact', browserSessionId: sessionId,
      snapshotId: JSON.parse(observation.content).snapshotId, interaction: 'click', selector: '#hidden-unobserved' }, context), /current page observation/)
    closeHarnessBrowserSessions(owner)
    await assert.rejects(browser.execute({ action: 'observe', browserSessionId: sessionId }, context), /not found/)
    assert.equal(screenshotPaths.size, 1)
    for (const image of screenshotPaths) assert.equal((await fs.readFile(image)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    console.log('Harness and Electron verified the local form, desktop action approval, audit events and screenshot.')
  } finally {
    closeHarnessBrowserSessions(owner)
    if (!host.isDestroyed()) host.destroy()
    for (const image of screenshotPaths) await fs.unlink(image)
    server.close()
  }
}

app.whenReady().then(run).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
