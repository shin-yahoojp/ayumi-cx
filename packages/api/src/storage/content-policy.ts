import { SANITIZER_POLICY_VERSION, contentPolicyHash } from '@ayumi-cx/core'
import type { ContentPolicy, SanitizerInfo } from '@ayumi-cx/core'

export interface ContentPolicySource {
  readonly publicUrl: string
  readonly assetOrigins: readonly string[]
  readonly linkSchemes: readonly string[]
  readonly allowHttpLinks: boolean
}

export function contentPolicyOf(source: ContentPolicySource): ContentPolicy {
  const assetOrigins = [...new Set([new URL(source.publicUrl).origin, ...source.assetOrigins])]
  return { assetOrigins, linkSchemes: [...source.linkSchemes], allowHttpLinks: source.allowHttpLinks }
}

export async function sanitizerStampOf(policy: ContentPolicy): Promise<SanitizerInfo> {
  return { policyVersion: SANITIZER_POLICY_VERSION, configHash: await contentPolicyHash(policy) }
}

export function sameSanitizer(left: SanitizerInfo, right: SanitizerInfo): boolean {
  return left.policyVersion === right.policyVersion && left.configHash === right.configHash
}
