export const BUILT_IN_PII_KEYS: readonly string[] = [
  'email',
  'mail',
  'emailaddress',
  'phone',
  'phonenumber',
  'tel',
  'mobile',
  'name',
  'firstname',
  'lastname',
  'fullname',
  'username',
  'nickname',
  'address',
  'street',
  'zipcode',
  'postalcode',
  'postcode',
  'birthday',
  'birthdate',
  'dateofbirth',
  'dob',
  'ssn',
  'passport',
  'ip',
  'ipaddress',
]

export interface PiiKeyConfig {
  readonly piiKeys?: readonly string[]
  readonly plainKeys?: readonly string[]
}

interface CompiledConfig {
  readonly added: ReadonlySet<string>
  readonly plain: ReadonlySet<string>
}

const builtIn: ReadonlySet<string> = new Set(BUILT_IN_PII_KEYS)
const compiled = new WeakMap<PiiKeyConfig, CompiledConfig>()
const NO_CONFIG: PiiKeyConfig = {}

export function normalizePiiKey(key: string): string {
  let result = ''
  for (let index = 0; index < key.length; index += 1) {
    const unit = key.charCodeAt(index)
    if (unit === 0x5f || unit === 0x2d) continue
    result += unit >= 0x41 && unit <= 0x5a ? String.fromCharCode(unit + 0x20) : key.charAt(index)
  }
  return result
}

function compile(config: PiiKeyConfig): CompiledConfig {
  const cached = compiled.get(config)
  if (cached !== undefined) return cached
  const created = {
    added: new Set((config.piiKeys ?? []).map(normalizePiiKey)),
    plain: new Set(config.plainKeys ?? []),
  }
  compiled.set(config, created)
  return created
}

export function isPiiKey(key: string, config: PiiKeyConfig = NO_CONFIG): boolean {
  const { added, plain } = compile(config)
  if (plain.has(key)) return false
  const normalized = normalizePiiKey(key)
  return builtIn.has(normalized) || added.has(normalized)
}
