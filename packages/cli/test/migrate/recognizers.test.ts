import { describe, expect, it } from 'vitest'
import { scanApp } from '../../src/migrate/app.js'
import { scanHtml } from '../../src/migrate/html.js'
import { scanScript } from '../../src/migrate/js.js'
import type { ScriptInput } from '../../src/migrate/js.js'
import { tokenize } from '../../src/migrate/tokens.js'

const NO_EXTRA = new Set<string>()

function js(text: string, flavor: ScriptInput['flavor'] = 'ts', extraCalls: ReadonlySet<string> = NO_EXTRA) {
  const result = scanScript({
    path: 'src/app.ts',
    language: flavor === 'ts' || flavor === 'tsx' ? 'ts' : 'js',
    text,
    offset: 0,
    lineOffset: 0,
    columnOffset: 0,
    flavor,
    extraCalls,
  })
  if (result === null) throw new Error('unparseable')
  return result
}

describe('JavaScript and TypeScript recognizer', () => {
  it('finds receiver.method("name", { … }) with literal property types', () => {
    const { calls } = js(
      `import x from 'y'\nmetrics.track('Signed Up', { plan: 'basic', seats: 3, ratio: 0.5, trial: true, who: user.id, tags: ['a'] })\n`,
    )
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call).toMatchObject({
      kind: 'event',
      group: 'metrics',
      method: 'track',
      nameText: 'Signed Up',
      line: 2,
      column: 1,
    })
    expect(call.properties?.map((property) => [property.key, property.type, property.integer])).toEqual([
      ['plan', 'string', false],
      ['seats', 'number', true],
      ['ratio', 'number', false],
      ['trial', 'boolean', false],
      ['who', 'unknown', false],
      ['tags', 'nested', false],
    ])
    expect(call.problem).toBeNull()
    expect(call.moduleContext).toBe(true)
    expect(call.statement).not.toBeNull()
  })

  it('reports computed names, template literals with expressions and concatenation as dynamic', () => {
    const { calls } = js(
      [
        'metrics.track(eventName, {})',
        'metrics.track(`opened_${screen}`)',
        "metrics.track('a' + 'b')",
        'metrics.track(`plain`)',
      ].join('\n'),
    )
    expect(calls.map((call) => call.problem)).toEqual(['dynamic_name', 'dynamic_name', 'dynamic_name', null])
    expect(calls[3]?.nameText).toBe('plain')
  })

  it('ignores computed method names and recognizes literal computed ones', () => {
    const { calls } = js("metrics[method]('a')\nmetrics['track']('b')\nmetrics.trackLater('c')")
    expect(calls.map((call) => call.nameText)).toEqual(['b'])
  })

  it('flags spread arguments and spread properties', () => {
    const { calls } = js(
      "metrics.track(...args)\nmetrics.track('x', { ...base, a: 1 })\nmetrics.track('y', props)",
    )
    expect(calls.map((call) => call.problem)).toEqual([
      'spread_argument',
      'spread_argument',
      'properties_not_literal',
    ])
  })

  it('finds calls inside JSX handlers', () => {
    const { calls } = js(
      "export const B = () => <button onClick={() => metrics.track('Clicked Buy', { sku: 'a1' })}>Buy</button>\n",
      'tsx',
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.statement).toBeNull()
  })

  it('recognizes the command and push shapes', () => {
    const { calls } = js(
      "tag('event', 'purchase', { value: 3 })\nqueue.push({ event: 'signup', plan: 'x' })\nqueue.push(1)\ntag('config', 'x')",
    )
    expect(calls.map((call) => [call.shape, call.group, call.nameText])).toEqual([
      ['command', 'tag', 'purchase'],
      ['push', 'queue', 'signup'],
    ])
    expect(calls[1]?.properties?.map((property) => property.key)).toEqual(['plan'])
  })

  it('classifies identity, profile and view calls and honours --call shapes', () => {
    const extra = new Set(['bus.fire'])
    const { calls } = js(
      "a.identify(id)\na.setTraits({ a: 1 })\na.page()\nbus.fire('x')\nother.fire('y')",
      'ts',
      extra,
    )
    expect(calls.map((call) => call.kind)).toEqual(['identity', 'profile', 'view', 'event'])
  })

  it('marks calls in files with recovered syntax errors', () => {
    const result = js("metrics.track('ok')\nconst z\n", 'js')
    expect(result.syntaxErrors).toBe(true)
    expect(result.calls[0]?.problem).toBe('syntax_errors')
  })

  it('treats a CommonJS file as a script', () => {
    expect(js("metrics.track('a')", 'cjs').module).toBe(false)
    expect(js("metrics.track('a')", 'js').module).toBe(false)
    expect(js("export {}\nmetrics.track('a')", 'js').module).toBe(true)
  })
})

describe('HTML recognizer', () => {
  it('takes a loader host from the src value and converts only scripts that are nothing but a loader', () => {
    const page = (code: string) =>
      scanHtml('index.html', `<html><head><script>${code}</script></head></html>`, NO_EXTRA)
    const mixed = page(
      'window.appConfig = { api: "https://api.example.com/v1/" }; initCart();\n' +
        'var s = document.createElement("script"); s.src = "https://tags.example.net/t.js"; document.head.appendChild(s);',
    )
    expect(mixed.tags.map((tag) => [tag.host, tag.kind, tag.convertible])).toEqual([
      ['tags.example.net', 'loader', false],
    ])
    const loader = page(
      "(function (d) { var base = 'https://api.example.com/v1/'; var s = d.createElement('script'); s.async = !0;" +
        " s.src = 'https://tags.example.net/t.js?v=' + base + Date.now(); var f = d.getElementsByTagName('script')[0];" +
        ' f.parentNode.insertBefore(s, f) })(document)',
    )
    expect(loader.tags.map((tag) => [tag.host, tag.convertible])).toEqual([['tags.example.net', true]])
    const callback = page(
      "var s = document.createElement('script'); s.src = 'https://tags.example.net/t.js'; s.onload = function () { boot() }; document.body.appendChild(s)",
    )
    expect(callback.tags.map((tag) => tag.convertible)).toEqual([false])
    expect(
      page("var s = document.createElement('script'); s.src = 'https://tags.example.net' + suffix").tags,
    ).toEqual([])
    expect(
      page("var s = document.createElement('div'); s.title = 'https://tags.example.net/t.js'").tags,
    ).toEqual([])
  })

  it('scans inline scripts with correct lines and finds external tags and loaders', () => {
    const html = [
      '<!doctype html><html><head>',
      '<script src="https://tags.example.com/t.js"></script>',
      '<script src="/local.js"></script>',
      '<script>var s = document.createElement("script"); s.src = "https://loader.example.org/l.js";</script>',
      '</head><body>',
      '<script>',
      "  metrics.track('Viewed Pricing', { tier: 'pro' })",
      '</script>',
      '<script type="application/json">{"metrics.track": 1}</script>',
      '</body></html>',
    ].join('\n')
    const result = scanHtml('index.html', html, NO_EXTRA)
    expect(result.tags.map((tag) => [tag.host, tag.kind, tag.line])).toEqual([
      ['tags.example.com', 'external', 2],
      ['loader.example.org', 'loader', 4],
    ])
    expect(result.calls).toHaveLength(1)
    const call = result.calls[0]!
    expect(call.line).toBe(7)
    expect(html.slice(call.start, call.end)).toBe("metrics.track('Viewed Pricing', { tier: 'pro' })")
    expect(call.moduleContext).toBe(false)
  })
})

describe('app tokenizer and recognizer', () => {
  it('understands strings, comments and interpolation', () => {
    const tokens = tokenize('let a = "x\\(y) \\"q\\"" /* a /* nested */ c */ // tail\nb', 'swift')
    expect(tokens?.map((token) => token.text)).toEqual(['let', 'a', '=', '"x\\(y) \\"q\\""', 'b'])
    expect(tokens?.[3]?.value).toBeNull()
    expect(tokenize('"$name ok"', 'kotlin')?.[0]?.value).toBeNull()
    expect(tokenize("r'a\\b'", 'dart')?.[0]?.value).toBe('a\\b')
    expect(tokenize('"unterminated', 'java')).toBeNull()
  })

  it('reads Swift calls with labels and dictionary literals', () => {
    const calls = scanApp({
      path: 'App.swift',
      language: 'swift',
      text: 'func go() {\n  Telemetry.shared.track("Opened Cart", properties: ["items": 2, "total": 9.5, "who": user.name])\n  // Telemetry.shared.track("commented")\n  let s = "Telemetry.shared.track(\\"in string\\")"\n}\n',
      extraCalls: NO_EXTRA,
    })
    expect(calls).toHaveLength(1)
    expect(calls?.[0]).toMatchObject({
      group: 'Telemetry.shared',
      nameText: 'Opened Cart',
      line: 2,
      column: 3,
    })
    expect(calls?.[0]?.properties?.map((property) => [property.key, property.type])).toEqual([
      ['items', 'number'],
      ['total', 'number'],
      ['who', 'unknown'],
    ])
  })

  it('reads Kotlin mapOf, Java Map.of and Dart map literals', () => {
    const kotlin = scanApp({
      path: 'A.kt',
      language: 'kotlin',
      text: 'fun Tracker.track(n: String) {}\nTracker.get(ctx).track("Paid", mapOf("plan" to "pro", "n" to 1))\n',
      extraCalls: NO_EXTRA,
    })
    expect(kotlin?.map((call) => [call.group, call.nameText, call.properties?.length])).toEqual([
      ['Tracker.get(ctx)', 'Paid', 2],
    ])
    const java = scanApp({
      path: 'A.java',
      language: 'java',
      text: 'tracker.logEvent("Paid", Map.of("plan", "pro", "nested", List.of(1)));',
      extraCalls: NO_EXTRA,
    })
    expect(java?.[0]?.properties?.map((property) => property.type)).toEqual(['string', 'nested'])
    const dart = scanApp({
      path: 'a.dart',
      language: 'dart',
      text: "tracker.logEvent('Paid', const <String, Object>{'plan': 'pro', 'n': -2});\ntracker.logEvent(name, {});",
      extraCalls: NO_EXTRA,
    })
    expect(dart?.map((call) => call.problem)).toEqual([null, 'dynamic_name'])
    expect(dart?.[0]?.properties?.map((property) => [property.key, property.type])).toEqual([
      ['plan', 'string'],
      ['n', 'number'],
    ])
  })
})
