mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      tenant_id       = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      object_id       = "99999999-8888-7777-6666-555555555555"
      client_id       = "12345678-1234-1234-1234-123456789012"
      subscription_id = "11111111-2222-3333-4444-555555555555"
    }
  }

}
mock_provider "time" {}

override_resource {
  target          = azurerm_cdn_frontdoor_firewall_policy.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/acmedevwaf"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_route.static
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e/routes/static"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_route.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e/routes/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_rule_set.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/ruleSets/ayumi"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_origin.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/originGroups/api/origins/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_origin_group.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/originGroups/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_profile.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd"
  }
}

override_resource {
  target          = azurerm_container_app_environment.main
  override_during = plan
  values = {
    id             = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.App/managedEnvironments/acme-dev-cae"
    default_domain = "example-env.japaneast.azurecontainerapps.io"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_endpoint.edge
  override_during = plan
  values = {
    id        = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e"
    host_name = "acme-dev-edge-0123abcd-abcdefghijklmnop.z01.azurefd.net"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_custom_domain.edge
  override_during = plan
  values = {
    id               = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/customDomains/custom"
    validation_token = "validation-token-value"
  }
}

override_resource {
  target          = azurerm_cosmosdb_account.main
  override_during = plan
  values = {
    id       = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.DocumentDB/databaseAccounts/acme-dev-cosmos-0123abcd"
    endpoint = "https://acme-dev-cosmos-0123abcd.documents.azure.com:443/"
  }
}

override_resource {
  target          = azurerm_container_registry.api
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ContainerRegistry/registries/acmedev0123abcd"
    login_server = "acmedev0123abcd.azurecr.io"
  }
}

override_resource {
  target          = azurerm_key_vault.main
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd"
  }
}

override_resource {
  target          = azurerm_user_assigned_identity.api
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-id"
    principal_id = "77777777-6666-5555-4444-333333333333"
    client_id    = "22222222-6666-5555-4444-333333333333"
    tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
}

override_resource {
  target          = azurerm_user_assigned_identity.push[0]
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-push-id"
    principal_id = "88888888-6666-5555-4444-333333333333"
    client_id    = "33333333-6666-5555-4444-333333333333"
    tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
}

variables {
  subscription_id     = "11111111-2222-3333-4444-555555555555"
  env                 = "dev"
  env_kind            = "development"
  project             = "acme"
  admin_email         = "owner@example.com"
  admin_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys         = { ios = "ck_ios_0123456789abcdef0123456789abcdef", android = "ck_android_0123456789abcdef0123456789abcdef" }
  static_dir          = "./tests/fixtures/static"
  api_image_tag       = "build-1"
}

run "push_off_creates_no_push_resource" {
  command = plan

  assert {
    condition = (
      length(azurerm_user_assigned_identity.push) == 0 && length(azurerm_container_app_job.push) == 0 &&
      length(azurerm_role_assignment.push_secrets) == 0 && length(azurerm_cosmosdb_sql_role_assignment.push) == 0 &&
      length(azurerm_role_assignment.push_registry_pull) == 0
    )
    error_message = "Without push_fcm_project_id no push resource exists."
  }

  assert {
    condition     = length([for name in keys(local.api_plain_env) : name if startswith(name, "AYUMI_PUSH_")]) == 0
    error_message = "Without push the API has no AYUMI_PUSH_ variable."
  }

  assert {
    condition     = output.push_worker_identity == null && output.push_google_member == ""
    error_message = "Without push the push outputs are empty."
  }
}

run "phase_one_creates_only_the_managed_identity" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
  }

  assert {
    condition     = length(azurerm_user_assigned_identity.push) == 1 && length(azurerm_container_app_job.push) == 0 && length(azurerm_cosmosdb_sql_role_assignment.push) == 0 && length(azurerm_role_assignment.push_secrets) == 0
    error_message = "Phase 1 creates the managed identity and nothing else."
  }

  assert {
    condition     = length([for name in keys(local.api_plain_env) : name if startswith(name, "AYUMI_PUSH_")]) == 0
    error_message = "Push stays off on the API until the audience is given."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "push_wif_audience")]) == 1
    error_message = "warnings says that push stays off."
  }

  assert {
    condition     = output.push_worker_identity.principal_id == "88888888-6666-5555-4444-333333333333" && output.push_worker_identity.client_id == "33333333-6666-5555-4444-333333333333"
    error_message = "push_worker_identity gives the principal id and the client id."
  }

  assert {
    condition     = output.push_google_member == "principal://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool>/subject/88888888-6666-5555-4444-333333333333"
    error_message = "push_google_member leaves the number and the pool to be filled."
  }
}

run "phase_two_runs_a_scheduled_job_without_ingress" {
  command = plan

  variables {
    push_fcm_project_id       = "example-app-1"
    push_wif_audience         = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev"
    push_azure_token_audience = "api://acme-dev-push"
  }

  assert {
    condition = (
      azurerm_container_app_job.push[0].schedule_trigger_config[0].cron_expression == "*/5 * * * *" &&
      azurerm_container_app_job.push[0].schedule_trigger_config[0].parallelism == 1 &&
      azurerm_container_app_job.push[0].schedule_trigger_config[0].replica_completion_count == 1 &&
      azurerm_container_app_job.push[0].replica_retry_limit == 0 &&
      azurerm_container_app_job.push[0].replica_timeout_in_seconds == 300 &&
      length(azurerm_container_app_job.push[0].manual_trigger_config) == 0 &&
      length(azurerm_container_app_job.push[0].event_trigger_config) == 0
    )
    error_message = "The job runs every 5 minutes, one replica, no retry, 300 seconds, started only by its schedule."
  }

  assert {
    condition = (
      azurerm_container_app_job.push[0].template[0].container[0].command == tolist(["node", "dist/push-worker/index.mjs", "--once"]) &&
      azurerm_container_app_job.push[0].template[0].container[0].image == "acmedev0123abcd.azurecr.io/acme-dev-api:build-1" &&
      azurerm_container_app_job.push[0].template[0].container[0].cpu == 0.25 &&
      azurerm_container_app_job.push[0].template[0].container[0].memory == "0.5Gi"
    )
    error_message = "The job runs the API image with the push worker entry on 0.25 vCPU and 0.5 GiB."
  }

  assert {
    condition     = azurerm_container_app_job.push[0].identity[0].identity_ids == toset(["/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-push-id"])
    error_message = "The job runs as its own managed identity."
  }

  assert {
    condition     = contains([for env in azurerm_container_app_job.push[0].template[0].container[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AZURE_CLIENT_ID=33333333-6666-5555-4444-333333333333")
    error_message = "AZURE_CLIENT_ID names the push identity."
  }

  assert {
    condition = (
      local.api_plain_env["AYUMI_PUSH_FCM_PROJECT_ID"] == "example-app-1" &&
      local.api_plain_env["AYUMI_PUSH_CREDENTIALS"] == "azure" &&
      local.api_plain_env["AYUMI_PUSH_WIF_AUDIENCE"] == "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev" &&
      local.api_plain_env["AYUMI_PUSH_AZURE_TOKEN_AUDIENCE"] == "api://acme-dev-push" &&
      local.api_plain_env["AYUMI_PUSH_TICK_MINUTES"] == "5" &&
      local.api_plain_env["AYUMI_PUSH_DAILY_LIMIT"] == "50000" &&
      local.api_plain_env["AYUMI_PUSH_MAX_DEVICES"] == "200000" &&
      local.api_plain_env["AYUMI_PUSH_CONCURRENCY"] == "20" &&
      !contains(keys(local.api_plain_env), "AYUMI_PUSH_WIF_SERVICE_ACCOUNT")
    )
    error_message = "The API carries the push variables with their defaults."
  }

  assert {
    condition = (
      toset([for env in azurerm_container_app_job.push[0].template[0].container[0].env : env.name]) ==
      setunion(setsubtract(toset(keys(local.api_plain_env)), ["PORT"]), keys(local.api_secret_env), ["SECRETS_REVISION", "AZURE_CLIENT_ID"])
    )
    error_message = "The job has the API's environment and secrets, without a port."
  }

  assert {
    condition = alltrue([
      for env in azurerm_container_app_job.push[0].template[0].container[0].env : env.name != "GOOGLE_APPLICATION_CREDENTIALS"
    ])
    error_message = "No credential file is ever named (SEC-83)."
  }

  assert {
    condition = (
      azurerm_cosmosdb_sql_role_assignment.push[0].scope == azurerm_cosmosdb_sql_role_assignment.api.scope &&
      azurerm_cosmosdb_sql_role_assignment.push[0].principal_id == "88888888-6666-5555-4444-333333333333"
    )
    error_message = "The push identity has the API's data role at the container scope (SEC-43)."
  }

  assert {
    condition = (
      toset(keys(azurerm_role_assignment.push_secrets)) == toset(keys(azurerm_role_assignment.api_secrets)) &&
      alltrue([for assignment in azurerm_role_assignment.push_secrets : assignment.role_definition_name == "Key Vault Secrets User" && assignment.principal_id == "88888888-6666-5555-4444-333333333333"])
    )
    error_message = "The push identity reads the environment's own secrets, one by one."
  }

  assert {
    condition     = azurerm_role_assignment.api_uploads.principal_id != "88888888-6666-5555-4444-333333333333"
    error_message = "The push identity has no access to the image store."
  }

  assert {
    condition     = length(azurerm_role_assignment.push_registry_pull) == 1 && azurerm_role_assignment.push_registry_pull[0].role_definition_name == "AcrPull"
    error_message = "The push identity pulls the image from the environment's registry."
  }

  assert {
    condition     = output.push_google_member == "principal://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/subject/88888888-6666-5555-4444-333333333333"
    error_message = "push_google_member names the pool and the managed identity."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "push")]) == 0
    error_message = "Nothing of push is billed while idle."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-01: push")]) == 1
    error_message = "warnings names the outbound requests of push."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "SEC-83: push_wif_service_account is empty")]) == 1
    error_message = "warnings says that FCM refuses the federated token without a service account to impersonate."
  }
}

run "push_tuning_reaches_the_job" {
  command = plan

  variables {
    push_fcm_project_id       = "example-app-1"
    push_wif_audience         = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev"
    push_azure_token_audience = "api://acme-dev-push"
    push_wif_service_account  = "ayumi-push@example-app-1.iam.gserviceaccount.com"
    push_tick_minutes         = 1
    push_concurrency          = 1
  }

  assert {
    condition     = azurerm_container_app_job.push[0].schedule_trigger_config[0].cron_expression == "*/1 * * * *"
    error_message = "The schedule follows push_tick_minutes."
  }

  assert {
    condition = (
      contains([for env in azurerm_container_app_job.push[0].template[0].container[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_TICK_MINUTES=1") &&
      contains([for env in azurerm_container_app_job.push[0].template[0].container[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_CONCURRENCY=1") &&
      contains([for env in azurerm_container_app_job.push[0].template[0].container[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_WIF_SERVICE_ACCOUNT=ayumi-push@example-app-1.iam.gserviceaccount.com")
    )
    error_message = "The tuning values and the impersonated account reach the job."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "SEC-83")]) == 0
    error_message = "No warning about impersonation once the service account is set."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-01: push") && strcontains(line, "iamcredentials.googleapis.com")]) == 1
    error_message = "warnings names the credentials service among the outbound requests."
  }
}

run "push_audience_needs_the_token_audience" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_wif_audience   = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev"
  }

  expect_failures = [var.push_wif_audience]
}

run "push_audience_needs_the_project" {
  command = plan

  variables {
    push_wif_audience = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev"
  }

  expect_failures = [var.push_wif_audience]
}

run "push_token_audience_needs_the_project" {
  command = plan

  variables {
    push_azure_token_audience = "api://acme-dev-push"
  }

  expect_failures = [var.push_azure_token_audience]
}

run "push_token_audience_must_be_an_api_uri" {
  command = plan

  variables {
    push_fcm_project_id       = "example-app-1"
    push_azure_token_audience = "https://acme-dev-push.example.com"
  }

  expect_failures = [var.push_azure_token_audience]
}

run "push_project_id_must_match_the_pattern" {
  command = plan

  variables {
    push_fcm_project_id = "app"
  }

  expect_failures = [var.push_fcm_project_id]
}

run "push_tick_minutes_has_bounds" {
  command = plan

  variables {
    push_tick_minutes = 30
  }

  expect_failures = [var.push_tick_minutes]
}

run "push_daily_limit_has_bounds" {
  command = plan

  variables {
    push_daily_limit = 1.5
  }

  expect_failures = [var.push_daily_limit]
}
