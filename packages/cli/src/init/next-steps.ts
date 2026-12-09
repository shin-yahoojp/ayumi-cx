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
  readonly project: string
  readonly domain: string | null
  readonly publicUrl: string | null
  readonly pushFcmProject: string | null
  readonly pushWifAudience: string | null
  readonly pushAzureTokenAudience: string | null
}

const POOL = 'ayumi'
const SENDER_ROLE = 'ayumiPushSender'
const POOL_PATH = `iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/${POOL}`

function firebaseSetup(fcmProject: string): string[] {
  return [
    `  FIREBASE_PROJECT=${fcmProject}`,
    `  PROJECT_NUMBER="$(gcloud projects describe "$FIREBASE_PROJECT" --format='value(projectNumber)')"`,
    '  gcloud services enable fcm.googleapis.com iam.googleapis.com sts.googleapis.com --project "$FIREBASE_PROJECT"',
    `  gcloud iam roles create ${SENDER_ROLE} --project "$FIREBASE_PROJECT" --title "Ayumi push sender" --permissions cloudmessaging.messages.create --stage GA`,
    `  gcloud iam workload-identity-pools create ${POOL} --project "$FIREBASE_PROJECT" --location global --display-name "Ayumi"`,
  ]
}

function grantSender(member: string): string {
  return `  gcloud projects add-iam-policy-binding "$FIREBASE_PROJECT" --role "projects/$FIREBASE_PROJECT/roles/${SENDER_ROLE}" --condition None --member "${member}"`
}

function awsTrust(input: NextStepsInput, chdir: string): string[] {
  const provider = `${POOL}-${input.env}`
  const role = `${input.project}-${input.env}-push`
  const assumed = `arn:aws:sts::$AWS_ACCOUNT:assumed-role/$ROLE`
  return [
    `  ROLE=${role}`,
    `  AWS_ACCOUNT="$(${chdir} output -raw push_worker_identity | cut -d: -f5)"`,
    `  gcloud iam workload-identity-pools providers create-aws "${provider}" --project "$FIREBASE_PROJECT" --location global --workload-identity-pool ${POOL} --account-id "$AWS_ACCOUNT" --attribute-condition "attribute.aws_role == '${assumed}'"`,
    grantSender(`principalSet://${POOL_PATH}/attribute.aws_role/${assumed}`),
  ]
}

function azureTrust(input: NextStepsInput, chdir: string): string[] {
  const provider = `${POOL}-${input.env}`
  const audience = input.pushAzureTokenAudience ?? ''
  return [
    '  TENANT_ID="$(az account show --query tenantId -o tsv)"',
    `  PRINCIPAL_ID="$(${chdir} output -json push_worker_identity | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).principal_id')"`,
    `  az ad app create --display-name "${input.project}-${input.env}-push" --identifier-uris "${audience}"`,
    `  gcloud iam workload-identity-pools providers create-oidc "${provider}" --project "$FIREBASE_PROJECT" --location global --workload-identity-pool ${POOL} --issuer-uri "https://sts.windows.net/$TENANT_ID/" --allowed-audiences "${audience}" --attribute-mapping "google.subject=assertion.sub" --attribute-condition "assertion.sub == '$PRINCIPAL_ID'"`,
    grantSender(`principal://${POOL_PATH}/subject/$PRINCIPAL_ID`),
  ]
}

function pushPhaseOneSteps(
  cloud: 'aws' | 'azure',
  input: NextStepsInput,
  chdir: string,
  apply: string,
  messages: InitMessages,
): string[] {
  const fcmProject = input.pushFcmProject
  if (fcmProject === null || input.pushWifAudience !== null) return []
  const audience = `//${POOL_PATH}/providers/${POOL}-${input.env}`
  return [
    messages.pushPhaseOne(fcmProject),
    ...firebaseSetup(fcmProject),
    ...(cloud === 'aws' ? awsTrust(input, chdir) : azureTrust(input, chdir)),
    messages.pushKeyPolicy,
    '  gcloud resource-manager org-policies enable-enforce iam.disableServiceAccountKeyCreation --project "$FIREBASE_PROJECT"',
    messages.pushPhaseTwo,
    `  node packages/cli/dist/index.js init --env ${input.env} --push-wif-audience "${audience}"`,
    `  ${apply}`,
  ]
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
  const apply =
    cloud === 'aws'
      ? `${chdir} apply ${varFile}`
      : `${chdir} apply ${varFile} -var api_image_tag="$IMAGE_TAG"`
  if (cloud === 'aws') {
    lines.push(messages.nextApply, `  ${apply}`)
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
      `  ${apply}`,
    )
  }
  if (cloud !== 'gcp') lines.push(...pushPhaseOneSteps(cloud, input, chdir, apply, messages))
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
