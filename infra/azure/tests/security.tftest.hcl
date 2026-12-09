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
    role_definition_resource_id = "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/99999999-8888-7777-6666-555555555555"
  }
}

override_resource {
  target          = azurerm_resource_group.data
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.master
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/master-secret/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/master-secret"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/master-secret"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.token
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/token-secret/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/token-secret"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/token-secret"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.identity
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/identity-secret/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/identity-secret"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/identity-secret"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.admin_password
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/bootstrap-password/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/bootstrap-password"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/bootstrap-password"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.edge
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/edge-secret/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/edge-secret"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/edge-secret"
  }
}

override_resource {
  target          = azurerm_key_vault_secret.oidc_client_secret
  override_during = plan
  values = {
    id                      = "https://acmedev0123abcd.vault.azure.net/secrets/oidc-client-secret/0123456789abcdef0123456789abcdef"
    versionless_id          = "https://acmedev0123abcd.vault.azure.net/secrets/oidc-client-secret"
    resource_versionless_id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd/secrets/oidc-client-secret"
  }
}

override_resource {
  target          = random_bytes.edge["1"]
  override_during = plan
  values = {
    base64 = "previous-edge-value"
  }
}

override_resource {
  target          = random_bytes.edge["2"]
  override_during = plan
  values = {
    base64 = "current-edge-value"
  }
}

variables {
  subscription_id     = "11111111-2222-3333-4444-555555555555"
  env                 = "dev"
  env_kind            = "development"
  project             = "acme"
  admin_email         = "owner@example.com"
  admin_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys         = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  static_dir          = "./tests/fixtures/static"
  api_image_tag       = "build-1"
}


run "database_is_serverless_strong_and_keyless" {
  command = plan

  assert {
    condition     = azurerm_cosmosdb_account.main.consistency_policy[0].consistency_level == "Strong"
    error_message = "strong consistency"
  }

  assert {
    condition     = one([for capability in azurerm_cosmosdb_account.main.capabilities : capability.name]) == "EnableServerless"
    error_message = "serverless mode"
  }

  assert {
    condition     = azurerm_cosmosdb_account.main.local_authentication_enabled == false
    error_message = "local authentication must be disabled"
  }

  assert {
    condition     = azurerm_cosmosdb_account.main.minimal_tls_version == "Tls12"
    error_message = "TLS 1.2 minimum"
  }

  assert {
    condition     = azurerm_cosmosdb_account.main.backup[0].type == "Continuous"
    error_message = "continuous backup"
  }

  assert {
    condition     = azurerm_cosmosdb_sql_container.main.partition_key_paths == tolist(["/pk"]) && azurerm_cosmosdb_sql_container.main.default_ttl == -1
    error_message = "partition key /pk and per-item time-to-live"
  }

  assert {
    condition     = contains([for path in azurerm_cosmosdb_sql_container.main.indexing_policy[0].excluded_path : path.path], "/*")
    error_message = "data must be excluded from indexing"
  }

  assert {
    condition     = sort([for path in azurerm_cosmosdb_sql_container.main.indexing_policy[0].included_path : path.path]) == sort(["/pk/?", "/sk/?"])
    error_message = "only pk and sk are indexed: data and the write token w stay excluded"
  }
}

run "data_role_is_limited_to_the_container" {
  command = plan

  assert {
    condition     = !anytrue([for action in one(azurerm_cosmosdb_sql_role_definition.api.permissions).data_actions : strcontains(action, "*")])
    error_message = "no wildcard data action"
  }

  assert {
    condition = toset(one(azurerm_cosmosdb_sql_role_definition.api.permissions).data_actions) == toset([
      "Microsoft.DocumentDB/databaseAccounts/readMetadata",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/create",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/read",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/replace",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/upsert",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/delete",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/executeQuery",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/readChangeFeed",
    ])
    error_message = "the data role grants exactly the actions the driver needs; SDK queries need executeQuery and readChangeFeed"
  }

  assert {
    condition     = length(azurerm_cosmosdb_sql_role_definition.api.assignable_scopes) == 1 && endswith(one(azurerm_cosmosdb_sql_role_definition.api.assignable_scopes), "/colls/acme-dev-data")
    error_message = "role is assignable only to the one container"
  }

  assert {
    condition     = endswith(azurerm_cosmosdb_sql_role_assignment.api.scope, "/dbs/acme-dev/colls/acme-dev-data")
    error_message = "assignment scope is the one container"
  }
}

run "key_vault_uses_roles_and_protection" {
  command = plan

  assert {
    condition     = azurerm_key_vault.main.rbac_authorization_enabled && azurerm_key_vault.main.purge_protection_enabled
    error_message = "role-based access and purge protection by default"
  }

  assert {
    condition     = length(azurerm_management_lock.cosmos) == 1 && length(azurerm_management_lock.key_vault) == 1 && azurerm_management_lock.cosmos[0].lock_level == "CanNotDelete"
    error_message = "delete locks by default"
  }

  assert {
    condition     = azurerm_management_lock.cosmos[0].scope == "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg" && azurerm_cosmosdb_account.main.resource_group_name == "acme-dev-data-rg"
    error_message = "the database lock sits on the data resource group, which outlives the account in every destroy order"
  }

  assert {
    condition     = can(regex("depends_on\\s*=\\s*\\[azurerm_management_lock\\.cosmos,\\s*azurerm_key_vault_secret\\.master\\]", file("${path.module}/database.tf")))
    error_message = "the account is destroyed before its lock and before the master secret"
  }

  assert {
    condition     = can(regex("recover_soft_deleted_secrets\\s*=\\s*false", file("${path.module}/versions.tf")))
    error_message = "a soft-deleted master secret is never recovered and overwritten"
  }
}

run "locks_and_purge_protection_follow_the_switch" {
  command = plan

  variables {
    deletion_protection = false
  }

  assert {
    condition     = length(azurerm_management_lock.cosmos) == 0 && length(azurerm_management_lock.key_vault) == 0 && !azurerm_key_vault.main.purge_protection_enabled
    error_message = "no locks and no purge protection when switched off"
  }
}

run "api_identity_has_scoped_roles_only" {
  command = plan

  assert {
    condition     = alltrue([for name, assignment in azurerm_role_assignment.api_secrets : assignment.role_definition_name == "Key Vault Secrets User"])
    error_message = "secrets are read with the read-only secrets role"
  }

  assert {
    condition     = sort(keys(azurerm_role_assignment.api_secrets)) == sort(["master-secret", "token-secret", "identity-secret", "bootstrap-password"])
    error_message = "one assignment per secret of the API, none on the vault"
  }

  assert {
    condition     = azurerm_role_assignment.api_registry_pull[0].role_definition_name == "AcrPull"
    error_message = "registry pull role"
  }
}

run "secrets_are_written_without_state" {
  command = plan

  assert {
    condition     = azurerm_key_vault_secret.master.value_wo_version == 1 && azurerm_key_vault_secret.token.value_wo_version == 1
    error_message = "write-only versions start at 1"
  }

  assert {
    condition = alltrue([
      for secret in [
        azurerm_key_vault_secret.master,
        azurerm_key_vault_secret.token,
        azurerm_key_vault_secret.identity,
        azurerm_key_vault_secret.admin_password[0],
      ] : secret.value == null
    ])
    error_message = "no secret is written through the stored value argument"
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.value if env.name == "SECRETS_REVISION"]) == "admin_password1.edge1.identity1.oidc_client_secret1.recovery_password1.token1"
    error_message = "the revision marker names every secret version"
  }
}

run "the_api_selects_its_user_assigned_identity" {
  command = plan

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.value if env.name == "AZURE_CLIENT_ID"]) == "22222222-6666-5555-4444-333333333333"
    error_message = "AZURE_CLIENT_ID must carry the client id of the API identity, or DefaultAzureCredential asks for a system-assigned identity the app does not have"
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.secret_name if env.name == "AZURE_CLIENT_ID"]) == null
    error_message = "the client id is not a secret"
  }

  assert {
    condition     = azurerm_container_app.api.identity[0].type == "UserAssigned" && azurerm_container_app.api.identity[0].identity_ids == toset([azurerm_user_assigned_identity.api.id])
    error_message = "the app carries exactly the one user-assigned identity the client id names"
  }
}

run "the_app_follows_the_latest_secret_version" {
  command = plan

  assert {
    condition = alltrue([
      for secret in azurerm_container_app.api.secret :
      secret.key_vault_secret_id == "https://acmedev0123abcd.vault.azure.net/secrets/${secret.name}"
    ])
    error_message = "every reference is the versionless secret URL, so a version stored with the Azure tooling reaches the app"
  }
}

run "a_raised_secret_version_starts_a_new_revision" {
  command = plan

  variables {
    secret_versions = { token = 2 }
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.value if env.name == "SECRETS_REVISION"]) == "admin_password1.edge1.identity1.oidc_client_secret1.recovery_password1.token2"
    error_message = "a raised version changes the revision template, which restarts the API"
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.secret_name if env.name == "AYUMI_TOKEN_SECRET"]) == "token-secret"
    error_message = "the secret itself is still read from its reference"
  }
}

run "raising_a_secret_version_changes_only_that_secret" {
  command = plan

  variables {
    secret_versions = { token = 3, admin_password = 2 }
  }

  assert {
    condition     = azurerm_key_vault_secret.token.value_wo_version == 3 && azurerm_key_vault_secret.identity.value_wo_version == 1 && azurerm_key_vault_secret.admin_password[0].value_wo_version == 2
    error_message = "versions per secret, missing keys default to 1"
  }
}

run "edge_secret_rotates_as_current_and_previous" {
  command = plan

  variables {
    enable_edge     = true
    secret_versions = { edge = 2 }
  }

  assert {
    condition     = length(random_bytes.edge) == 2 && contains(keys(random_bytes.edge), "1") && contains(keys(random_bytes.edge), "2")
    error_message = "both edge secret generations exist"
  }

  assert {
    condition     = azurerm_key_vault_secret.edge[0].value_wo_version == 2 && azurerm_key_vault_secret.edge[0].value == null
    error_message = "edge secret version, written write-only"
  }

  assert {
    condition     = local.edge_secret_for_api == "current-edge-value,previous-edge-value"
    error_message = "the API receives current,previous"
  }

  assert {
    condition     = one([for header in azurerm_cdn_frontdoor_rule.origin_auth[0].actions[0].modify_request_header : header.header_value if header.header_name == "X-Ayumi-Edge-Auth"]) == "current-edge-value"
    error_message = "the edge sends only the current value"
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.value if env.name == "SECRETS_REVISION"]) == "admin_password1.edge2.identity1.oidc_client_secret1.recovery_password1.token1"
    error_message = "the edge rotation restarts the API"
  }

  assert {
    condition     = strcontains(regex("(?s)\"origin_auth\" \\{.*?\\n\\}", file("${path.module}/edge.tf")), "depends_on = [azurerm_container_app.api]")
    error_message = "the edge rule waits for the app, so the API holds both values before the edge changes"
  }
}

run "first_edge_secret_has_no_previous" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = length(random_bytes.edge) == 1 && !local.has_edge_previous
    error_message = "a first secret has no previous value"
  }
}

run "no_edge_means_no_edge_secret" {
  command = plan

  assert {
    condition     = length(azurerm_key_vault_secret.edge) == 0 && length(random_bytes.edge) == 0 && length(azurerm_cdn_frontdoor_profile.edge) == 0
    error_message = "no edge secret and no Front Door without the edge"
  }
}

run "recovery_secret_only_with_recovery_owner" {
  command = plan

  assert {
    condition     = length(azurerm_key_vault_secret.recovery_password) == 0
    error_message = "no recovery secret without a recovery owner"
  }
}

run "recovery_owner_needs_its_hash" {
  command = plan

  variables {
    recovery_owner_email = "recover@example.com"
  }

  expect_failures = [azurerm_key_vault_secret.recovery_password]
}

run "recovery_secret_with_hash" {
  command = plan

  variables {
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  }

  assert {
    condition     = length(azurerm_key_vault_secret.recovery_password) == 1 && azurerm_container_app.api.template[0].container[0].env != null
    error_message = "recovery secret exists"
  }
}

run "api_scales_to_zero_with_a_ceiling" {
  command = plan

  variables {
    max_instances = 7
  }

  assert {
    condition     = azurerm_container_app.api.template[0].min_replicas == 0 && azurerm_container_app.api.template[0].max_replicas == 7
    error_message = "scale to zero with the configured maximum"
  }

  assert {
    condition     = one(azurerm_container_app.api.template[0].http_scale_rule).concurrent_requests == "40"
    error_message = "40 concurrent requests per replica"
  }
}

run "the_scale_rule_threshold_follows_max_request_concurrency" {
  command = plan

  variables {
    max_request_concurrency = 12
  }

  assert {
    condition     = one(azurerm_container_app.api.template[0].http_scale_rule).concurrent_requests == "12"
    error_message = "the scale-rule threshold is the variable max_request_concurrency"
  }

  assert {
    condition     = azurerm_container_app.api.template[0].container[0].memory == "1Gi" && azurerm_container_app.api.template[0].container[0].cpu == 0.5
    error_message = "memory and matching cpu"
  }
}

run "memory_maps_to_cpu" {
  command = plan

  variables {
    memory_mb = 2048
  }

  assert {
    condition     = azurerm_container_app.api.template[0].container[0].memory == "2Gi" && azurerm_container_app.api.template[0].container[0].cpu == 1
    error_message = "2048 MiB goes with one core"
  }
}

run "ingress_is_https_only" {
  command = plan

  assert {
    condition     = azurerm_container_app.api.ingress[0].allow_insecure_connections == false && azurerm_container_app.api.ingress[0].target_port == 8787
    error_message = "ingress redirects plain HTTP and targets the API port"
  }

  assert {
    condition     = azurerm_container_app.api.revision_mode == "Single"
    error_message = "single revision mode"
  }
}

run "secrets_come_from_key_vault_references" {
  command = plan

  assert {
    condition     = sort([for secret in azurerm_container_app.api.secret : secret.name]) == sort(["master-secret", "token-secret", "identity-secret", "bootstrap-password"])
    error_message = "every API secret is a named key vault reference"
  }
}

run "registry_is_private_and_keyless" {
  command = plan

  assert {
    condition     = azurerm_container_registry.api[0].admin_enabled == false && azurerm_container_registry.api[0].anonymous_pull_enabled == false
    error_message = "no admin user and no anonymous pull"
  }
}

run "logs_keep_the_configured_retention" {
  command = plan

  variables {
    log_retention_days = 90
  }

  assert {
    condition     = azurerm_log_analytics_workspace.main.retention_in_days == 90 && azurerm_log_analytics_workspace.main.local_authentication_enabled == false
    error_message = "retention and no shared key"
  }

  assert {
    condition     = sort([for log in azurerm_monitor_diagnostic_setting.app_environment.enabled_log : log.category]) == tolist(["ContainerAppConsoleLogs", "ContainerAppSystemLogs"])
    error_message = "only application and system logs are collected"
  }
}

run "edge_enforces_tls_https_and_secret" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = azurerm_cdn_frontdoor_profile.edge[0].sku_name == "Standard_AzureFrontDoor"
    error_message = "Front Door Standard"
  }

  assert {
    condition     = azurerm_cdn_frontdoor_route.api[0].https_redirect_enabled && azurerm_cdn_frontdoor_route.static[0].https_redirect_enabled && azurerm_cdn_frontdoor_route.api[0].forwarding_protocol == "HttpsOnly"
    error_message = "HTTP redirects to HTTPS and the origin is reached over HTTPS"
  }

  assert {
    condition     = azurerm_cdn_frontdoor_route.api[0].patterns_to_match == tolist(["/v1/*"]) && length(azurerm_cdn_frontdoor_route.api[0].cache) == 0
    error_message = "the API route is never cached"
  }

  assert {
    condition     = azurerm_cdn_frontdoor_origin.api[0].certificate_name_check_enabled
    error_message = "origin certificate check"
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_origin_group.api[0].health_probe) == 0
    error_message = "no health probe, which would keep the app awake"
  }

  assert {
    condition     = one([for header in azurerm_cdn_frontdoor_rule.origin_auth[0].actions[0].modify_request_header : header.header_name if header.header_name == "X-Ayumi-Edge-Auth"]) == "X-Ayumi-Edge-Auth"
    error_message = "the edge adds the edge secret header"
  }

  assert {
    condition     = one([for header in azurerm_cdn_frontdoor_rule.origin_auth[0].actions[0].modify_request_header : header.operator if header.header_name == "X-Azure-ClientIP"]) == "Overwrite"
    error_message = "the edge overwrites the client address header"
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_firewall_policy.edge) == 0
    error_message = "no WAF unless enabled"
  }
}

run "waf_blocks_every_client_above_the_rate" {
  command = plan

  variables {
    enable_edge = true
    enable_waf  = true
  }

  assert {
    condition     = azurerm_cdn_frontdoor_firewall_policy.edge[0].mode == "Prevention" && azurerm_cdn_frontdoor_firewall_policy.edge[0].custom_rule[0].type == "RateLimitRule" && azurerm_cdn_frontdoor_firewall_policy.edge[0].custom_rule[0].action == "Block"
    error_message = "prevention mode with a blocking rate limit"
  }

  assert {
    condition     = azurerm_cdn_frontdoor_firewall_policy.edge[0].custom_rule[0].rate_limit_duration_in_minutes == 1 && azurerm_cdn_frontdoor_firewall_policy.edge[0].custom_rule[0].rate_limit_threshold == 240
    error_message = "the default is 240 requests per minute"
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_security_policy.edge) == 1
    error_message = "the policy is attached"
  }
}

run "waf_threshold_follows_waf_requests_per_minute" {
  command = plan

  variables {
    enable_edge             = true
    enable_waf              = true
    waf_requests_per_minute = 90
  }

  assert {
    condition     = azurerm_cdn_frontdoor_firewall_policy.edge[0].custom_rule[0].rate_limit_threshold == 90
    error_message = "the threshold is waf_requests_per_minute"
  }
}

run "waf_is_on_by_default_for_production_with_the_edge" {
  command = plan

  variables {
    admin_allowed_addresses = ["203.0.113.0/24"]
    env_kind                = "production"
    enable_edge             = true
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_firewall_policy.edge) == 1 && length(azurerm_cdn_frontdoor_security_policy.edge) == 1
    error_message = "an unset enable_waf means a firewall policy in production"
  }
}

run "waf_is_off_by_default_outside_production" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_firewall_policy.edge) == 0 && length(azurerm_cdn_frontdoor_security_policy.edge) == 0
    error_message = "an unset enable_waf means no firewall policy outside production"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "no edge rate limit is applied")])
    error_message = "the warnings say that no edge rate limit applies"
  }
}

run "an_existing_firewall_policy_is_attached_and_none_is_created" {
  command = plan

  variables {
    enable_edge   = true
    waf_policy_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/shared-security/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/sharededge"
  }

  assert {
    condition     = length(azurerm_cdn_frontdoor_firewall_policy.edge) == 0 && azurerm_cdn_frontdoor_security_policy.edge[0].security_policies[0].firewall[0].cdn_frontdoor_firewall_policy_id == "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/shared-security/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/sharededge"
    error_message = "the edge uses the existing policy and the module creates none"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "managed outside this module")]) && !anytrue([for line in output.always_billed : strcontains(line, "WAF policy")])
    error_message = "the warnings name the existing policy and it is not billed to this environment"
  }
}

run "uploaded_images_are_private_and_protected_like_the_database" {
  command = plan

  assert {
    condition = (
      can(regex("^[a-z0-9]{3,24}$", azurerm_storage_account.uploads.name)) &&
      azurerm_storage_account.uploads.resource_group_name == "acme-dev-data-rg" &&
      azurerm_storage_account.uploads.shared_access_key_enabled == false &&
      azurerm_storage_account.uploads.allow_nested_items_to_be_public == false &&
      azurerm_storage_account.uploads.https_traffic_only_enabled == true &&
      azurerm_storage_account.uploads.min_tls_version == "TLS1_2" &&
      azurerm_storage_account.uploads.account_replication_type == "LRS" &&
      azurerm_storage_container.uploads.name == "uploads" &&
      azurerm_storage_container.uploads.container_access_type == "private"
    )
    error_message = "the image account sits in the locked data group, refuses shared keys, plain HTTP and public containers, and its one container is private"
  }

  assert {
    condition     = can(regex("depends_on\\s*=\\s*\\[azurerm_management_lock\\.cosmos\\]", file("${path.module}/uploads.tf")))
    error_message = "the image account is destroyed before the lock of the data group, so protection refuses its deletion"
  }

  assert {
    condition = (
      one(azurerm_role_definition.api_uploads.permissions).data_actions == toset([
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete",
      ]) &&
      try(length(one(azurerm_role_definition.api_uploads.permissions).actions), 0) == 0 &&
      azurerm_role_definition.api_uploads.assignable_scopes == tolist(["/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg/providers/Microsoft.Storage/storageAccounts/acmedevuploads/blobServices/default/containers/uploads"])
    )
    error_message = "the image role reads, writes and deletes blobs, and neither lists nor manages anything"
  }

  assert {
    condition = (
      azurerm_role_assignment.api_uploads.scope == "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-data-rg/providers/Microsoft.Storage/storageAccounts/acmedevuploads/blobServices/default/containers/uploads" &&
      azurerm_role_assignment.api_uploads.principal_id == "77777777-6666-5555-4444-333333333333" &&
      azurerm_role_assignment.api_uploads.role_definition_id == "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/99999999-8888-7777-6666-555555555555"
    )
    error_message = "the API identity holds the image role on the one container only"
  }

  assert {
    condition = (
      local.api_plain_env["AYUMI_OBJECT_STORAGE"] == "azure-blob" &&
      local.api_plain_env["AYUMI_BLOB_ENDPOINT"] == "https://acmedevuploads.blob.core.windows.net/" &&
      local.api_plain_env["AYUMI_BLOB_CONTAINER"] == "uploads" &&
      local.api_plain_env["AYUMI_IMAGE_TOTAL_MB"] == "100" &&
      output.uploaded_image_store == "${azurerm_storage_account.uploads.name}/uploads"
    )
    error_message = "the API knows its image container and the total, and the output names them"
  }
}

run "single_sign_on_reaches_the_api_with_its_secret_in_key_vault" {
  command = plan

  variables {
    oidc_issuer          = "https://id.example.com/tenant"
    oidc_client_id       = "ayumi-console"
    oidc_allowed_domains = ["example.com"]
    oidc_client_secret   = "client-secret-0123456789"
    password_sign_in     = "off"
    secret_versions      = { oidc_client_secret = 2 }
  }

  assert {
    condition = (
      local.api_plain_env["AYUMI_OIDC_ISSUER"] == "https://id.example.com/tenant" &&
      local.api_plain_env["AYUMI_OIDC_CLIENT_ID"] == "ayumi-console" &&
      local.api_plain_env["AYUMI_OIDC_ALLOWED_DOMAINS"] == "example.com" &&
      local.api_plain_env["AYUMI_PASSWORD_SIGN_IN"] == "off"
    )
    error_message = "the settings of single sign-on reach the API"
  }

  assert {
    condition = (
      azurerm_key_vault_secret.oidc_client_secret[0].value_wo_version == 2 &&
      local.api_secret_env["AYUMI_OIDC_CLIENT_SECRET"] == "oidc-client-secret" &&
      contains([for secret in azurerm_container_app.api.secret : secret.name], "oidc-client-secret") &&
      !contains(keys(local.api_plain_env), "AYUMI_OIDC_CLIENT_SECRET")
    )
    error_message = "the client secret is a write-only key vault secret read through a reference, never a plain value (SEC-44)"
  }
}

run "without_single_sign_on_there_is_no_client_secret" {
  command = plan

  assert {
    condition     = length(azurerm_key_vault_secret.oidc_client_secret) == 0 && !contains(keys(local.api_plain_env), "AYUMI_OIDC_ISSUER") && local.api_plain_env["AYUMI_PASSWORD_SIGN_IN"] == "on"
    error_message = "no client secret and no issuer without single sign-on; password sign-in stays on"
  }
}
