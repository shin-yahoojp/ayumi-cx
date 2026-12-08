import type { Cloud } from '@ayumi-cx/core'
import type { InitMessages } from './messages.js'
import { envFileName, environmentDirectory } from './model.js'

const REGISTRY_TARGETS: Readonly<Record<'gcp' | 'azure', string>> = {
  gcp: "'google_artifact_registry_repository.images[0]'",
  azure: 'azurerm_container_registry.api',
}

export interface NextStepsInput {
  readonly cloud: Cloud
  readonly env: string
  readonly domain: string | null
  readonly publicUrl: string | null
}

function localSteps(input: NextStepsInput, messages: InitMessages): string[] {
  const envFile = `${environmentDirectory(input.env)}/${envFileName(input.env)}`
  return [
    messages.nextBuild,
    '  pnpm install --frozen-lockfile && pnpm build',
    messages.nextLocal,
    `  node --env-file=${envFile} packages/api/dist/server/index.mjs`,
    messages.nextSignIn(`${input.publicUrl ?? 'http://localhost:8787'}/admin/`),
  ]
}

function cloudSteps(cloud: 'aws' | 'gcp' | 'azure', input: NextStepsInput, messages: InitMessages): string[] {
  const directory = environmentDirectory(input.env)
  const chdir = `terraform -chdir=infra/${cloud}`
  const varFile = `-var-file="$PWD/${directory}/${cloud}.tfvars"`
  const lines = [
    messages.nextBuild,
    '  pnpm install --frozen-lockfile && pnpm build',
    messages.nextLoad,
    `  set -a; . ${directory}/${envFileName(input.env)}; set +a`,
    `  export TF_DATA_DIR="$PWD/${directory}/.terraform"`,
    `  ${chdir} init -backend-config="path=$PWD/${directory}/terraform.tfstate"`,
  ]
  if (cloud === 'aws') {
    lines.push(messages.nextApply, `  ${chdir} apply ${varFile}`)
  } else {
    lines.push(
      messages.nextRegistry,
      `  ${chdir} apply ${varFile} -target=${REGISTRY_TARGETS[cloud]}`,
      messages.nextPush,
      '  IMAGE_TAG="$(date -u +%Y%m%d%H%M%S)"',
      `  IMAGE="$(${chdir} output -raw image_repository):$IMAGE_TAG"`,
      '  docker build --platform linux/amd64 -f packages/api/Dockerfile -t "$IMAGE" .',
      '  docker push "$IMAGE"',
      messages.nextApply,
      `  ${chdir} apply ${varFile} -var api_image_tag="$IMAGE_TAG"`,
    )
  }
  if (input.domain !== null) lines.push(messages.nextDns, `  ${chdir} output dns_records`)
  lines.push(
    messages.nextSnippets,
    `  node packages/cli/dist/index.js init --env ${input.env} --public-url "$(${chdir} output -raw public_url)"`,
    input.publicUrl === null ? messages.nextSignInLater : messages.nextSignIn(`${input.publicUrl}/admin/`),
  )
  return lines
}

export function nextSteps(input: NextStepsInput, messages: InitMessages): string[] {
  const steps =
    input.cloud === 'local' ? localSteps(input, messages) : cloudSteps(input.cloud, input, messages)
  return [messages.nextTitle, ...steps]
}
