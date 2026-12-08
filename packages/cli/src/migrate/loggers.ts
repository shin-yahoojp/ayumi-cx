import { escapeDartString, escapeKotlinString, escapeScriptString, escapeSwiftString } from '@ayumi-cx/core'
import type { CatalogEvent, CatalogProperty } from './catalog.js'
import type { LoggerPlatform } from './model.js'

export const LOGGER_FILES: Readonly<Record<LoggerPlatform, string>> = {
  web: 'loggers/web/ayumi-events.ts',
  ios: 'loggers/ios/AyumiEvents.swift',
  android: 'loggers/android/AyumiEvents.kt',
  flutter: 'loggers/flutter/ayumi_events.dart',
}

function webType(property: CatalogProperty): string {
  return property.type === 'union' ? 'string | number | boolean' : property.type
}

function webPropertiesType(event: CatalogEvent): string {
  if (event.properties.length === 0) return 'Record<string, never>'
  const fields = event.properties.map(
    (property) => `${property.key}${property.optional ? '?' : ''}: ${webType(property)}`,
  )
  return `{ ${fields.join('; ')} }`
}

function webEvent(event: CatalogEvent): string[] {
  const propertiesType = webPropertiesType(event)
  const optional = event.properties.every((property) => property.optional)
  const parameter = optional ? `properties: ${propertiesType} = {}` : `properties: ${propertiesType}`
  const definition = `${event.functionName}Event`
  return [
    '',
    `const ${definition} = defineEvent<${propertiesType}>('${escapeScriptString(event.name)}')`,
    '',
    `export function ${event.functionName}(${parameter}): void {`,
    `  record(${definition}(properties))`,
    '}',
  ]
}

export function webLogger(events: readonly CatalogEvent[]): string {
  return [
    "import { defineEvent, record } from './ayumi.mjs'",
    '',
    "export { page, setProfile, setUser } from './ayumi.mjs'",
    ...events.flatMap(webEvent),
    '',
  ].join('\n')
}

function swiftType(property: CatalogProperty): string {
  if (property.type === 'string') return 'String'
  if (property.type === 'boolean') return 'Bool'
  if (property.type === 'number') return property.integer ? 'Int' : 'Double'
  return 'any AyumiEventsValue'
}

function swiftValue(property: CatalogProperty, variable: string): string {
  if (property.type === 'string') return `.string(${variable})`
  if (property.type === 'boolean') return `.bool(${variable})`
  if (property.type === 'number') return property.integer ? `.int(${variable})` : `.double(${variable})`
  return `${variable}.ayumiValue`
}

function swiftEvent(event: CatalogEvent): string[] {
  const fields = event.properties.map(
    (property) =>
      `        public let ${property.parameter}: ${swiftType(property)}${property.optional ? '?' : ''}`,
  )
  const assignments = event.properties.map((property) => {
    const key = escapeSwiftString(property.key)
    if (!property.optional) {
      return `            values["${key}"] = ${swiftValue(property, property.parameter)}`
    }
    return `            if let ${property.parameter} { values["${key}"] = ${swiftValue(property, property.parameter)} }`
  })
  const parameters = event.properties.map(
    (property) => `${property.parameter}: ${swiftType(property)}${property.optional ? '? = nil' : ''}`,
  )
  const arguments_ = event.properties.map((property) => `${property.parameter}: ${property.parameter}`)
  const body =
    event.properties.length === 0
      ? ['        public var properties: [String: AyumiValue] { [:] }']
      : [
          '        public var properties: [String: AyumiValue] {',
          '            var values: [String: AyumiValue] = [:]',
          ...assignments,
          '            return values',
          '        }',
        ]
  return [
    '',
    `    public struct ${event.typeName}: AyumiEvent {`,
    `        public static let name = "${escapeSwiftString(event.name)}"`,
    ...fields,
    ...body,
    '    }',
    '',
    `    public static func ${event.functionName}(${parameters.join(', ')}) {`,
    `        Ayumi.shared.record(${event.typeName}(${arguments_.join(', ')}))`,
    '    }',
  ]
}

const SWIFT_VALUE_PROTOCOL = [
  '',
  'public protocol AyumiEventsValue {',
  '    var ayumiValue: AyumiValue { get }',
  '}',
  '',
  'extension String: AyumiEventsValue {',
  '    public var ayumiValue: AyumiValue { .string(self) }',
  '}',
  '',
  'extension Int: AyumiEventsValue {',
  '    public var ayumiValue: AyumiValue { .int(self) }',
  '}',
  '',
  'extension Double: AyumiEventsValue {',
  '    public var ayumiValue: AyumiValue { .double(self) }',
  '}',
  '',
  'extension Bool: AyumiEventsValue {',
  '    public var ayumiValue: AyumiValue { .bool(self) }',
  '}',
  '',
  'extension AyumiValue: AyumiEventsValue {',
  '    public var ayumiValue: AyumiValue { self }',
  '}',
]

function usesUnion(events: readonly CatalogEvent[]): boolean {
  return events.some((event) => event.properties.some((property) => property.type === 'union'))
}

export function swiftLogger(events: readonly CatalogEvent[]): string {
  return [
    'import Foundation',
    '',
    'public enum AyumiEvents {',
    ...events.flatMap(swiftEvent).slice(1),
    '}',
    ...(usesUnion(events) ? SWIFT_VALUE_PROTOCOL : []),
    '',
  ].join('\n')
}

function kotlinType(property: CatalogProperty): string {
  if (property.type === 'string') return 'String'
  if (property.type === 'boolean') return 'Boolean'
  if (property.type === 'number') return property.integer ? 'Long' : 'Double'
  return 'Any'
}

function kotlinParameters(event: CatalogEvent): string {
  return event.properties
    .map((property) => `${property.parameter}: ${kotlinType(property)}${property.optional ? '? = null' : ''}`)
    .join(', ')
}

function kotlinEvent(event: CatalogEvent): string[] {
  const puts = event.properties.map((property) => {
    const key = escapeKotlinString(property.key)
    const put = `put("${key}", ${property.parameter})`
    return property.optional ? `            if (${property.parameter} != null) ${put}` : `            ${put}`
  })
  const properties =
    event.properties.length === 0
      ? ['        override val properties: Map<String, Any> = emptyMap()']
      : ['        override val properties: Map<String, Any> = buildMap {', ...puts, '        }']
  const arguments_ = event.properties.map((property) => property.parameter).join(', ')
  return [
    '',
    `    class ${event.typeName}(${kotlinParameters(event)}) : AyumiEvent {`,
    `        override val name: String = "${escapeKotlinString(event.name)}"`,
    ...properties,
    '    }',
    '',
    '    @JvmStatic',
    `    fun ${event.functionName}(${kotlinParameters(event)}) {`,
    `        Ayumi.record(${event.typeName}(${arguments_}))`,
    '    }',
  ]
}

export const KOTLIN_LOGGER_PACKAGE = 'ayumi.events'

export function kotlinLogger(events: readonly CatalogEvent[]): string {
  return [
    `package ${KOTLIN_LOGGER_PACKAGE}`,
    '',
    'import ayumi.*',
    '',
    'object AyumiEvents {',
    ...events.flatMap(kotlinEvent).slice(1),
    '}',
    '',
  ].join('\n')
}

function dartType(property: CatalogProperty): string {
  if (property.type === 'string') return 'String'
  if (property.type === 'boolean') return 'bool'
  if (property.type === 'number') return property.integer ? 'int' : 'double'
  return 'Object'
}

function dartEvent(event: CatalogEvent): string[] {
  const named = event.properties.map((property) =>
    property.optional ? `this.${property.parameter}` : `required this.${property.parameter}`,
  )
  const constructor =
    event.properties.length === 0
      ? `  const ${event.typeName}();`
      : `  const ${event.typeName}({${named.join(', ')}});`
  const fields = event.properties.map(
    (property) => `  final ${dartType(property)}${property.optional ? '?' : ''} ${property.parameter};`,
  )
  const entries = event.properties.map((property) => {
    const key = escapeDartString(property.key)
    return property.optional
      ? `        if (${property.parameter} != null) '${key}': ${property.parameter}!,`
      : `        '${key}': ${property.parameter},`
  })
  const properties =
    event.properties.length === 0
      ? ['  @override', '  Map<String, Object> get properties => const {};']
      : ['  @override', '  Map<String, Object> get properties => {', ...entries, '      };']
  return [
    '',
    `class ${event.typeName} implements AyumiEvent {`,
    constructor,
    '',
    ...fields,
    ...(fields.length === 0 ? [] : ['']),
    '  @override',
    `  String get name => '${escapeDartString(event.name)}';`,
    '',
    ...properties,
    '}',
  ]
}

function dartMethod(event: CatalogEvent): string[] {
  const parameters = event.properties.map(
    (property) =>
      `${property.optional ? '' : 'required '}${dartType(property)}${property.optional ? '?' : ''} ${property.parameter}`,
  )
  const signature = parameters.length === 0 ? '' : `{${parameters.join(', ')}}`
  const arguments_ = event.properties.map((property) => `${property.parameter}: ${property.parameter}`)
  return [
    '',
    `  static void ${event.functionName}(${signature}) {`,
    `    Ayumi.instance.recordEvent(${event.properties.length === 0 ? 'const ' : ''}${event.typeName}(${arguments_.join(', ')}));`,
    '  }',
  ]
}

function dartFacade(events: readonly CatalogEvent[]): string[] {
  return ['', 'abstract final class AyumiEvents {', ...events.flatMap(dartMethod).slice(1), '}']
}

export function dartLogger(events: readonly CatalogEvent[]): string {
  return [
    "import 'ayumi.dart';",
    '',
    "export 'ayumi.dart';",
    ...events.flatMap(dartEvent),
    ...dartFacade(events),
    '',
  ].join('\n')
}

export function loggerFor(platform: LoggerPlatform, events: readonly CatalogEvent[]): string {
  if (platform === 'web') return webLogger(events)
  if (platform === 'ios') return swiftLogger(events)
  if (platform === 'android') return kotlinLogger(events)
  return dartLogger(events)
}
