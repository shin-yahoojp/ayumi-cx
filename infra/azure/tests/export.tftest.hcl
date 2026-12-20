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
  target          = azurerm_user_assigned_identity.export[0]
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-export-id"
    principal_id = "88888888-6666-5555-4444-333333333333"
    client_id    = "33333333-6666-5555-4444-333333333333"
    tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
}

override_resource {
  target          = azurerm_storage_account.uploads
  override_during = plan
  values = {
    id                    = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg/providers/Microsoft.Storage/storageAccounts/acmedevuploads"
    primary_blob_endpoint = "https://acmedevuploads.blob.core.windows.net/"
  }
}

override_resource {
  target          = azurerm_storage_container.uploads
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg/providers/Microsoft.Storage/storageAccounts/acmedevuploads/blobServices/default/containers/uploads"
  }
}

override_resource {
  target          = azurerm_role_definition.api_uploads
  override_during = plan
  values = {
    role_definition_resource_id = "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/99999999-8888-7777-6666-555555555556"
  }
}

override_resource {
  target          = azurerm_storage_container.export[0]
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg/providers/Microsoft.Storage/storageAccounts/acmedevuploads/blobServices/default/containers/export"
  }
}

override_resource {
  target          = azurerm_role_definition.export_store[0]
  override_during = plan
  values = {
    role_definition_resource_id = "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/99999999-8888-7777-6666-555555555555"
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

run "export_off_creates_no_export_resource" {
  command = plan

  assert {
    condition = (
      length(azurerm_storage_container.export) == 0 && length(azurerm_storage_management_policy.export) == 0 &&
      length(azurerm_role_definition.export_store) == 0 && length(azurerm_user_assigned_identity.export) == 0 &&
      length(azurerm_role_assignment.export_store) == 0 && length(azurerm_role_assignment.export_registry_pull) == 0 &&
      length(azurerm_cosmosdb_sql_role_assignment.export) == 0 && length(azurerm_container_app_job.export) == 0 &&
      length(time_sleep.export_roles_ready) == 0
    )
    error_message = "Without enable_export no export resource exists."
  }

  assert {
    condition     = length([for name in keys(local.api_plain_env) : name if startswith(name, "AYUMI_EXPORT")]) == 0
    error_message = "Without export the API has no AYUMI_EXPORT variable."
  }

  assert {
    condition     = output.export_store == "" && length([for line in output.always_billed : line if strcontains(line, "export")]) == 0 && length([for line in output.warnings : line if strcontains(line, "export")]) == 0
    error_message = "Without export the store is empty and nothing of export is named in the outputs."
  }
}

run "export_creates_a_private_container_that_expires_its_files" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      azurerm_storage_container.export[0].name == "export" &&
      azurerm_storage_container.export[0].container_access_type == "private" &&
      azurerm_storage_container.export[0].name != azurerm_storage_container.uploads.name &&
      azurerm_storage_container.export[0].storage_account_id == azurerm_storage_account.uploads.id
    )
    error_message = "The export container is private and separate from the container of uploaded images, in the same account."
  }

  assert {
    condition = (
      azurerm_storage_account.uploads.shared_access_key_enabled == false &&
      azurerm_storage_account.uploads.allow_nested_items_to_be_public == false &&
      azurerm_storage_account.uploads.min_tls_version == "TLS1_2" &&
      azurerm_storage_account.uploads.https_traffic_only_enabled == true
    )
    error_message = "The account has no key, no public access and TLS 1.2 or later."
  }

  assert {
    condition = (
      one(azurerm_storage_management_policy.export[0].rule).enabled &&
      one(one(azurerm_storage_management_policy.export[0].rule).filters).prefix_match == toset(["export/"]) &&
      one(one(azurerm_storage_management_policy.export[0].rule).filters).blob_types == toset(["blockBlob"]) &&
      one(one(one(azurerm_storage_management_policy.export[0].rule).actions).base_blob).delete_after_days_since_modification_greater_than == 30
    )
    error_message = "Files of the container export are deleted 30 days (export_retention_days) after their last change, and the images are not."
  }

  assert {
    condition     = output.export_store == "https://acmedevuploads.blob.core.windows.net/export"
    error_message = "export_store names the container."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "Storage container export")]) == 1
    error_message = "always_billed names the export container while it exists."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-16")]) == 1 && length([for line in output.warnings : line if strcontains(line, "PRIV-07")]) == 1
    error_message = "warnings says that the files are pseudonymous personal data and how long they stay."
  }
}

run "export_worker_may_only_write_blobs_and_reads_no_secret" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      one(azurerm_role_definition.export_store[0].permissions).data_actions == toset(["Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write"]) &&
      try(length(one(azurerm_role_definition.export_store[0].permissions).actions), 0) == 0 &&
      azurerm_role_definition.export_store[0].assignable_scopes == tolist([azurerm_storage_container.export[0].id])
    )
    error_message = "The export role can only write blobs, and only in the export container: no read, no list, no delete (SEC-87)."
  }

  assert {
    condition = (
      azurerm_role_assignment.export_store[0].scope == azurerm_storage_container.export[0].id &&
      azurerm_role_assignment.export_store[0].principal_id == "88888888-6666-5555-4444-333333333333" &&
      azurerm_role_assignment.export_store[0].role_definition_id == "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/99999999-8888-7777-6666-555555555555"
    )
    error_message = "The export identity holds the export role on the export container alone."
  }

  assert {
    condition     = azurerm_role_assignment.api_uploads.scope == azurerm_storage_container.uploads.id && azurerm_role_assignment.api_uploads.principal_id == "77777777-6666-5555-4444-333333333333"
    error_message = "Only the API's identity reaches the image container, and it has no role on the export container."
  }

  assert {
    condition = (
      azurerm_cosmosdb_sql_role_assignment.export[0].scope == azurerm_cosmosdb_sql_role_assignment.api.scope &&
      azurerm_cosmosdb_sql_role_assignment.export[0].principal_id == "88888888-6666-5555-4444-333333333333"
    )
    error_message = "The export identity has a data role at the API's container scope."
  }

  assert {
    condition     = length(azurerm_role_assignment.export_registry_pull) == 1 && azurerm_role_assignment.export_registry_pull[0].role_definition_name == "AcrPull"
    error_message = "The export identity pulls the image from the environment's registry."
  }

  assert {
    condition     = length([for name, assignment in azurerm_role_assignment.api_secrets : name if assignment.principal_id == "88888888-6666-5555-4444-333333333333"]) == 0
    error_message = "No Key Vault role is granted to the export identity."
  }

  assert {
    condition     = length(azurerm_container_app_job.export[0].secret) == 0 && alltrue([for env in azurerm_container_app_job.export[0].template[0].container[0].env : env.secret_name == null || env.secret_name == ""])
    error_message = "The job holds no secret and no environment variable refers to one."
  }
}

run "export_worker_is_a_job_that_runs_once_an_hour" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      azurerm_container_app_job.export[0].schedule_trigger_config[0].cron_expression == "15 * * * *" &&
      azurerm_container_app_job.export[0].schedule_trigger_config[0].parallelism == 1 &&
      azurerm_container_app_job.export[0].schedule_trigger_config[0].replica_completion_count == 1 &&
      azurerm_container_app_job.export[0].replica_retry_limit == 0 &&
      azurerm_container_app_job.export[0].replica_timeout_in_seconds == 300 &&
      length(azurerm_container_app_job.export[0].manual_trigger_config) == 0 &&
      length(azurerm_container_app_job.export[0].event_trigger_config) == 0
    )
    error_message = "The job runs at minute 15 of every hour, one replica, no retry, 300 seconds, started only by its schedule."
  }

  assert {
    condition = (
      azurerm_container_app_job.export[0].template[0].container[0].command == tolist(["node", "/app/dist/export-worker/index.mjs", "--once"]) &&
      azurerm_container_app_job.export[0].template[0].container[0].image == "acmedev0123abcd.azurecr.io/acme-dev-api:build-1" &&
      azurerm_container_app_job.export[0].template[0].container[0].cpu == 0.25 &&
      azurerm_container_app_job.export[0].template[0].container[0].memory == "0.5Gi"
    )
    error_message = "The job runs the API image with the export worker entry and --once on 0.25 vCPU and 0.5 GiB."
  }

  assert {
    condition     = azurerm_container_app_job.export[0].identity[0].identity_ids == toset(["/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-export-id"])
    error_message = "The job runs as its own managed identity."
  }

  assert {
    condition     = length(azurerm_container_app_job.export[0].name) <= 32 && can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", azurerm_container_app_job.export[0].name))
    error_message = "The job name fits the 32 characters and the characters Container Apps allows."
  }
}

run "export_reaches_the_api_and_the_worker_through_their_variables" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      local.api_plain_env["AYUMI_EXPORT"] == "on" &&
      local.api_plain_env["AYUMI_EXPORT_RETENTION_DAYS"] == "30" &&
      length([for name in keys(local.api_plain_env) : name if startswith(name, "AYUMI_EXPORT") && name != "AYUMI_EXPORT" && name != "AYUMI_EXPORT_RETENTION_DAYS"]) == 0
    )
    error_message = "The API gets the switch and the retention, and nothing of the worker's location."
  }

  assert {
    condition = (
      toset([for env in azurerm_container_app_job.export[0].template[0].container[0].env : "${env.name}=${env.value}"]) == toset([
        "AYUMI_CLOUD=azure",
        "AYUMI_REGION=japaneast",
        "AYUMI_STORAGE=cosmosdb",
        "AYUMI_COSMOS_ENDPOINT=https://acme-dev-cosmos-0123abcd.documents.azure.com:443/",
        "AYUMI_COSMOS_DATABASE=acme-dev",
        "AYUMI_COSMOS_CONTAINER=acme-dev-data",
        "AYUMI_EVENT_RETENTION_DAYS=180",
        "AYUMI_EXPORT=on",
        "AYUMI_EXPORT_STORAGE=azure-blob",
        "AYUMI_BLOB_ENDPOINT=https://acmedevuploads.blob.core.windows.net/",
        "AYUMI_EXPORT_BLOB_CONTAINER=export",
        "AYUMI_EXPORT_READ_BYTES_PER_SECOND=409600",
        "AZURE_CLIENT_ID=33333333-6666-5555-4444-333333333333",
      ])
    )
    error_message = "The worker gets exactly the variables it reads and its identity's client id: no secret, no sign-in or web setting."
  }
}

run "export_retention_follows_the_variable" {
  command = plan

  variables {
    enable_export         = true
    export_retention_days = 7
    event_retention_days  = 7
  }

  assert {
    condition = (
      one(one(one(azurerm_storage_management_policy.export[0].rule).actions).base_blob).delete_after_days_since_modification_greater_than == 7 &&
      local.api_plain_env["AYUMI_EXPORT_RETENTION_DAYS"] == "7"
    )
    error_message = "The lifecycle policy and the API use export_retention_days."
  }
}

run "export_read_rate_follows_the_variable" {
  command = plan

  variables {
    enable_export                = true
    export_read_bytes_per_second = 100000000
  }

  assert {
    condition     = contains([for env in azurerm_container_app_job.export[0].template[0].container[0].env : "${env.name}=${env.value}"], "AYUMI_EXPORT_READ_BYTES_PER_SECOND=100000000")
    error_message = "The worker reads at the pace of export_read_bytes_per_second."
  }
}

run "export_read_rate_must_be_at_least_what_the_worker_accepts" {
  command = plan

  variables {
    export_read_bytes_per_second = 4095
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_read_rate_must_be_at_most_what_the_worker_accepts" {
  command = plan

  variables {
    export_read_bytes_per_second = 100000001
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_read_rate_must_be_a_whole_number" {
  command = plan

  variables {
    export_read_bytes_per_second = 4096.5
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_retention_must_be_a_whole_number_of_days" {
  command = plan

  variables {
    export_retention_days = 1.5
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_must_be_at_least_one_day" {
  command = plan

  variables {
    export_retention_days = 0
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_cannot_exceed_the_event_retention" {
  command = plan

  variables {
    enable_export         = true
    export_retention_days = 181
  }

  expect_failures = [var.export_retention_days]
}

run "export_off_accepts_an_event_retention_shorter_than_the_default_export_retention" {
  command = plan

  variables {
    event_retention_days = 14
  }

  assert {
    condition     = var.export_retention_days == 30
    error_message = "With export off, a short event retention plans with the default export_retention_days."
  }
}
