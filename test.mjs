import test from 'node:test'
import assert from 'node:assert/strict'
import createProvider from './connector/index.js'

function makeHost(responses) {
  const calls = []
  const events = []
  const logs = []
  const host = {
    base64: {
      encode: value => Buffer.from(value).toString('base64'),
      decode: value => new Uint8Array(Buffer.from(value, 'base64')),
    },
    text: { decodeUtf8: value => Buffer.from(value).toString('utf8') },
    time: { now: () => 1798280000000, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
    crypto: { randomBytes: n => new Uint8Array(n), sha256: () => '', hmacSha256: () => '' },
    storage: { get: () => null, set: () => {}, delete: () => {} },
    resource: { readBytes: () => new Uint8Array(), readText: () => '' },
    cancellation: { isCancelled: () => false },
    credentials: { get: () => null },
    log: (level, message) => { logs.push([level, message]) },
    emit: event => { events.push(event) },
    http: {
      request: options => {
        calls.push(options)
        const url = options.url
        for (const [prefix, response] of Object.entries(responses)) {
          if (url.endsWith(prefix)) {
            return typeof response === 'function' ? response(options) : response
          }
        }
        return { status: 500, headers: {}, bodyText: '{"error":"unexpected request"}', bodyBase64: '' }
      },
    },
  }
  return { host, calls, events, logs }
}

test('chat maps messages and disables reasoning', async () => {
  const { host, calls } = makeHost({
    '/chat/completions': {
      status: 200,
      headers: {},
      bodyText: JSON.stringify({
        choices: [{ message: { content: '整理后的文本', reasoning_content: '' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }),
      bodyBase64: '',
    },
  })
  const provider = createProvider(host)
  const result = await provider.invoke({
    operation: 'chat',
    payload: {
      messages: [
        { role: 'system', content: '你是中文语音转写编辑器。' },
        { role: 'user', content: [{ type: 'text', text: '<transcript>你好</transcript>' }] },
      ],
    },
  })
  assert.equal(result.output, '整理后的文本')
  assert.equal(result.finishReason, 'stop')
  assert.equal(result.usage.totalTokens, 14)
  assert.equal(calls.length, 1)
  const sent = JSON.parse(calls[0].bodyText)
  assert.equal(sent.model, 'workbuddy/deepseek-v4.1-flash')
  assert.equal(sent.reasoning_effort, 'none')
  assert.deepEqual(sent.messages, [
    { role: 'system', content: '你是中文语音转写编辑器。' },
    { role: 'user', content: '<transcript>你好</transcript>' },
  ])
})

test('realtime transcription streams partials and emits final', async () => {
  const { host, calls, events } = makeHost({
    '/audio/transcriptions': {
      status: 200,
      headers: {},
      bodyText: JSON.stringify({ text: '测试文本' }),
      bodyBase64: '',
    },
  })
  const provider = createProvider(host)
  provider.realtimeStart({ providerId: 'magpie-local', model: 'magpie-transcribe', sampleRate: 16000 })
  assert.equal(events[0].type, 'ready')
  const chunk = new Uint8Array(3200)
  provider.realtimeAudio(chunk)
  provider.realtimeAudio(chunk)
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.ok(events.some(event => event.type === 'partial' && event.text === '测试文本'))
  provider.realtimeAudio(chunk)
  await provider.realtimeFinish()
  assert.ok(events.some(event => event.type === 'final' && event.text === '测试文本'))
  assert.equal(events.at(-1).type, 'finished')
  assert.ok(calls.length >= 2)
  const multipart = calls[0]
  assert.match(multipart.headers['Content-Type'], /^multipart\/form-data; boundary=/)
  const body = Buffer.from(multipart.bodyBase64, 'base64')
  assert.equal(body.subarray(0, 2).toString(), '--')
  const riffIndex = body.indexOf(Buffer.from('RIFF'))
  assert.ok(riffIndex > 0)
  assert.equal(body.subarray(riffIndex, riffIndex + 4).toString(), 'RIFF')
  assert.equal(body.subarray(riffIndex + 8, riffIndex + 12).toString(), 'WAVE')
  provider.realtimeStop()
})

test('401 responses explain that WorkBuddy login expired', async () => {
  const authBody = JSON.stringify({
    error: {
      message: 'WorkBuddy: WorkBuddy refused this account\'s sign-in (401); refresh token revoked',
    },
  })
  const { host, events } = makeHost({
    '/chat/completions': { status: 401, headers: {}, bodyText: authBody, bodyBase64: '' },
    '/audio/transcriptions': { status: 401, headers: {}, bodyText: authBody, bodyBase64: '' },
  })
  const provider = createProvider(host)
  await assert.rejects(
    async () => await provider.invoke({ operation: 'chat', payload: { messages: [{ role: 'user', content: 'hi' }] } }),
    /WorkBuddy 账号未登录或登录已过期/,
  )
  provider.realtimeStart({ providerId: 'magpie-local', model: 'magpie-transcribe', sampleRate: 16000 })
  provider.realtimeAudio(new Uint8Array(6400))
  await provider.realtimeFinish()
  const errorEvent = events.find(event => event.type === 'error')
  assert.ok(errorEvent)
  assert.match(errorEvent.message, /WorkBuddy 账号未登录或登录已过期/)
  provider.realtimeStop()
})

test('chat falls back to DeepSeek V4.1 Flash SG when the main model has no quota', async () => {
  const quotaBody = JSON.stringify({
    error: { code: 'insufficient_quota', message: 'out of allowance, switch to other models' },
  })
  const { host, calls } = makeHost({
    '/chat/completions': options => {
      const sent = JSON.parse(options.bodyText)
      if (sent.model === 'workbuddy/deepseek-v4.1-flash') {
        return { status: 429, headers: {}, bodyText: quotaBody, bodyBase64: '' }
      }
      return {
        status: 200,
        headers: {},
        bodyText: JSON.stringify({
          choices: [{ message: { content: '回退成功', reasoning_content: '' }, finish_reason: 'stop' }],
        }),
        bodyBase64: '',
      }
    },
  })
  const provider = createProvider(host)
  const result = await provider.invoke({
    operation: 'chat',
    payload: { messages: [{ role: 'user', content: '你好' }] },
  })
  assert.equal(result.output, '回退成功')
  assert.equal(calls.length, 2)
  assert.equal(JSON.parse(calls[0].bodyText).model, 'workbuddy/deepseek-v4.1-flash')
  assert.equal(JSON.parse(calls[1].bodyText).model, 'workbuddy-ai/deepseek-v4.1-flash-sg')
  assert.equal(JSON.parse(calls[1].bodyText).reasoning_effort, 'none')
})

test('mid-session login expiry keeps the last partial transcript for polishing', async () => {
  let expired = false
  const authBody = JSON.stringify({
    error: { message: 'WorkBuddy refused this account\'s sign-in (401); refresh token revoked' },
  })
  const { host, events } = makeHost({
    '/audio/transcriptions': () => {
      if (expired) return { status: 401, headers: {}, bodyText: authBody, bodyBase64: '' }
      return { status: 200, headers: {}, bodyText: JSON.stringify({ text: '前半段内容' }), bodyBase64: '' }
    },
  })
  const provider = createProvider(host)
  provider.realtimeStart({ providerId: 'magpie-local', model: 'magpie-transcribe', sampleRate: 16000 })
  provider.realtimeAudio(new Uint8Array(6400))
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.ok(events.some(event => event.type === 'partial' && event.text === '前半段内容'))
  expired = true
  provider.realtimeAudio(new Uint8Array(6400))
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.equal(events.some(event => event.type === 'error'), false)
  await provider.realtimeFinish()
  assert.equal(events.some(event => event.type === 'error'), false)
  assert.ok(events.some(event => event.type === 'final' && event.text === '前半段内容'))
  assert.equal(events.at(-1).type, 'finished')
  provider.realtimeStop()
})

test('long dictation flushes bounded segments and keeps accumulating text', async () => {
  const bodies = []
  const { host, events } = makeHost({
    '/audio/transcriptions': options => {
      const body = Buffer.from(options.bodyBase64, 'base64')
      bodies.push(body.length)
      return { status: 200, headers: {}, bodyText: JSON.stringify({ text: '片段' }), bodyBase64: '' }
    },
  })
  const provider = createProvider(host)
  provider.realtimeStart({ providerId: 'magpie-local', model: 'magpie-transcribe', sampleRate: 16000 })
  const loudChunk = new Uint8Array(1280)
  for (let i = 0; i < 640; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * 8000)
    loudChunk[i * 2] = sample & 0xff
    loudChunk[i * 2 + 1] = (sample >> 8) & 0xff
  }
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 205; i += 1) provider.realtimeAudio(loudChunk)
    await new Promise(resolve => setTimeout(resolve, 750))
  }
  await provider.realtimeFinish()
  const finalEvent = events.find(event => event.type === 'final')
  assert.ok(finalEvent)
  assert.ok(finalEvent.text.length >= '片段片段片段'.length)
  assert.ok(bodies.length >= 3)
  assert.ok(Math.max(...bodies) < 300000, `max body was ${Math.max(...bodies)}`)
  assert.equal(events.some(event => event.type === 'error'), false)
  provider.realtimeStop()
})
