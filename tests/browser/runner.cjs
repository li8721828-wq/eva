const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
app.setPath('userData', process.env.EVA_UI_CHECK_USER_DATA)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  let win
  try {
    win = new BrowserWindow({
      width: 1100,
      height: 800,
      show: false,
      webPreferences: { backgroundThrottling: false, offscreen: true },
    })
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) console.error('Renderer:', message) })
    const run = async (code) => {
      try { return await win.webContents.executeJavaScript(code) }
      catch (error) { throw new Error(`UI script failed: ${code}`, { cause: error }) }
    }
    await win.loadURL(process.argv[2])
    for (let i = 0; i < 100 && !(await run('Boolean(window.uiReady)')); i++) await delay(100)
    assert.equal(await run('Boolean(window.uiReady)'), true, 'fixture loaded')
    const click = async (id) => {
      await run(`document.getElementById(${JSON.stringify(id)}).click()`)
      await delay(80)
    }
    const key = async (keyCode, modifiers = []) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      await delay(80)
    }
    const active = () => run('document.activeElement.id')
    await run("document.getElementById('open-dialog').focus()")
    await click('open-dialog')
    assert.equal(await run("document.querySelectorAll('[role=dialog]').length"), 1)
    await click('dialog-select')
    assert.equal(
      await run('document.activeElement.dataset.index'),
      '0',
      'selected option receives focus through portal'
    )
    await key('Down')
    assert.equal(await run('document.activeElement.dataset.index'), '2', 'arrows skip disabled options')
    await key('Return')
    assert.equal(await active(), 'dialog-select')
    assert.equal(await run("document.getElementById('dialog-select').textContent.includes('团队协作')"), true)
    await click('dialog-select')
    await key('Escape')
    assert.equal(await run("document.querySelectorAll('[role=listbox]').length"), 0)
    assert.equal(
      await run("document.querySelectorAll('[role=dialog]').length"),
      1,
      'Escape dismisses only the menu'
    )
    await click('dialog-select')
    await key('Tab')
    assert.equal(await active(), 'nested-dialog', 'Tab exits the menu into the next dialog control')
    await click('nested-dialog')
    assert.equal(
      await run(
        "new Set([...document.querySelectorAll('[role=dialog]')].map(x => x.getAttribute('aria-labelledby'))).size"
      ),
      2,
      'dialog title IDs are unique'
    )
    await key('Escape')
    assert.equal(await run("document.querySelectorAll('[role=dialog]').length"), 1)
    await run("document.getElementById('save-dialog').focus()")
    await key('Tab')
    assert.equal(
      await run("document.activeElement.closest('[role=dialog]') !== null"),
      true,
      'focus stays within the modal'
    )
    await key('Escape')
    assert.equal(await active(), 'open-dialog', 'closing restores the trigger')
    await click('open-dialog')
    await click('dialog-select')
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 5, y: 5, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 5, y: 5, button: 'left', clickCount: 1 })
    await delay(80)
    assert.equal(await run("document.querySelectorAll('[role=listbox]').length"), 0)
    assert.equal(
      await run("document.querySelectorAll('[role=dialog]').length"),
      1,
      'outside click dismisses one layer'
    )
    await key('Escape')
    for (const width of [900, 1100, 1440]) {
      win.setSize(width, 800)
      await delay(60)
      await click('edge-select')
      assert.equal(
        await run(
          "(() => { const r=document.querySelector('[role=listbox]').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight })()"
        ),
        true,
        'menu fits viewport'
      )
      await key('Escape')
    }
    assert.equal(
      await run(
        "(() => { const a=getComputedStyle(document.getElementById('composer')), b=getComputedStyle(document.getElementById('highlight')); return ['fontSize','fontFamily','lineHeight','fontWeight','letterSpacing'].every(k=>a[k]===b[k]) })()"
      ),
      true,
      'composer overlay matches text metrics'
    )
    const output = path.resolve('tmp/ui-check')
    fs.mkdirSync(output, { recursive: true })
    for (const theme of ['light', 'dark', 'starlight']) {
      await run(`window.setTestTheme(${JSON.stringify(theme)})`)
      await click('open-dialog')
      await click('dialog-select')
      await key('Home')
      await delay(150)
      assert.equal(
        await run('getComputedStyle(document.activeElement).animationName'),
        'none',
        'focus stays steady'
      )
      assert.equal(
        await run("getComputedStyle(document.getElementById('composer')).color"),
        'rgba(0, 0, 0, 0)',
        'highlighted textarea stays transparent in every theme'
      )
      fs.writeFileSync(path.join(output, `${theme}.png`), (await win.webContents.capturePage()).toPNG())
      await key('Escape')
      await key('Escape')
    }
    await win.loadURL(`${process.argv[2]}?page=settings`)
    for (let i = 0; i < 200 && !(await run('Boolean(window.uiReady)')); i++) await delay(100)
    assert.equal(await run('Boolean(window.uiReady)'), true, 'real Settings page loaded with isolated data')
    const settingsTab = async (name) => {
      const group = ['QQ 远程控制', '技能与服务', 'App Server'].includes(name) ? 'connections' : ['成本中心', '运行状态'].includes(name) ? 'diagnostics' : 'preferences'
      await run(`document.querySelector('[data-settings-group="${group}"]').click()`)
      await delay(80)
      await run(
        `[...document.querySelectorAll('[role=tab]')].find(x=>x.textContent.trim()===${JSON.stringify(name)}).click()`
      )
      await delay(120)
    }
    for (const width of [1200, 620]) {
      win.setSize(width, 900)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        for (const [name, page] of [
          ['通用', 'general'],
          ['模型', 'models'],
          ['QQ 远程控制', 'qq'],
        ]) {
          await settingsTab(name)
          assert.equal(
            await run(
              "document.querySelector('[role=tabpanel]').querySelectorAll('.settings-dialog__card').length"
            ),
            0,
            `${page} has no page or field card wrapper`
          )
          assert.equal(
            await run(
              "document.querySelector('[role=tabpanel]').scrollWidth <= document.querySelector('[role=tabpanel]').clientWidth"
            ),
            true,
            `${page} fits ${width}px`
          )
          if (page === 'general')
            assert.equal(
              await run(
                "document.querySelectorAll('.settings-general-page .settings-form-section').length===3 && [...document.querySelectorAll('.settings-general-page .settings-form-section')].every(x=>getComputedStyle(x).backgroundColor==='rgba(0, 0, 0, 0)' && getComputedStyle(x).borderLeftWidth==='0px')"
              ),
              true
            )
          if (page === 'models') {
            assert.equal(
              await run("document.querySelectorAll('.settings-dialog__provider-library-item').length"),
              3
            )
            assert.equal(
              await run(
                "getComputedStyle(document.querySelector('.settings-model-sections')).backgroundColor"
              ),
              'rgba(0, 0, 0, 0)'
            )
          }
          if (page === 'qq')
            assert.equal(
              await run("getComputedStyle(document.querySelector('.settings-qq-page')).backgroundColor"),
              'rgba(0, 0, 0, 0)'
            )
          await delay(100)
          fs.writeFileSync(
            path.join(output, `settings-${page}-${theme}-${width}.png`),
            (await win.webContents.capturePage()).toPNG()
          )
        }
      }
    }
    await settingsTab('模型')
    await run("document.querySelector('.settings-dialog__provider-library-edit').click()")
    await delay(120)
    assert.equal(
      await run("document.querySelectorAll('[role=dialog]').length"),
      1,
      'connection editor still opens'
    )
    const visionSwitch = (name) => `document.querySelector('[role=switch][aria-label="图片识别 · ${name}"]')`
    const visual = visionSwitch('Visual Alias')
    const textOnly = visionSwitch('DeepSeek Chat')
    assert.equal(await run(`${visual}.checked`), true, 'provider-declared image input is enabled by default')
    assert.equal(await run(`${textOnly}.checked`), false, 'text routes default to off')
    assert.equal(await run("Array.from(document.querySelectorAll('.settings-dialog__model-option')).every(row=>row.querySelectorAll('[role=switch]').length===1)"), true, 'every listed model has an image input switch, including the default model')
    assert.equal(await run(`document.querySelectorAll('[role=switch][aria-label="图片识别 · DeepSeek Chat"]').length`), 1, 'default model has one switch')
    await run(`${visual}.click()`)
    assert.equal(await run(`${visual}.closest('.settings-dialog__model-option').querySelector('.settings-dialog__model-select input').checked`), true, 'switch does not unselect the model')
    await run(`${textOnly}.click()`)
    const budget = `document.querySelector('input[aria-label="输出预算 · DeepSeek Chat"]')`
    assert.equal(await run(`${budget}.placeholder`), '自动')
    assert.equal(await run(`${budget}.value`), '', 'auto does not populate a hidden legacy budget')
    assert.match(await run("document.querySelector('input[aria-label=\"输出预算 · Visual Alias\"]').parentElement.textContent"), /请求上限 由模型服务决定/)
    fs.writeFileSync(path.join(output, 'settings-model-output-auto.png'), (await win.webContents.capturePage()).toPNG())
    assert.equal(await run(`${budget}.parentElement.textContent.includes('上游 32,768')`), true)
    await run(`{ const input = ${budget}; input.value = '65536'; input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) }`)
    await delay(80)
    assert.match(await run(`${budget}.parentElement.textContent`), /请求上限 32,768/)
    await run("[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent.trim()==='保存连接').click()")
    await delay(120)
    assert.equal(await run("window.settingsWrites.some(({key,value})=>key==='provider' && value.models.find(x=>x.id==='visual-alias').capabilities.visionEnabled===false && value.models.find(x=>x.id==='deepseek-chat').capabilities.visionEnabled===true)"), true, 'both image input choices reach persistence')
    await run("document.querySelector('.settings-dialog__provider-library-edit').click()")
    await delay(120)
    assert.equal(await run(`${visual}.checked`), false, 'explicit off persists when reopened')
    assert.equal(await run(`${textOnly}.checked`), true, 'explicit on persists when reopened')
    assert.equal(await run(`${budget}.value`), '65536', 'the budget override is preserved after saving')
    await key('Escape')
    await settingsTab('通用')
    for (const [label, id] of [['Pi Agent', 'pi'], ['DeepSeek Harness', 'deepseek-harness'], ['Eva', 'eva']]) {
      await click('execution-engine')
      await run(`[...document.querySelectorAll('[role=option]')].find(x=>x.textContent.trim()===${JSON.stringify(label)}).click()`)
      await delay(60)
      if (id !== 'eva') assert.equal(await run("Boolean(document.getElementById('execution-engine-node'))"), true)
      if (id !== 'eva') {
        assert.equal(await run("document.getElementById('execution-engine-output').value"), '', 'native auto no longer displays an implicit 16384')
        if (id === 'deepseek-harness') {
          await run("document.getElementById('execution-engine-output').scrollIntoView({block:'center'})")
          fs.writeFileSync(path.join(output, 'settings-native-output-auto.png'), (await win.webContents.capturePage()).toPNG())
        }
        await run("(()=>{const input=document.getElementById('execution-engine-output');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'393216');input.dispatchEvent(new Event('input',{bubbles:true}))})()")
        await delay(40)
        await run("[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存执行引擎').click()")
        await delay(80)
        assert.equal(await run("window.settingsWrites.filter(x=>x.key==='executionEngine').at(-1).value.maxOutputTokens"), 393216, 'an explicit budget is not rejected by the old 131072 UI ceiling')
        await run("(()=>{const input=document.getElementById('execution-engine-output');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))})()")
        await delay(40)
      }
      await run("[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存执行引擎').click()")
      await delay(80)
      assert.equal(await run(`window.settingsWrites.some(x=>x.key==='executionEngine' && x.value.id===${JSON.stringify(id)})`), true, 'engine selection reaches persistence')
      if (id !== 'eva') assert.equal(await run("window.settingsWrites.filter(x=>x.key==='executionEngine').at(-1).value.maxOutputTokens===undefined"), true, 'clearing the native output budget persists auto')
    }
    await click('execution-engine')
    await run("[...document.querySelectorAll('[role=option]')].find(x=>x.textContent.trim()==='Pi Agent').click(); window.engineSaveFails=true")
    await delay(60)
    await run("[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存执行引擎').click()")
    await delay(80)
    assert.equal(await run("document.getElementById('execution-engine').textContent.includes('Pi Agent') && document.querySelector('[role=alert]').textContent.includes('Engine save failed') && !document.getElementById('execution-engine-title').parentElement.textContent.includes('已保存')"), true, 'failed save keeps the selected draft and reports the error')
    await run('window.engineSaveFails=false')
    await run("document.querySelectorAll('.settings-theme-option')[0].click()")
    await delay(50)
    assert.equal(
      await run(
        "document.querySelector('.settings-theme-option[aria-pressed=true]').textContent.includes('晨雾') && window.settingsWrites.some(x=>x.key==='theme' && x.value==='light')"
      ),
      true,
      'theme tiles keep the persisted theme selection'
    )
    await click('network-mode')
    await run(
      "[...document.querySelectorAll('[role=option]')].find(x=>x.textContent.trim()==='手动代理').click()"
    )
    await delay(50)
    await run(
      "(() => { const x=document.getElementById('network-proxy'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(x,'http://127.0.0.1:7890'); x.dispatchEvent(new Event('input',{bubbles:true})); })()"
    )
    await run(
      "[...document.querySelectorAll('[role=tabpanel] button')].find(x=>x.textContent.trim()==='应用网络设置').click()"
    )
    await delay(100)
    assert.equal(
      await run(
        "window.settingsWrites.some(x=>x.key==='network' && x.value.mode==='manual' && x.value.proxyRules==='http://127.0.0.1:7890')"
      ),
      true,
      'manual proxy fields remain connected to network saving'
    )
    await settingsTab('QQ 远程控制')
    await run("document.querySelector('.settings-connection-environment input').click()")
    await run(
      "(() => { const x=document.getElementById('qq-app-id'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(x,'updated-demo-app'); x.dispatchEvent(new Event('input',{bubbles:true})); })()"
    )
    await run(
      "[...document.querySelectorAll('[role=tabpanel] button')].find(x=>x.textContent.trim()==='保存').click()"
    )
    await delay(100)
    assert.equal(
      await run(
        "window.settingsWrites.some(x=>x.key==='qq' && x.value.appId==='updated-demo-app' && x.value.defaultWorkspaceId==='project' && x.value.sandbox===true && x.value.appSecret===undefined)"
      ),
      true,
      'QQ values still reach the save handler'
    )
    win.setSize(1200, 900)
    await settingsTab('通用')
    await run(
      "window.setQqScenario('error'); window.setQqScenario('missing-workspace'); window.setTestTheme('light')"
    )
    await settingsTab('QQ 远程控制')
    assert.equal(await run("document.querySelector('.settings-connection-status').dataset.state"), 'error')
    assert.equal(
      await run(
        "document.querySelector('.settings-connection-detail').textContent.includes('QQ 未返回访问令牌')"
      ),
      true,
      'connection errors have actionable local-language guidance'
    )
    assert.equal(
      await run(
        "document.getElementById('qq-workspace').textContent.includes('所选项目已不可用') && !document.getElementById('qq-workspace').textContent.includes('removed-project-id')"
      ),
      true,
      'missing projects never display an internal ID as the project name'
    )
    fs.writeFileSync(
      path.join(output, 'settings-qq-error-light-1200.png'),
      (await win.webContents.capturePage()).toPNG()
    )
    for (const theme of ['dark', 'starlight']) {
      await run(`window.setTestTheme(${JSON.stringify(theme)})`)
      await delay(80)
      fs.writeFileSync(
        path.join(output, `settings-qq-error-${theme}-1200.png`),
        (await win.webContents.capturePage()).toPNG()
      )
    }
    assert.equal(await run("[...document.querySelectorAll('.settings-qq-main button')].find(x=>x.textContent.includes('保存并连接')).disabled"), true, 'unavailable project prevents connection')
    assert.equal(await run("document.querySelector('.settings-setup-issues').textContent.includes('选择可用项目')"), true)
    await run("document.querySelector('.settings-setup-issues button').click()")
    assert.equal(await active(), 'qq-workspace', 'setup guidance focuses the field that needs repair')
    await settingsTab('模型')
    await run("[...document.querySelectorAll('.settings-model-pools button')].find(x=>x.textContent.trim()==='新建模型池').click()")
    await delay(80)
    await run('window.failPoolSave=true')
    await run("[...document.querySelectorAll('.settings-model-pools button')].find(x=>x.textContent.trim()==='保存模型池').click()")
    await delay(100)
    assert.equal(await run("document.querySelector('.settings-model-pools [role=alert]').textContent.includes('修改已保留')"), true, 'model pool save failures remain visible')
    assert.equal(await run("document.querySelector('.settings-model-pools input').value.length>0"), true)
    await run('window.failPoolSave=false')
    await settingsTab('成本中心')
    assert.equal(await run("document.querySelector('.cost-metric').textContent.includes('尚未估算')"), true, 'missing prices are not shown as zero')
    assert.equal(await run("document.querySelector('.cost-panel--trend svg')===null"), true, 'missing prices do not draw a zero cost line')
    await run("window.costScenario='zero'; [...document.querySelectorAll('.cost-center button')].find(x=>x.textContent.trim()==='刷新').click()")
    await delay(120)
    assert.equal(await run("document.querySelector('.cost-metric').textContent.includes('¥0.0000')"), true, 'an explicit zero remains a valid price')
    await run('window.costScenario=undefined')
    await settingsTab('长期记忆')
    await run("document.querySelector('input[role=switch]').focus()")
    await key('Space')
    assert.equal(await run("window.settingsWrites.some(x=>x.key==='memory' && x.value.learningEnabled===false)"), true, 'shared switch retains native keyboard behavior')
    for (const width of [1200, 620]) {
      win.setSize(width, 900)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        await delay(350)
        for (const [name, page] of [['智能体', 'agents'], ['技能与服务', 'services'], ['成本中心', 'cost'], ['运行状态', 'runtime'], ['长期记忆', 'memory'], ['App Server', 'server']]) {
          await settingsTab(name)
          assert.equal(await run("(() => {const p=document.querySelector('[role=tabpanel]');return p.scrollWidth<=p.clientWidth+1})()"), true, `${page} fits ${width}px`)
          if (page==='services') assert.equal(await run("[...document.querySelectorAll('.settings-technical-details')].every(x=>!x.open)"), true, 'technical implementation details start collapsed')
          if (page==='runtime') assert.equal(await run("document.querySelector('[role=tabpanel]').textContent.includes('历史异常')"), true)
          fs.writeFileSync(path.join(output, `settings-${page}-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
        }
      }
    }
    await win.loadURL(`${process.argv[2]}?page=purposes`)
    for (let i = 0; i < 100 && !(await run('Boolean(window.purposeReady)')); i++) await delay(100)
    assert.equal(await run('Boolean(window.purposeReady)'), true)
    const purposeButton = async text => {
      await run(`[...document.querySelectorAll('.purpose-panel button')].find(x=>x.textContent.trim()===${JSON.stringify(text)}).click()`)
      await delay(100)
    }
    const purposeField = async (label, value) => {
      await run(`(() => { const x=[...document.querySelectorAll('.purpose-field')].find(x=>x.querySelector('span').textContent===${JSON.stringify(label)}).querySelector('input,textarea'); Object.getOwnPropertyDescriptor(x.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value').set.call(x,${JSON.stringify(value)}); x.dispatchEvent(new Event('input',{bubbles:true})); })()`)
      await delay(50)
    }
    await purposeButton('新建主线')
    await purposeField('主线名称', '保留的手工草稿')
    await purposeField('想完成什么？', '给订单增加部分退款，并确保重试幂等。')
    await purposeButton('AI 分析并填入')
    assert.equal(await run("[...document.querySelectorAll('.purpose-field')].find(x=>x.querySelector('span').textContent==='主线名称').querySelector('input,textarea').value"), '订单部分退款')
    assert.equal(await run("window.purposeWrites.filter(x=>x.action==='create').length"), 0, 'AI drafting does not save a purpose')
    assert.equal(await run("document.querySelector('.purpose-draft-notes textarea').value.includes('退款额度上限待确认')"), true)
    assert.equal(await run("window.purposeWrites.find(x=>x.action==='generateDraft').input.conversationId"), undefined, 'conversation source is opt-in')
    await purposeButton('撤回填入')
    assert.equal(await run("[...document.querySelectorAll('.purpose-field')].find(x=>x.querySelector('span').textContent==='主线名称').querySelector('input,textarea').value"), '保留的手工草稿')
    await run("document.querySelector('.purpose-assistant input[type=checkbox]').click()")
    await delay(50)
    await purposeButton('AI 分析并填入')
    assert.equal(await run("window.purposeWrites.filter(x=>x.action==='generateDraft').at(-1).input.conversationId"), 'current')
    await run('window.failPurposeDraft = true')
    await purposeButton('AI 分析并填入')
    assert.equal(await run("document.querySelector('.purpose-assistant [role=alert]').textContent.includes('原表单已保留')"), true)
    assert.equal(await run("[...document.querySelectorAll('.purpose-field')].find(x=>x.querySelector('span').textContent==='主线名称').querySelector('input,textarea').value"), '订单部分退款')
    await run('window.failPurposeDraft = false; window.delayPurposeDraft = true')
    await purposeButton('AI 分析并填入')
    assert.equal(await run("document.querySelector('.purpose-form > fieldset').disabled"), true)
    await purposeButton('取消分析')
    await run('window.completePurposeDraft()')
    await delay(80)
    assert.equal(await run("[...document.querySelectorAll('.purpose-field')].find(x=>x.querySelector('span').textContent==='主线名称').querySelector('input,textarea').value"), '订单部分退款', 'late model output cannot overwrite the form')
    await run('window.delayPurposeDraft = false')
    for (const width of [360, 620]) {
      win.setSize(width, 900)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        await delay(80)
        assert.equal(await run("(() => { const p=document.querySelector('.purpose-panel'); return p.scrollWidth<=p.clientWidth+1 })()"), true, 'AI draft form fits narrow panels')
        fs.writeFileSync(path.join(output, `purpose-draft-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
    }
    win.setSize(1200, 900)
    await purposeField('主线名称', '订单部分退款')
    await purposeField('目标', '支持部分退款与幂等重试，让同事可以从已验证的进度继续工作。')
    await purposeField('范围与约束', '沿用现有支付协议，不执行生产数据库迁移。')
    await purposeField('验收标准（每行一条）', '重复请求不会重复退款\n失败退款可以安全重试')
    await purposeField('里程碑（每行一项）', '退款接口与幂等处理\n集成验证与交付')
    await purposeButton('保存')
    assert.equal(await run("window.purposeWrites.some(x=>x.action==='create' && x.input.milestones.length===2)"), true)
    assert.equal(await run("window.purposeWrites.find(x=>x.action==='create').input.planningNotes.some(x=>x.includes('退款额度上限待确认'))"), true, 'unconfirmed planning notes survive saving')
    await purposeButton('关联当前会话')
    assert.equal(await run("document.querySelector('.purpose-panel').textContent.includes('当前会话已关联')"), true)
    await run('window.addHandoffConversations()')
    await purposeButton('记录交接')
    assert.equal(await run("document.querySelector('.purpose-form').textContent.includes('其他主线会话')"), false)
    await run("[...document.querySelectorAll('.purpose-form .purpose-ack input')].slice(0, 2).forEach(input => input.click())")
    await purposeButton('AI 生成交接草稿')
    assert.deepEqual(await run("window.purposeWrites.find(x=>x.action==='generateHandoffDraft').input.conversationIds"), ['current', 'checks'])
    assert.equal(await run("window.purposeWrites.find(x=>x.action==='generateHandoffDraft').input.includeExcerpts"), false)
    assert.equal(await run("window.purposeWrites.some(x=>x.action==='handoff')"), false, 'generation cannot persist a handoff')
    await purposeField('记忆内容', '经审阅，退款重试继续沿用现有协议。')
    await purposeButton('保存')
    assert.equal(await run("window.purposeWrites.find(x=>x.action==='handoff').input.memory[0].sources.length"), 2)
    assert.equal(await run("document.querySelector('[aria-label=主线记忆]').textContent.includes('经审阅，退款重试继续沿用现有协议。')"), true)
    await run('window.purposeChanged = true')
    await purposeButton('检查接手条件')
    assert.equal(await run("document.querySelector('.purpose-preflight').textContent.includes('代码已变化')"), true)
    assert.equal(await run("[...document.querySelectorAll('button')].find(x=>x.textContent==='在新会话继续').disabled"), true)
    await run("document.querySelector('.purpose-ack input').click()")
    await delay(50)
    await run('window.purposeLayout().setWorkspaceExpanded(true)')
    await purposeButton('在新会话继续')
    assert.equal(await run('window.purposeLayout().workspaceExpanded'), false, 'continuation reveals the new conversation composer')
    assert.equal(await run("window.purposeWrites.some(x=>x.action==='continue' && x.input.acknowledgeChanged===true)"), true)
    assert.equal(await run("window.purposeWrites.some(x=>x.action==='selected' && x.id==='continued')"), true)
    await purposeButton('编辑目标')
    await purposeField('目标', '一份保存失败后仍应保留的目标草稿')
    await purposeField('变更原因 / 验收说明', '补充退款边界')
    await run('window.failPurposeUpdate = true')
    await purposeButton('保存')
    assert.equal(await run("document.querySelector('[role=alert]').textContent.includes('Purpose changed')"), true)
    assert.equal(await run("[...document.querySelectorAll('textarea')].some(x=>x.value==='一份保存失败后仍应保留的目标草稿')"), true)
    await purposeButton('取消')
    await run('window.failPurposeUpdate = false')
    for (const width of [360, 620]) {
      win.setSize(width, 900)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        await delay(80)
        assert.equal(await run("(() => { const p=document.querySelector('.purpose-panel'); return p.scrollWidth<=p.clientWidth+1 })()"), true, 'purpose fits a narrow task panel')
        fs.writeFileSync(path.join(output, `purpose-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
    }

    await win.loadURL(`${process.argv[2]}?page=workspace`)
    // The real App imports more modules than the focused fixtures. Wait for
    // its actual readiness marker on cold Windows dev-server transforms.
    for (let i = 0; i < 1200 && !(await run('Boolean(window.uiReady)')); i++) await delay(100)
    await delay(300)
    assert.equal(await run('Boolean(window.uiReady)'), true, 'actual application workspace loaded')
    assert.deepEqual(await run('window.uiErrors'), [], 'workspace has no renderer errors')
    const deliveryQuery = (selector = '') => `document.querySelector('section[aria-label=流程导航]${selector ? ` ${selector}` : ''}')`
    const deliveryButton = text => run(`[...${deliveryQuery()}.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)}).click()`)
    const deliveryField = (selector, value) => run(`(() => { const field=${deliveryQuery(selector)}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)}); field.dispatchEvent(new Event('input',{bubbles:true})); })()`)
    assert.equal(await run(`Boolean(${deliveryQuery()})`), false, 'workflow does not occupy the conversation')
    await run("[...document.querySelectorAll('[role=tab]')].find(x=>x.textContent.trim()==='流程').click()")
    await delay(100)
    assert.match(await run(`${deliveryQuery()}.textContent`), /本会话还没有流程记录/)
    await run('window.startFixtureChatDelivery()')
    const deliveryStatus = `${deliveryQuery('[role=status]')}?.textContent`
    const deliveryPhase = async (expected, phase = deliveryStatus) => {
      for (let i = 0; i < 115 && await run(phase) !== expected; i++) await delay(40)
      assert.equal(await run(phase), expected)
    }
    await deliveryPhase('等待需求分析')
    const dashboardQuery = selector => `${deliveryQuery('.delivery-dashboard')}${selector ? `.querySelector(${JSON.stringify(selector)})` : ''}`
    assert.equal(await run(`${dashboardQuery()}.querySelectorAll('[data-node]').length`), 9, 'dashboard lists all real delivery nodes')
    assert.equal(await run(`${dashboardQuery('[aria-current=step]')}.dataset.node`), 'source')
    await run(`[...${deliveryQuery()}.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='执行历史').open=true`)
    for (let i=0;i<90 && !await run(`${deliveryQuery()}.textContent.includes('重试复核通过')`);i++) await delay(40)
    assert.match(await run(`${deliveryQuery()}.textContent`), /继续前的旧错误/)
    assert.match(await run(`${deliveryQuery()}.textContent`), /文档复核通过/)
    await deliveryButton('读取更早活动')
    assert.match(await run(`${deliveryQuery()}.textContent`), /older-source/)
    await run(`[...${deliveryQuery()}.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='执行历史').scrollIntoView({block:'start'})`)
    win.webContents.invalidate()
    await delay(120)
    fs.writeFileSync(path.join(output, 'complex-delivery-history.png'), (await win.webContents.capturePage()).toPNG())
    await run(`[...${deliveryQuery()}.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='执行历史').open=false`)
    await run(`${deliveryQuery()}.scrollTop=0`)
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__waiting')}.textContent`), /等待你选择代码基线/)
    await deliveryButton('选择代码基线')
    await run(`${dashboardQuery('[data-node=merge]')}.click()`)
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__inspect')}.textContent`), /本地合并/)
    assert.equal(await run('window.fixtureDeliveryMerge === undefined'), true, 'inspecting a future node cannot run it')
    await deliveryButton('跟随当前')
    assert.match(await run(`${deliveryQuery()}.textContent`), /检测到未提交改动/)
    assert.match(await run(`${deliveryQuery()}.textContent`), /src\/Refund.java/)
    assert.equal(await run(`[...${deliveryQuery()}.querySelectorAll('button')].some(x=>x.textContent.trim()==='开始需求分析')`), false)
    await deliveryButton('使用当前代码的隔离快照')
    await deliveryPhase('主流程 Agent 正在分析')
    assert.deepEqual(await run('window.fixtureDeliverySource.input.sourceChoice'), { mode: 'worktree', fingerprint: 'fixture-source' })
    assert.equal(await run(`Boolean(${deliveryQuery()}.closest('.task-workspace-note'))`), true, 'workflow lives in the right note')
    assert.equal(await run(`Boolean(document.querySelector('.chat-panel section[aria-label=流程导航]'))`), false, 'workflow is outside the chat')
    await run("window.advanceFixtureChatDelivery('checking-analysis')")
    await deliveryPhase('检查 Agent 正在复核')
    await run('window.setFixtureDeliveryActivity()')
    for (let i = 0; i < 80 && !await run(`Boolean(${dashboardQuery('.delivery-dashboard__live')})`); i++) await delay(40)
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__live')}.textContent`), /源码引用 3 · 已保存分块 2/)
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__live')}.textContent`), /保存产物分块/)
    await run(`${deliveryQuery()}.scrollTop=0`)
    win.webContents.invalidate()
    await delay(120)
    fs.writeFileSync(path.join(output, 'complex-delivery-dashboard-activity.png'), (await win.webContents.capturePage()).toPNG())
    await run('window.fixtureDeliveryReadFailures = 1')
    for (let i = 0; i < 65 && !await run(`${deliveryQuery()}.textContent.includes('刷新失败')`); i++) await delay(40)
    assert.match(await run(`${deliveryQuery()}.textContent`), /刷新失败，正在重试/)
    assert.equal(await run(deliveryStatus), '检查 Agent 正在复核', 'a failed refresh keeps the last known state with an explicit stale notice')
    await run("window.advanceFixtureChatDelivery('designing-solution')")
    await deliveryPhase('主流程 Agent 正在制定方案')
    assert.equal(await run(`${deliveryQuery()}.textContent.includes('刷新失败')`), false, 'polling recovers automatically')
    await run("window.advanceFixtureChatDelivery('creating-plan')")
    await deliveryPhase('主流程 Agent 正在制定规划')
    await run("window.advanceFixtureChatDelivery('defining-tasks')")
    await deliveryPhase('主流程 Agent 正在拆分任务')
    await run("window.advanceFixtureChatDelivery('tasks-passed')")
    await deliveryPhase('任务检查通过')
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__waiting')}.textContent`), /隔离测试配置/)
    // No stream event or button action: a background host starts a waiting run.
    await run("window.advanceFixtureChatDelivery('defining-tasks')")
    await deliveryPhase('主流程 Agent 正在拆分任务')
    await run("window.advanceFixtureChatDelivery('tasks-passed')")
    await deliveryPhase('任务检查通过')
    assert.equal(await run(`${dashboardQuery('[data-task="T-02"]')}.dataset.state`), 'pending')
    assert.match(await run(`${dashboardQuery('[data-task="T-03"]')}.textContent`), /等待 T-02/)
    const tasksDocument = `([...${deliveryQuery()}.querySelectorAll('details')].find(x=>x.querySelector('summary').textContent==='tasks.md'))`
    await run(`${tasksDocument}.querySelector('summary').click()`)
    assert.match(await run(`${tasksDocument}.querySelector('pre').textContent`), /T-02 约束重复回调记账/)
    assert.equal(await run('window.fixtureDeliveryExecution === undefined'), true, 'task approval does not start implementation implicitly')
    await run(`(() => {const select=${deliveryQuery('select')}; select.value='node-test'; select.dispatchEvent(new Event('change', {bubbles:true}));})()`)
    await deliveryField('input:not([type=checkbox])', 'src/refund.test.mjs')
    await run(`${deliveryQuery('input[type=checkbox]')}.click()`)
    await deliveryButton('开始隔离执行')
    await deliveryPhase('主流程 Agent 正在隔离执行')
    assert.equal(await run(`${dashboardQuery('[data-task="T-02"]')}.dataset.state`), 'running')
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__current-next')}.textContent`), /T-03/)
    const compactDeliveryBounds = win.getBounds()
    win.setSize(1400, 980)
    await delay(120)
    await deliveryButton('展开仪表盘')
    await deliveryPhase('主流程 Agent 正在隔离执行')
    assert.equal(await run('window.workspaceState().workspaceExpanded'), true)
    assert.equal(await run(`(() => { const p=${dashboardQuery('.delivery-dashboard__process')}.getBoundingClientRect(); const q=${dashboardQuery('.delivery-dashboard__queue')}.getBoundingClientRect(); return q.left>p.left && Math.abs(q.top-p.top)<4 })()`), true, 'expanded dashboard puts nodes and upcoming tasks side by side')
    win.webContents.invalidate()
    await delay(120)
    assert.equal(await run('window.workspaceState().workspaceExpanded'), true)
    fs.writeFileSync(path.join(output, 'complex-delivery-dashboard-expanded.png'), (await win.webContents.capturePage()).toPNG())
    await deliveryButton('收起仪表盘')
    win.setSize(compactDeliveryBounds.width, compactDeliveryBounds.height)
    await delay(120)
    await run('window.workspaceState().setRightPanelVisible(true)')
    await deliveryPhase('主流程 Agent 正在隔离执行')
    await run(`[...${dashboardQuery()}.querySelectorAll('button')].find(x=>x.textContent.startsWith('后续任务')).click()`)
    assert.equal(await run(`Boolean(${dashboardQuery('[data-task="T-01"]')})`), false, 'upcoming filter hides completed tasks')
    await run(`${dashboardQuery('[data-task="T-02"] summary')}.click()`)
    assert.match(await run(`${dashboardQuery('[data-task="T-02"]')}.textContent`), /src\/Refund.java/)
    await run(`${deliveryQuery()}.scrollTop=0`)
    fs.writeFileSync(path.join(output, 'complex-delivery-dashboard-live.png'), (await win.webContents.capturePage()).toPNG())
    await run("window.stepFixtureDelivery('tasks', 'T-03')")
    await deliveryPhase('running', `${dashboardQuery('[data-task="T-03"]')}?.dataset.state`)
    await run("window.stepFixtureDelivery('verification')")
    for (let i = 0; i < 65 && !await run(`${dashboardQuery('.delivery-dashboard__current')}.textContent.includes('验证冻结补丁')`); i++) await delay(40)
    assert.match(await run(`${dashboardQuery('.delivery-dashboard__current')}.textContent`), /验证冻结补丁/)
    assert.match(await run(`${dashboardQuery()}.textContent`), /本轮代码任务已执行/)
    assert.deepEqual(await run('window.fixtureDeliveryExecution.input.verification'), { kind: 'node-test', target: 'src/refund.test.mjs', isolated: true })
    await run("window.advanceDeliveryExecution('checking-execution')")
    await deliveryPhase('检查 Agent 正在复核实际补丁')
    await run("window.advanceDeliveryExecution('execution-passed')")
    await deliveryPhase('执行检查通过，待人工验收')
    await run("window.retryFixtureDelivery('execution-failed')")
    await deliveryPhase('执行失败')
    await run(`(() => { const s=${deliveryQuery('select[aria-label=恢复方式]')}; s.value='review'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`)
    await deliveryButton('仅重新复核')
    assert.equal(await run('window.fixtureDeliveryExecution.input.recovery'), 'review')
    await run("window.advanceDeliveryExecution('execution-passed')")
    await deliveryPhase('执行检查通过，待人工验收')
    await run("window.retryFixtureDelivery('execution-needs-changes')")
    await deliveryPhase('执行结果需要修订')
    assert.equal(await run(`[...${deliveryQuery()}.querySelectorAll('button')].find(x=>x.textContent.trim()==='修订选定任务').disabled`), true)
    await run(`${deliveryQuery('fieldset input[value="T-02"]')}.click()`)
    await deliveryButton('修订选定任务')
    assert.deepEqual(await run('window.fixtureDeliveryExecution.input.repairTaskIds'), ['T-02'])
    await run("window.advanceDeliveryExecution('execution-passed')")
    await deliveryPhase('执行检查通过，待人工验收')
    const executionDocument = `([...${deliveryQuery()}.querySelectorAll('details')].find(x=>x.querySelector('summary').textContent==='execution.md'))`
    await run(`${tasksDocument}.querySelector('summary').click(); ${executionDocument}.querySelector('summary').click()`)
    assert.match(await run(`${executionDocument}.querySelector('pre').textContent`), /补丁验证/)
    assert.match(await run(`${deliveryQuery()}.textContent`), /D:\/fixture\/changes.patch/)
    assert.equal(await run(`[...${deliveryQuery()}.querySelectorAll('button')].find(x=>x.textContent==='确认验收').disabled`), true)
    assert.equal(await run('window.fixtureDeliveryIntegration === undefined'), true, 'execution review does not start integration')
    await run(`${deliveryQuery('input[type=checkbox]')}.click()`)
    await deliveryButton('确认验收')
    await deliveryPhase('已人工验收')
    assert.deepEqual(await run('window.fixtureDeliveryAcceptance.verdict'), { outcome: 'accepted', confirmedIds: ['AC-01'] })
    assert.equal(await run('window.fixtureDeliveryIntegration === undefined'), true, 'manual acceptance does not start integration')
    await deliveryButton('运行合并前检查')
    const integrationStatus = `${deliveryQuery('section [role=status]')}?.textContent`
    await deliveryPhase('正在试应用并复跑验证…', integrationStatus)
    assert.equal(await run('window.fixtureDeliveryIntegration.acceptanceId'), 'acceptance-fixture')
    await run('window.advanceDeliveryIntegration()')
    await deliveryPhase('试应用及验证通过', integrationStatus)
    assert.equal(await run('window.fixtureDeliveryMerge === undefined'), true, 'a passing check does not merge')
    await deliveryButton('合并到本地分支')
    assert.equal(await run('window.fixtureDeliveryMerge === undefined'), true, 'opening confirmation does not merge')
    await deliveryButton('确认本地合并')
    await deliveryPhase('已合并到本地分支')
    assert.deepEqual(await run('window.fixtureDeliveryMerge'), { runId: await run('window.fixtureDeliveryExecution.input.runId'),
      acceptanceId: 'acceptance-fixture', targetCommit: 'b'.repeat(40), appliedPatchSha256: 'c'.repeat(64) })
    assert.match(await run(`${deliveryQuery()}.textContent`), /交付回执/)
    win.setSize(620, 900)
    await delay(100)
    await run('window.workspaceState().setRightPanelVisible(true)')
    assert.equal(await run(`(() => { const p=${deliveryQuery()}; return p.getBoundingClientRect().left>=0 && p.scrollWidth<=p.clientWidth+1 })()`), true, 'delivery details fit narrow windows')
    fs.writeFileSync(path.join(output, 'complex-delivery-details.png'), (await win.webContents.capturePage()).toPNG())
    await run("[...document.querySelectorAll('[role=tab]')].find(x=>x.textContent.trim()==='任务').click()")
    await delay(80)
    assert.equal(await run(`Boolean(${deliveryQuery()})`), false, 'tasks tab hides workflow navigation')
    await run("[...document.querySelectorAll('[role=tab]')].find(x=>x.textContent.trim()==='流程').click()")
    await deliveryPhase('已合并到本地分支')
    // The explicit composer command routes directly to trusted intake, without a chat/model turn.
    const composerInput = `document.querySelector('.chat-composer__textarea')`
    const setComposer = value => run(`window.chatState().setInputText(${JSON.stringify(value)})`)
    const sendComposer = () => run(`document.querySelector('[aria-label="Send message"]').click()`)
    await run('window.workspaceState().setRightPanelVisible(false)')
    await setComposer('/')
    await delay(80)
    assert.equal(await run(`Boolean([...document.querySelectorAll('button')].find(x=>x.textContent.includes('/delivery · 复杂需求生成')))`), true, 'slash menu offers complex delivery')
    win.webContents.invalidate()
    await delay(100)
    fs.writeFileSync(path.join(output, 'complex-delivery-command-menu.png'), (await win.webContents.capturePage()).toPNG())
    await run(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('/delivery · 复杂需求生成')).click()`)
    await delay(80)
    assert.equal(await run('window.chatState().inputText'), '/delivery ')
    assert.match(await run(`document.querySelector('[data-delivery-command]').textContent`), /填写需求.*文档/)
    assert.equal(await run('Boolean(window.fixtureDeliverySubmits)'), false, 'selection alone does not create a workflow')
    await sendComposer()
    await delay(80)
    assert.match(await run('window.chatState().error'), /请在 \/delivery 后填写需求/)
    assert.equal(await run('Boolean(window.fixtureDeliverySubmits)'), false, 'an empty command cannot create a workflow')
    win.webContents.invalidate()
    await delay(100)
    fs.writeFileSync(path.join(output, 'complex-delivery-command.png'), (await win.webContents.capturePage()).toPNG())
    await setComposer('/delivery 流程失败后保留需求\n只改退款入口')
    await run('window.failDeliverySubmit=true')
    await sendComposer()
    for(let i=0;i<80 && !await run('Boolean(window.fixtureDeliverySubmits?.length)');i++) await delay(40)
    await delay(100)
    assert.equal(await run('window.chatState().inputText'), '/delivery 流程失败后保留需求\n只改退款入口')
    assert.match(await run('window.chatState().error'), /演示提交流程失败/)
    await run('window.failDeliverySubmit=false;window.pauseDeliverySubmit=true;window.workspaceState().setRightPanelVisible(false)')
    await sendComposer()
    for(let i=0;i<80 && !await run('Boolean(window.releaseDeliverySubmit)');i++) await delay(40)
    assert.equal(await run('window.fixtureDeliverySubmits.length'), 2)
    assert.equal(await run('window.fixtureDeliverySubmits[0].input.requestId===window.fixtureDeliverySubmits[1].input.requestId'), true, 'retry keeps its request identity')
    await run(`${composerInput}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`)
    await delay(40)
    assert.equal(await run('window.fixtureDeliverySubmits.length'), 2, 'repeated Enter cannot duplicate an in-flight request')
    await setComposer('这是提交期间新写的草稿')
    await run('window.pauseDeliverySubmit=false;window.releaseDeliverySubmit()')
    await deliveryPhase('等待需求分析')
    assert.equal(await run('window.chatState().inputText'), '这是提交期间新写的草稿', 'late completion preserves newer draft text')
    assert.equal(await run('window.workspaceState().rightPanelTab'), 'workflow')
    assert.equal(await run(`${deliveryQuery('h2')}.textContent`), '流程失败后保留需求', 'new intake selects its own workflow instead of the older merged run')
    assert.equal(await run('window.fixtureDeliverySubmits[1].input.requirement'), '流程失败后保留需求\n只改退款入口')
    await run('window.workspaceState().setRightPanelVisible(false)')
    await setComposer('/delivery 另一次需求')
    await sendComposer()
    await deliveryPhase('等待需求分析')
    for(let i=0;i<80 && await run('window.chatState().inputText')!=='';i++) await delay(40)
    assert.equal(await run('window.chatState().inputText'), '', 'accepted intake clears only the submitted draft')
    assert.equal(await run('window.fixtureDeliverySubmits.length'), 3)
    assert.notEqual(await run('window.fixtureDeliverySubmits[1].input.requestId'), await run('window.fixtureDeliverySubmits[2].input.requestId'))
    await run('window.workspaceState().setRightPanelVisible(false)')
    await setComposer('/delivery 保留正文')
    await run(`document.querySelector('[aria-label="退出复杂需求命令"]').click()`)
    assert.equal(await run('window.chatState().inputText'), '保留正文', 'exiting the command keeps the requirement text')
    await setComposer('/delivery 附件需求')
    await run("window.chatState().setQuotedMessage({messageId:'quoted-fixture',role:'user',content:'需要保留的引用'})")
    await run("window.chatState().setDocumentAttachments([{path:'C:/fixtures/requirement.docx',name:'requirement.docx',size:100,kind:'file'}])")
    await run('window.failDeliverySubmit=true')
    await sendComposer()
    for (let i=0;i<90 && !await run('window.chatState().error');i++) await delay(40)
    assert.match(await run('window.chatState().error'), /演示提交流程失败/)
    assert.equal(await run('window.fixtureDeliverySubmits.length'), 4)
    assert.equal(await run('window.chatState().quotedMessage.content'), '需要保留的引用')
    assert.equal(await run('window.chatState().documentAttachments.length'), 1)
    await run('window.failDeliverySubmit=false')
    await sendComposer()
    for (let i=0;i<90 && !await run('window.chatState().inputText===""');i++) await delay(40)
    assert.equal(await run('window.fixtureDeliverySubmits[3].input.requestId===window.fixtureDeliverySubmits[4].input.requestId'), true)
    assert.equal(await run('window.fixtureDeliverySubmits[4].input.attachments[0].name'), 'requirement.docx')
    assert.equal(await run('window.fixtureDeliverySubmits[4].input.quotedMessage.content'), '需要保留的引用')
    assert.equal(await run('window.chatState().documentAttachments.length'), 0)
    assert.equal(await run('window.chatState().quotedMessage'), null)
    await setComposer('')
    await run('window.startContractFixture()')
    for(let i=0;i<100&&!await run('Boolean(document.querySelector("[data-delivery-contract]"))');i++) await delay(40)
    assert.match(await run('document.querySelector("[data-delivery-contract]").textContent'), /原始需求/)
    assert.equal(await run('Boolean(document.querySelector("[data-node=normalization]"))'), true)
    assert.equal(await run('document.querySelectorAll("[data-delivery-contract] input[type=radio]:checked").length'), 0, 'recommendations do not submit themselves')
    assert.equal(await run('[...document.querySelectorAll("[data-delivery-contract] button")].some(x=>x.textContent.includes("确认需求并继续"))'), false, 'unresolved questions block publication')
    await run('document.querySelector("[data-delivery-contract] input[type=radio]").click()')
    await deliveryButton('提交本轮回答')
    for(let i=0;i<100&&!await run('[...document.querySelectorAll("[data-delivery-contract] button")].some(x=>x.textContent.includes("确认需求并继续"))');i++) await delay(40)
    assert.equal(await run('window.fixtureContractAction.answers[0].questionId'), 'Q-01')
    assert.equal(await run('window.fixtureContractAction.answers[0].text'), '取消后保持拒绝')
    await deliveryButton('确认需求并继续')
    assert.equal(await run('window.fixtureContractAction.basis.id'), 'requirement-v2', 'publication is bound to the answered revision')
    for(const width of [360,620]){
      win.setSize(width,900)
      await delay(150)
      await run('window.workspaceState().setRightPanelVisible(true)')
      for(let i=0;i<100&&!await run('Boolean(document.querySelector("[data-delivery-contract]"))');i++) await delay(40)
      assert.equal(await run('(()=>{const p=document.querySelector("[data-delivery-contract]");return p.scrollWidth<=p.clientWidth+1})()'), true, 'contract fits narrow panel')
    }
    await run('document.querySelector("[data-delivery-contract]").scrollIntoView({block:"start"})')
    await delay(100)
    fs.writeFileSync(path.join(output,'delivery-standard-requirement.png'),(await win.webContents.capturePage()).toPNG())
    await run('window.showBundledFormalFixture()')
    for(let i=0;i<120&&!await run('document.querySelector("[data-delivery-document=formal]")?.textContent.includes("内置 Lean")');i++) await delay(40)
    assert.match(await run('document.querySelector("[data-delivery-document=formal]").textContent'), /内置 Lean/)
    assert.equal(await run('document.querySelector("[data-delivery-document=formal]").querySelectorAll("input").length'), 0, 'bundled verification needs no Docker image input')
    await deliveryButton('运行 Lean 与源码对应检查')
    assert.equal(await run('window.fixtureContractAction.kind'), 'formal')
    assert.equal(await run('"image" in window.fixtureContractAction'), false)
    await run('window.showAssuranceChangesFixture()')
    for(let i=0;i<120&&!await run('Boolean(document.querySelector("[aria-label=本轮需求变更]"))');i++) await delay(40)
    assert.equal(await run('[...document.querySelectorAll("[data-delivery-contract] button")].find(x=>x.textContent.includes("确认需求并继续")).disabled'), true, 'changed meanings require explicit review')
    await run('document.querySelector("[aria-label=本轮需求变更] details").open=true; document.querySelector("[aria-label=本轮需求变更] input[type=checkbox]").click()')
    await deliveryButton('确认需求并继续')
    assert.deepEqual(await run('window.fixtureContractAction.reviewedChangeKeys'), ['rule:BR-01'])
    await run('window.showPartialAcceptanceFixture()')
    for(let i=0;i<120&&!await run('[...document.querySelectorAll("button")].some(x=>x.textContent.trim()==="确认验收")');i++) await delay(40)
    assert.match(await run('document.querySelector("[data-delivery-document=formal]").textContent'), /部分完成/)
    await run('(()=>{const label=[...document.querySelectorAll("label")].find(x=>x.textContent.includes("取消后不重复执行"));label.querySelector("input").click()})()')
    assert.equal(await run('[...document.querySelectorAll("button")].find(x=>x.textContent.trim()==="确认验收").disabled'), true, 'partial proof cannot be accepted as fully proved')
    await run('(()=>{const label=[...document.querySelectorAll("label")].find(x=>x.textContent.includes("我已知晓"));label.querySelector("input").click()})()')
    await deliveryButton('确认验收')
    assert.deepEqual(await run('window.fixtureDeliveryAcceptance.verdict.acknowledgedUnprovedIds'), ['AC-01'])
    await run('window.chatState().setError(null);window.workspaceState().setRightPanelVisible(true)')
    await run("window.workspaceState().setRightPanelTab('tasks')")
    win.setSize(1400, 900)
    await delay(100)
    await run('window.workspaceState().setRightPanelVisible(true)')
    await run(`document.querySelector('[aria-label="Harness 浏览器控制"]').click()`)
    await run("document.querySelector('[role=dialog] input[type=checkbox]').click()")
    await run(`(() => { const input=document.querySelector('[placeholder="http://localhost:5173"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'http://127.0.0.1:5173'); input.dispatchEvent(new Event('input',{bubbles:true})); })()`)
    await run("document.querySelector('[role=dialog] button[type=submit]').click()")
    for (let i=0;i<80 && !(await run('Boolean(window.fixtureConversationUpdate)'));i++) await delay(40)
    assert.deepEqual(await run('window.fixtureConversationUpdate'), { id: 'current', data: { harnessBrowserAccess: { localhostOrigin: 'http://127.0.0.1:5173' } } })
    await run("document.querySelector('[aria-label=打开浏览器]').click()")
    await run("(() => { const input=document.querySelector('[aria-label=网页地址]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'http://10.42.0.15/dashboard'); input.dispatchEvent(new Event('input',{bubbles:true})); input.closest('form').requestSubmit(); })()")
    for (let i=0;i<80 && !(await run('Boolean(window.fixtureBrowserBounds?.bounds)'));i++) await delay(40)
    assert.deepEqual(await run('window.fixtureBrowserOpen'), { id: 'current', url: 'http://10.42.0.15/dashboard' })
    assert.equal(await run("document.querySelector('[data-browser-viewport]').getBoundingClientRect().width > 290"), true)
    assert.equal(await run("document.querySelector('[aria-label=浏览器] header').textContent.includes('Local dashboard')"), true)
    await run("document.querySelector('[aria-label=关闭浏览器]').click()")
    for (let i=0;i<80 && await run('Boolean(window.fixtureBrowserBounds?.bounds)');i++) await delay(40)
    assert.equal(await run('window.fixtureBrowserAction?.action'), 'close')
    assert.equal(await run('window.fixtureBrowserBounds.bounds'), null)
    await run('window.setFullFilesystemAccess()')
    await delay(100)
    assert.equal(await run("[...document.querySelectorAll('[title]')].some(x=>x.textContent.trim()==='完全访问' && x.title.includes('已启用工具免审批'))"), true, 'full access badge explains approval-free enabled tools')
    assert.equal(await run("document.body.textContent.includes('Full access')"), false, 'permission badge follows the selected language')
    await run('window.showToolApproval()')
    await delay(150)
    assert.equal(await run("document.querySelectorAll('.tool-approval-card').length"), 1, 'approval has one composer-owned surface')
    assert.equal(await run("(() => {const a=document.querySelector('.tool-approval-card').getBoundingClientRect(); const c=document.querySelector('.chat-composer').getBoundingClientRect(); return a.top>=0 && a.bottom<=c.top+2 && a.bottom<innerHeight})()"), true, 'approval stays visible directly above composer')
    await run("document.querySelector('.tool-approval-card button').click()")
    await delay(100)
    assert.equal(await run("document.querySelector('.tool-approval-card')===null"), true)
    assert.equal(await run('window.fixtureApprovalDecisions[0].approved'), true)
    await run('window.showToolApproval(150)')
    await delay(450)
    assert.equal(await run('window.fixtureApprovalDecisions.length'), 0, 'renderer countdown cannot reject an operation')
    assert.equal(await run("[...document.querySelectorAll('.tool-approval-card button')].every(button=>button.disabled)"), true, 'expired deadline is never reset by rerendering')
    await run('window.closeToolApproval()')
    await delay(100)
    assert.equal(await run("document.querySelector('.tool-approval-card')===null"), true)
    await run('window.showToolApproval(); window.changePermissionsWhileRunning()')
    await delay(100)
    assert.equal(await run("document.querySelector('.tool-approval-card')===null"), true, 'permission change closes stale approval')
    assert.equal(await run("document.body.textContent.includes('权限已更新，本轮已停止')"), true)
    assert.equal(await run("document.querySelector('[aria-label=\"Select model reasoning level\"]')===null"), true, 'unknown model does not advertise reasoning levels')
    await run('window.setReasoningRoute(true)')
    await delay(120)
    await run("document.querySelector('[aria-label=\"Select model reasoning level\"]').click()")
    await delay(80)
    assert.deepEqual(await run("[...document.querySelectorAll('[role=option]')].map(x=>x.textContent.trim())"), ['模型默认','关闭思考','低','高','最高'])
    await run("[...document.querySelectorAll('[role=option]')].find(x=>x.textContent.trim()==='最高').click()")
    await delay(100)
    assert.equal(await run("window.workspaceWrites.some(x=>x.key==='modelSelection' && x.providerId==='reasoning-demo' && x.model==='deepseek-flash' && x.reasoningSelection==='max')"), true, 'reasoning selection reaches the typed save API')
    await run('window.setReasoningRoute(false)')
    await delay(80)
    await run('window.setReasoningRoute(true)')
    await delay(80)
    assert.equal(await run("document.querySelector('[aria-label=\"Select model reasoning level\"]').textContent.includes('最高')"), true, 'revisiting a model restores its own choice')
    await run('window.workspaceState().toggleSidebar(); window.workspaceState().setRightPanelVisible(false)')
    for (const width of [620, 360]) {
      win.setSize(width, 900)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        await delay(150)
        assert.equal(await run("(() => { const r=document.querySelector('[aria-label=\"Select model reasoning level\"]').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth })()"), true, 'reasoning control fits narrow layouts')
        assert.equal(await run("(() => {const s=getComputedStyle(document.querySelector('[aria-label=\"Select model reasoning level\"]')); const f=s.color.match(/[\\d.]+/g).map(Number), b=s.backgroundColor.match(/[\\d.]+/g).map(Number); const a=b[3]??1; const lum=c=>c.slice(0,3).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4}).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);const x=lum(f),y=lum(b.slice(0,3).map(v=>v*a+255*(1-a))); return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05)>=4.5})()"), true, 'selected reasoning level has readable contrast in every theme')
        fs.writeFileSync(path.join(output, `reasoning-picker-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
    }
    win.setSize(620, 900)
    await run("window.setTestTheme('dark'); document.querySelector('[aria-label=\"Select model reasoning level\"]').click()")
    await delay(150)
    fs.writeFileSync(path.join(output, 'reasoning-picker-dark-menu.png'), (await win.webContents.capturePage()).toPNG())
    await key('Escape')
    await run("window.setReasoningRoute(false); window.workspaceState().toggleSidebar(); window.workspaceState().setRightPanelVisible(true); window.setTestTheme('light')")
    win.setSize(1400, 900)
    await delay(150)
    await run("window.showRuntimeState('tool')")
    await delay(180)
    assert.equal(await run("document.querySelector('[data-chat-run-status]')===null"), true, 'composer has no duplicate status strip during tool execution')
    fs.writeFileSync(path.join(output, 'chat-command-wait.png'), (await win.webContents.capturePage()).toPNG())
    await run("window.showRuntimeState('retry')")
    await delay(120)
    assert.equal(await run("document.querySelector('[data-chat-run-status]')===null"), true, 'composer has no duplicate retry countdown')
    await run("window.showRuntimeState('error')")
    await delay(150)
    await run("document.querySelector('[data-chat-error] summary').click()")
    await delay(100)
    assert.equal(await run("document.querySelector('[data-chat-error] pre').getBoundingClientRect().height>0"), true, 'diagnostic details are visible after expansion')
    assert.match(await run("document.querySelector('[data-chat-error] pre').textContent"), /phase=stream/)
    assert.equal(await run("document.querySelector('[data-chat-error]').textContent.includes('private-fixture')"), false)
    assert.equal(await run("document.querySelector('[data-chat-run-status]')===null"), true, 'terminal error has no stale running status')
    fs.writeFileSync(path.join(output, 'chat-error-recovery.png'), (await win.webContents.capturePage()).toPNG())
    win.setSize(620, 900)
    await run("if(!window.workspaceState().sidebarCollapsed) window.workspaceState().toggleSidebar()")
    for (const theme of ['light', 'dark', 'starlight']) {
      await run(`window.setTestTheme(${JSON.stringify(theme)})`)
      await delay(120)
      assert.equal(await run("(()=>{const p=document.querySelector('[data-chat-error]');return p.scrollWidth<=p.clientWidth+1})()"), true, 'diagnostic actions and details fit narrow themes')
      fs.writeFileSync(path.join(output, `chat-error-recovery-${theme}.png`), (await win.webContents.capturePage()).toPNG())
    }
    win.setSize(1400, 900)
    await run("[...document.querySelectorAll('[data-chat-error] button')].find(button=>button.textContent==='保留结果并继续').click()")
    await delay(150)
    assert.match(await run('window.fixtureRuntimeSend[1]'), /不要自动重复执行/)
    assert.equal(await run('window.runtimeDraft()'), '另一个未发送的草稿', 'continuation keeps an unrelated draft')
    await run('window.clearRuntimeState()')
    await delay(120)
    assert.equal(await run("Math.round(document.querySelector('.task-workspace-note').getBoundingClientRect().height)"), 310, 'empty task note remains compact')
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('No task plan yet')"), false, 'task copy follows the selected language')
    for (const theme of ['light', 'dark', 'starlight']) {
      await run(`window.setTestTheme(${JSON.stringify(theme)})`)
      await delay(350)
      fs.writeFileSync(path.join(output, `workspace-chat-${theme}.png`), (await win.webContents.capturePage()).toPNG())
    }
    await run("document.querySelector('.chat-purpose-entry').click()")
    await delay(150)
    assert.equal(await run('window.workspaceState().workspaceExpanded'), true)
    assert.equal(await run("document.querySelector('.eva-workspace-expanded').getBoundingClientRect().width > 1000"), true, 'purposes use the main workspace')
    await purposeButton('新建主线')
    await purposeField('主线名称', '展开和收回后保留的草稿')
    await run("document.querySelector('[aria-label=返回对话与辅助栏]').click()")
    await delay(120)
    assert.equal(await run("document.querySelector('.purpose-field input').value"), '展开和收回后保留的草稿', 'restoring the side panel preserves the mounted draft')
    await run("document.querySelector('[aria-label=展开工作区]').click()")
    await delay(100)
    for (const width of [1400, 620]) {
      win.setSize(width, 900)
      await delay(100)
      for (const theme of ['light', 'dark', 'starlight']) {
        await run(`window.setTestTheme(${JSON.stringify(theme)})`)
        await delay(350)
        assert.equal(await run('window.workspaceState().workspaceExpanded'), true, 'resizing does not close a purpose draft')
        assert.equal(await run("(() => {const p=document.querySelector('.purpose-panel');return p.scrollWidth<=p.clientWidth+1})()"), true)
        fs.writeFileSync(path.join(output, `workspace-purpose-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
    }
    await key('Escape')
    assert.equal(await run('window.workspaceState().workspaceExpanded'), false, 'Escape restores the side panel first')
    assert.equal(await run("document.querySelector('.purpose-field input').value"), '展开和收回后保留的草稿')
    assert.equal(await run('window.workspaceWrites.some(x=>x.key==="rightPanelWidth" || x.key==="taskNoteHeight" || x.key==="workspaceExpanded")'), false, 'display changes never overwrite stored dimensions')
    win.setSize(1400, 900)
    await run("window.setTestTheme('light'); window.workspaceState().setRightPanelTab('tasks'); window.switchFixtureConversation('slow')")
    await delay(150)
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('正在读取执行记录')"), true)
    await run("window.switchFixtureConversation('fresh')")
    await delay(120)
    await run('window.completeSlowWorkspace()')
    await delay(100)
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('不应出现在新会话')"), false, 'late reads cannot replace the next conversation task')
    await run("window.failWorkspaceLoad=true; window.switchFixtureConversation('failed')")
    await delay(120)
    assert.equal(await run("document.querySelector('.task-workspace-panel [role=alert]').textContent.includes('无法读取执行记录')"), true)
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('暂无执行计划')"), false, 'read failures are never presented as an empty plan')
    fs.writeFileSync(path.join(output, 'workspace-load-error.png'), (await win.webContents.capturePage()).toPNG())
    await run("window.failWorkspaceLoad=false; document.querySelector('.task-workspace-panel [role=alert] button').click()")
    await delay(120)
    assert.equal(await run("document.querySelector('.task-workspace-panel [role=alert]')===null"), true, 'execution records can be retried')
    await run("window.fixtureSnapshot={status:'running',goal:'旧项目任务，不应出现在新项目'}; window.useOtherProject(); window.workspaceState().openPurposeWorkspace(); window.workspaceState().setRightPanelTab('tasks')")
    await delay(120)
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('请选择') || document.querySelector('.task-workspace-panel').textContent.includes('请在左侧选择当前项目的会话')"), true, 'project-level navigation explains conversation-scoped records')
    assert.equal(await run("document.querySelector('.task-workspace-panel').textContent.includes('旧项目任务')"), false, 'a different project never displays the previous conversation task as its own')
    await run("window.workspaceState().setCurrentView('editor')")
    await delay(100)
    assert.equal(await run('window.workspaceState().workspaceExpanded'), false)
    assert.equal(await run("getComputedStyle(document.querySelector('.eva-chat-surface').parentElement).visibility"), 'visible', 'leaving the expanded workspace never hides the next page')
    assert.deepEqual(await run('window.uiErrors'), [])
    win.setSize(880, 650)
    await run('window.showSpecReview()')
    await delay(160)
    const reviewedRules = await run("document.querySelector('[aria-label=关键业务规则]').textContent")
    assert.match(reviewedRules, /BR-001/)
    assert.match(reviewedRules, /FR-001/)
    assert.match(reviewedRules, /Order\.Approve\.DualSignature dualSigned == true/)
    await run("[...document.querySelectorAll('button[role=radio]')].find(button=>button.textContent.includes('确认关键规则并发布规格')).click()")
    await run("[...document.querySelectorAll('button')].find(button=>button.textContent.includes('提交选择')).click()")
    await delay(140)
    assert.deepEqual(await run('window.fixtureSpecAnswer'), { conversationId: 'current', runId: 'fixture-spec', answers: [{ questionId: 'fixture-approval', optionIndex: 0 }] })
    await run('window.showWaitingMaterials()')
    await delay(160)
    assert.equal(await run("document.querySelector('[aria-label=待补材料]')?.textContent"), '交付敏感字段清单')
    assert.equal(await run("document.querySelector('[aria-label=待补材料]').closest('section').querySelector('[role=radiogroup]')"), null)
    await run("[...document.querySelectorAll('button')].find(el=>el.textContent==='模拟缺失材料，继续生成建模与规格草稿').click()")
    for (let i=0;i<80 && !(await run("Boolean(document.querySelector('[data-requirement-preview]'))"));i++) await delay(40)
    assert.equal(await run("Boolean(document.querySelector('[data-requirement-preview]'))"), true, 'simulation updates the same workflow card')
    assert.equal(await run("document.querySelector('[aria-label=待补材料]').textContent"), '交付敏感字段清单', 'draft simulation preserves real acceptance requirements')
    assert.equal(await run("document.querySelector('[data-requirement-preview]').open"), false, 'draft content starts folded')
    assert.equal(await run("document.querySelectorAll('[data-requirement-draft]').length"), 2, 'simulation continues to modeling and specification drafts')
    assert.equal(await run("document.querySelector('[aria-label=待补材料]').closest('details').open"), false, 'formal material list does not obscure the draft continuation')
    assert.match(await run("document.querySelector('[aria-label=待补材料]').closest('section').textContent"), /原需求与模拟材料已沿用/)
    assert.match(await run("document.querySelector('[data-requirement-phase]').textContent"), /规格阶段/)
    await run("document.querySelector('[data-continue-material-trial]').click()")
    for (let i=0;i<80 && !(await run("document.querySelector('[data-requirement-phase]')?.textContent.includes('代码阶段')"));i++) await delay(40)
    assert.deepEqual(await run('window.fixtureSupplement'), { conversationId: 'current', runId: 'fixture-spec', action: 'continue-material-trial' })
    assert.match(await run("document.querySelector('[data-requirement-phase]').textContent"), /代码阶段/)
    assert.equal(await run("document.querySelector('[aria-label=待补材料]').textContent"), '交付敏感字段清单', 'trial code never closes formal material requirements')
    assert.match(await run("document.querySelector('[data-continue-material-trial]').closest('section').textContent"), /trial\/code/)
    assert.match(await run("document.querySelector('[data-start-requirement-implementation]').textContent"), /实现项目功能/)
    await run("document.querySelector('[data-start-requirement-implementation]').click()")
    for (let i=0;i<100 && !(await run("document.querySelector('[data-requirement-implementation] h2')?.textContent.includes('待审查')"));i++) await delay(40)
    assert.deepEqual(await run('window.fixtureImplementationInput'), { conversationId: 'current', runId: 'fixture-spec', mode: 'assumptions' })
    assert.equal(await run('window.chatState().currentConversationId'), 'implementation-child')
    await run("document.querySelector('[data-review-requirement-implementation]').click()")
    for (let i=0;i<80 && !(await run("Boolean(document.querySelector('[data-implementation-review]'))"));i++) await delay(40)
    assert.match(await run("document.querySelector('[data-implementation-review]').textContent"), /业务验收：待确认/)
    assert.match(await run("document.querySelector('[data-implementation-review]').textContent"), /ApprovalTest\.java/)
    await run("[...document.querySelectorAll('button')].find(b=>b.textContent==='核对验收依据').click()")
    await run("const select=document.querySelector('[aria-label=关联工具执行记录]'); select.value='call'; select.dispatchEvent(new Event('change',{bubbles:true}))")
    await run("[...document.querySelectorAll('button')].find(b=>b.textContent==='确认此项').click()")
    for (let i=0;i<80 && !(await run("document.querySelector('[data-implementation-review]')?.textContent.includes('均已人工确认')"));i++) await delay(40)
    assert.equal(await run('window.fixtureAcceptanceChange.evidenceId'), 'call')
    assert.match(await run("document.querySelector('[data-implementation-review]').textContent"), /清单项均已人工确认/)
    fs.writeFileSync(path.join(output, 'implementation-review-0.1.241.png'), (await win.webContents.capturePage()).toPNG())
    await run("[...document.querySelectorAll('button')].find(button=>button.textContent==='返回需求会话').click()")
    for (let i=0;i<80 && (await run('window.chatState().currentConversationId'))!=='current';i++) await delay(40)
    await run("window.enterSupplement();document.querySelector('.chat-composer__textarea').focus()")
    await key('Return')
    assert.deepEqual(await run('window.fixtureSupplement'), { conversationId: 'current', content: '联系人手机号仅显示末四位', attachments: [] })
    assert.equal(await run("document.querySelector('[aria-label=关键业务规则]')===null"), true)
    await run("window.enterDslCommand();document.querySelector('.chat-composer__textarea').focus()")
    await key('Return')
    assert.deepEqual(await run('window.fixtureDslTarget'), { conversationId: 'current', generator: 'java-domain' })
    await run('window.showHostResult()')
    await delay(180)
    const hostStatus = await run("document.querySelector('[aria-label=宿主验收]')?.textContent")
    assert.match(hostStatus, /领域模块通过/)
    assert.match(hostStatus, /宿主验证受阻/)
    assert.match(hostStatus, /pilot:service:jar:1\.0/)
    await run("[...document.querySelectorAll('button')].find(button=>button.textContent.includes('查看宿主补丁')).click()")
    await delay(90)
    assert.equal(await run('window.fixtureFilePath'), 'D:/demo/orders/preview.patch')
    await run("window.enterHostCommand();document.querySelector('.chat-composer__textarea').focus()")
    await key('Return')
    assert.deepEqual(await run('window.fixtureHostAction'), { conversationId: 'current', action: 'run' })
    for (const engine of ['deepseek-harness', 'pi']) {
      await run(`window.startLongQuestionTurn(${JSON.stringify(engine)})`)
      await delay(350)
      await run("(() => {const s=document.querySelector('.eva-message-scroll');s.scrollTop=s.scrollHeight})()")
      await delay(80)
      await run('window.requestFixtureChoice()')
      await delay(180)
      const visibility = await run(`(() => {
        const card=document.querySelector('[aria-label="接下来要检查哪一段？"]');
        const button=card?.querySelector('button:last-child');
        const rect=button?.getBoundingClientRect();
        return {mounted:!!card, clickable:!!rect && button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))};
      })()`)
      assert.deepEqual(visibility, { mounted: true, clickable: true }, `${engine} question remains visible after a long streamed reply`)
      await run("(() => {const s=document.querySelector('.eva-message-scroll');s.scrollTop=0;s.dispatchEvent(new Event('scroll'))})()")
      await delay(100)
      assert.equal(await run("(() => {const b=document.querySelector('[aria-label=\"接下来要检查哪一段？\"] button:last-child'),r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()"), true, 'earlier scroll position does not hide the pending choice')
      await run("document.querySelector('[aria-label=\"接下来要检查哪一段？\"] button:last-child').click()")
      await delay(250)
      assert.deepEqual(await run('window.fixtureChoice'), { conversationId: 'current', askId: 'fixture-question', optionId: 'opt_2' })
      assert.equal(await run("Boolean(document.querySelector('[aria-label=\"接下来要检查哪一段？\"]'))"), false)
    }
    const checklistText = () => run(`[...document.querySelectorAll('[aria-label="Harness 任务列表"]')].map(list => list.textContent)`)
    for (const [phase, label] of [['start', /检查文件进行中/], ['stale', /检查文件上次进行中/], ['update', /检查文件已完成.*验证结果进行中/], ['done', /检查文件已完成.*验证结果完成未确认/]]) {
      await run(`window.advanceHarnessChecklist(${JSON.stringify(phase)})`)
      let lists = []
      for (let i = 0; i < 80; i++) {
        lists = await checklistText()
        if (lists.length === 2 && lists.every(list => label.test(list))) break
        await delay(40)
      }
      assert.equal(lists.length, 2, 'chat and task side panel each show the checklist')
      assert.ok(lists.every(list => label.test(list)), `both checklists follow the ${phase} event: ${lists.join(' | ')}`)
    }
    await run("window.chatState().selectConversation('paged')")
    assert.equal(await run("window.chatState().messages.length"), 100)
    assert.equal(await run("window.chatState().historyOffset"), 104)
    for (let i=0;i<80 && !(await run("Boolean(document.querySelector('[data-message-item-id^=message-paged-]'))"));i++) await delay(40)
    await run("(() => { const el=document.querySelector('.eva-message-scroll'); el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true})); el.scrollTop=0; el.dispatchEvent(new Event('scroll')); })()")
    for (let i=0;i<80 && await run('window.chatState().historyOffset')!==4;i++) await delay(40)
    assert.equal(await run("window.chatState().messages[0].id"), 'paged-4')
    assert.equal(await run("window.chatState().messages.at(-1).id"), 'paged-203')
    await win.loadURL(new URL('native-agent.html', process.argv[2]).href)
    for (let i = 0; i < 100 && !(await run('Boolean(window.uiReady)')); i++) await delay(100)
    for (const theme of ['light', 'dark', 'starlight']) for (const width of [360, 620]) for (const engine of ['pi', 'deepseek-harness']) {
      win.setSize(width, 820)
      await run(`window.setNativeScenario(${JSON.stringify(engine)},${JSON.stringify(theme)})`)
      await delay(100)
      assert.equal(await run("document.querySelector('[data-execution-details]').open"), false, 'execution details start collapsed')
      assert.equal(await run("document.querySelector('[data-native-message]').checkVisibility() && !document.querySelector('[data-native-message]').closest('[data-execution-details]')"), true, 'public narration is visible outside tool lists')
      assert.equal(await run("document.querySelector('[data-native-tool]').checkVisibility()"), false, 'raw tool commands do not fill the answer surface')
      assert.equal(await run("document.querySelector('[data-native-status=\"session\"]')===null"), true, 'session connection notices are absent from chat')
      assert.equal(await run("document.querySelector('[data-activity-history-toggle]')===null"), true, 'tool batches have no duplicate history footer')
      await run("document.querySelector('[data-execution-details]').open=true;document.querySelector('[data-native-tool]').open=true")
      assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true, 'native transcript fits the Eva surface')
      assert.equal(await run("document.querySelector('[data-native-output]').textContent.includes('SDK output line 80')"), true, 'native SDK output is complete')
      assert.equal(await run("document.querySelector('.execution-feed').textContent.includes('原生 Agent 最终结果')"), false, 'native final answer is separate from the activity feed')
      if (theme !== 'light') assert.equal(await run("Math.max(...getComputedStyle(document.querySelector('.chat-message-markdown')).color.match(/\\d+/g).slice(0,3).map(Number)) > 160"), true, 'native dark-theme prose has readable contrast')
      fs.writeFileSync(path.join(output, `native-${engine}-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
    }
    await run("window.setNativeScenario('deepseek-harness','light',true)")
    await delay(100)
    await run("document.querySelector('[data-execution-details]').open=true")
    await delay(100)
    assert.equal(await run("Boolean(document.querySelector('[data-native-agent] .animate-spin'))"), true, 'native live state drives activity rendering')
    assert.equal(await run("(() => {const el=document.querySelector('[data-tool-activity-scroll]');return el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<3})()"), true, 'each native tool list is bounded and follows its latest event')
    await run("const activity=document.querySelector('[data-tool-activity-scroll]');activity.scrollTop=0;activity.dispatchEvent(new Event('scroll',{bubbles:true}));window.appendNativeUpdate()")
    await delay(100)
    assert.equal(await run("document.querySelector('[data-tool-activity-scroll]').scrollTop"), 0, 'reading earlier native activity wins over auto-follow')
    for (const engine of ['eva', 'pi', 'deepseek-harness']) {
      await run(`window.setAlternatingScenario(${JSON.stringify(engine)},'light',true)`)
      await delay(100)
      assert.equal(await run("document.querySelector('[data-activity-history-toggle]')===null"), true, 'running turns have no redundant history footer')
      assert.equal(await run("document.querySelectorAll('[data-activity-tool-group]:not([hidden])').length"), 2, 'each tool batch stays at its original position')
      assert.equal(await run("[...document.querySelectorAll('[data-execution-details]')].every(el=>!el.open)"), true, 'each batch starts with a compact collapsed summary')
      await run("window.updateReadingStream('本轮已停止',false)")
      await delay(80)
      assert.equal(await run("document.querySelectorAll('[data-activity-tool-group]:not([hidden])').length"), 2, 'stopping preserves the same tool entries in place')
      assert.equal(await run("document.querySelectorAll('[data-execution-details]')[1].textContent.includes('1 项结果未确认')"), true, 'unconfirmed work is reported on its own batch')
      assert.equal(await run("document.querySelector('.chronological-activity .animate-spin')===null"), true, 'stopped operations do not continue spinning')
    }
    for (const theme of ['light', 'dark', 'starlight']) for (const width of [360, 620]) for (const engine of ['eva', 'pi', 'deepseek-harness']) {
      win.setSize(width, 900)
      await run(`window.setAlternatingScenario(${JSON.stringify(engine)},${JSON.stringify(theme)})`)
      await delay(150)
      assert.equal(await run("document.querySelectorAll('[data-execution-details]').length"), 2, 'a public explanation starts a new tool list')
      assert.equal(await run("[...document.querySelectorAll('[data-native-message],[data-public-report]')].every(el=>el.checkVisibility()&&!el.closest('[data-execution-details]'))"), true, 'all public explanations stay outside collapsed tool lists')
      assert.deepEqual(await run("[...document.querySelector('.chronological-activity').children].map(el=>el.matches('[data-activity-tool-group]')?'tools':'text')"), ['text', 'tools', 'text', 'tools', 'text'], 'narration and tool batches retain their temporal order')
      assert.equal(await run("document.querySelectorAll('[data-activity-tool-group]:not([hidden])').length"), 2, 'completed batch summaries remain directly accessible')
      assert.equal(await run("document.querySelector('[data-activity-history-toggle]')===null"), true, 'completed turns have no duplicate history footer')
      await run("document.querySelector('[data-execution-details]').open=true")
      assert.equal(await run("document.querySelectorAll('[data-execution-details]')[1].open"), false, 'each tool list opens independently')
      await run("document.querySelectorAll('[data-execution-details]')[1].open=true")
      assert.equal(await run("document.querySelectorAll('[data-execution-details]')[1].textContent.includes('cargo check')"), true, 'command rows show the actual command summary')
      if (engine !== 'eva') assert.equal(await run("getComputedStyle(document.querySelector('[data-native-tool]')).borderTopWidth"), '0px', 'native tools use plain rows without card borders')
      assert.equal(await run('JSON.stringify(window.nativeMessage)===window.alternatingSnapshot'), true, 'segmented layout never rewrites events or reports')
      assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true)
      fs.writeFileSync(path.join(output, `activity-${engine}-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
    }
    for (const theme of ['light', 'dark', 'starlight']) for (const width of [360, 620]) {
      win.setSize(width, 820)
      let standard
      for (const renderer of ['enhanced', 'classic', 'streamdown']) for (const engine of ['eva', 'pi', 'deepseek-harness']) {
        await run(`window.setReadingScenario(${JSON.stringify(renderer)},${JSON.stringify(theme)},${JSON.stringify(engine)})`)
        await delay(180)
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true, 'reading surface has no horizontal overflow')
        assert.equal(await run("document.querySelector('[data-execution-details]').open"), false, 'each answer starts with a quiet execution receipt')
        assert.equal(await run("document.querySelector('.conversation-metrics')===null"), true, 'reply format omits usage and timing entirely')
        assert.equal(await run("getComputedStyle(document.querySelector('.chat-reply-actions')).opacity"), '1', 'reply actions are visible without hovering')
        assert.equal(await run("[...document.querySelectorAll('.chat-reply-actions button')].every(button=>!button.textContent.trim()&&button.getAttribute('aria-label')&&button.title)"), true, 'compact icon actions retain accessible labels')
        const typography = await run(`(() => {
          const root=document.querySelector('[data-conversation-answer] [data-reading-standard]');
          const style=selector=>{const s=getComputedStyle(root.querySelector(selector));return [s.fontSize,s.fontWeight,s.lineHeight,s.color,s.borderLeftWidth,s.borderBottomWidth,s.textShadow,s.animationName]};
          const s=getComputedStyle(root);
          return {body:[s.fontSize,s.lineHeight,s.color,s.fontFamily],h1:style('h1'),h2:style('h2'),strong:style('strong'),hr:style('hr'),table:style('table'),th:style('th'),td:style('td')};
        })()`)
        assert.equal(typography.body[0], '15px', 'the default size matches the 15px setting across renderers')
        assert.equal(typography.h1[1], '600')
        assert.equal(typography.h1[4], '0px', 'headings do not acquire decorative bars')
        assert.equal(typography.h1[6], 'none')
        assert.equal(typography.h1[7], 'none', 'chat emphasis has no decorative animation')
        assert.equal(typography.strong[1], '600')
        assert.equal(await run("getComputedStyle(document.querySelector('[data-conversation-answer] pre code')).color"), typography.body[2], 'code text follows the theme surface contrast')
        assert.equal(await run("getComputedStyle(document.querySelector('[data-conversation-answer] th')).color"), theme === 'light' ? 'rgb(119, 117, 131)' : 'rgb(165, 162, 175)', 'table headings use the glass panel caption color')
        if (!standard) standard = typography
        else assert.deepEqual(typography, standard, 'Eva, Pi and Harness use the same reading hierarchy across renderers')
        if (theme !== 'light') assert.equal(Math.max(...typography.body[2].match(/\d+/g).slice(0, 3).map(Number)) > 160, true)
        await run("document.querySelector('[data-execution-details]').open=true;document.querySelector('[data-execution-details]').open=false;document.querySelector('.message-actions button[aria-label=复制]').click()")
        await delay(20)
        assert.equal(await run("window.copiedText===window.originalReadingContent"), true, 'copy returns exact engine Markdown')
        assert.equal(await run("JSON.stringify(window.nativeMessage)===window.readingSnapshot"), true, 'disclosure layout does not mutate the conversation')
        if (engine === 'deepseek-harness') fs.writeFileSync(path.join(output, `reading-${renderer}-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
    }
    await run("window.setReadingScenario('classic','light','pi',true)")
    await delay(180)
    assert.equal(await run("document.querySelector('[data-conversation-answer] h1').textContent"), '修改已经完成', 'the live answer stays visible while execution details are folded')
    await run('window.setReadingPreference()')
    await delay(100)
    assert.equal(await run("getComputedStyle(document.querySelector('[data-conversation-answer] [data-reading-standard]')).fontFamily.includes('Georgia')"), true, 'saved font preference remains effective')
    assert.equal(await run("getComputedStyle(document.querySelector('[data-conversation-answer] [data-reading-standard]')).fontSize"), '18px', 'saved extra-large font size matches the setting')
    assert.deepEqual(await run('window.uiErrors'), [])
    console.log('UI browser checks passed: workspace/settings, native full outputs and live follow, collapsed execution, unchanged source/copy, unified Eva/Pi/Harness typography in three renderers/themes at 360/620px.')
  } catch (error) {
    console.error(error)
    if (win) {
      fs.writeFileSync(path.resolve('tmp/ui-check/failed.png'), (await win.webContents.capturePage()).toPNG())
      console.error(
        await win.webContents.executeJavaScript(
          "(() => { const p=document.querySelector('[role=tabpanel]'); return { panel: p && { scroll:p.scrollWidth, client:p.clientWidth, rect:p.getBoundingClientRect().toJSON() }, overflow: [...(p?.querySelectorAll('*') || [])].filter(x=>x.getBoundingClientRect().right>p.getBoundingClientRect().left+p.clientWidth).slice(0,12).map(x=>({tag:x.tagName, class:x.className, rect:x.getBoundingClientRect().toJSON(), columns:getComputedStyle(x).gridTemplateColumns})) } })()"
        )
      )
    }
    process.exitCode = 1
  } finally {
    win?.destroy()
    app.exit(process.exitCode || 0)
  }
})
