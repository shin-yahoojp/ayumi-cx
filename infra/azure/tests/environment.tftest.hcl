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


run "environment_without_edge" {
  command = plan

  assert {
    condition     = length(azurerm_container_app_job.email) == 0 && length(local.email_env) == 0
    error_message = "Email delivery defaults to disabled."
  }

  assert {
    condition = alltrue([
      for name, value in {
        AYUMI_ENV                    = "dev"
        AYUMI_ENV_KIND               = "development"
        AYUMI_CLOUD                  = "azure"
        AYUMI_REGION                 = "japaneast"
        AYUMI_PUBLIC_URL             = "https://acme-dev-api.example-env.japaneast.azurecontainerapps.io"
        AYUMI_STORAGE                = "cosmosdb"
        AYUMI_COSMOS_ENDPOINT        = "https://acme-dev-cosmos-0123abcd.documents.azure.com:443/"
        AYUMI_COSMOS_DATABASE        = "acme-dev"
        AYUMI_COSMOS_CONTAINER       = "acme-dev-data"
        AYUMI_CLIENT_KEY_WEB         = "ck_web_0123456789abcdef0123456789abcdef"
        AYUMI_IDENTITY_VERIFICATION  = "required"
        AYUMI_EDGE                   = "none"
        AYUMI_TRUSTED_PROXY_HOPS     = "1"
        AYUMI_BOOTSTRAP_ADMIN_EMAIL  = "owner@example.com"
        AYUMI_MFA                    = "required"
        AYUMI_PUBLISH_APPROVAL       = "required"
        AYUMI_TIMEZONE               = "UTC"
        AYUMI_EVENT_RETENTION_DAYS   = "180"
        AYUMI_PROFILE_RETENTION_DAYS = "395"
        AYUMI_COUNTER_SHARDS         = "4"
        AYUMI_LIVE_FEED              = "on"
        AYUMI_ALLOW_HTTP_LINKS       = "false"
        PORT                         = "8787"
      } : lookup(local.api_plain_env, name, null) == value
    ])
    error_message = "plain environment variables of the API"
  }

  assert {
    condition     = !contains(keys(local.api_plain_env), "AYUMI_CLIENT_ADDRESS_HEADER") && !contains(keys(local.api_secret_env), "AYUMI_EDGE_SECRET")
    error_message = "no edge settings without an edge"
  }

  assert {
    condition = local.api_secret_env == {
      AYUMI_MASTER_SECRET                 = "master-secret"
      AYUMI_TOKEN_SECRET                  = "token-secret"
      AYUMI_IDENTITY_SECRET               = "identity-secret"
      AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH = "bootstrap-password"
    }
    error_message = "secret environment variables are references to secret names"
  }

  assert {
    condition     = !anytrue([for name in keys(local.api_plain_env) : strcontains(name, "SECRET") || strcontains(name, "HASH")])
    error_message = "no secret value among the plain variables"
  }
}

run "environment_with_edge" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = local.api_plain_env["AYUMI_EDGE"] == "required" && local.api_plain_env["AYUMI_CLIENT_ADDRESS_HEADER"] == "X-Azure-ClientIP" && local.api_plain_env["AYUMI_TRUSTED_PROXY_HOPS"] == "0"
    error_message = "edge settings"
  }

  assert {
    condition     = local.api_secret_env["AYUMI_EDGE_SECRET"] == "edge-secret"
    error_message = "edge secret reference"
  }

  assert {
    condition     = local.api_plain_env["AYUMI_PUBLIC_URL"] == "https://acme-dev-edge-0123abcd-abcdefghijklmnop.z01.azurefd.net"
    error_message = "the API knows the edge host as its public URL"
  }
}

run "environment_with_lists_and_recovery" {
  command = plan

  variables {
    allowed_origins        = ["https://www.example.com", "https://shop.example.com:8443"]
    asset_origins          = ["https://img.example.org"]
    link_schemes           = ["exampleapp"]
    pii_keys               = ["nickname"]
    url_path_redact        = ["/orders/*"]
    client_keys            = { web = "ck_web_0123456789abcdef0123456789abcdef", ios = "ck_ios_0123456789abcdef0123456789abcdef", android = "ck_android_0123456789abcdef0123456789abcdef" }
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
    timezone               = "Asia/Tokyo"
    mfa                    = "optional"
    publish_approval       = "off"
    identity_verification  = "unverified"
    live_feed              = "off"
    counter_shards         = 8
  }

  assert {
    condition = alltrue([
      for name, value in {
        AYUMI_ALLOWED_ORIGINS       = "https://www.example.com,https://shop.example.com:8443"
        AYUMI_ASSET_ORIGINS         = "https://img.example.org"
        AYUMI_LINK_SCHEMES          = "exampleapp"
        AYUMI_PII_KEYS              = "nickname"
        AYUMI_URL_PATH_REDACT       = "/orders/*"
        AYUMI_CLIENT_KEY_IOS        = "ck_ios_0123456789abcdef0123456789abcdef"
        AYUMI_CLIENT_KEY_ANDROID    = "ck_android_0123456789abcdef0123456789abcdef"
        AYUMI_RECOVERY_OWNER_EMAIL  = "recover@example.com"
        AYUMI_TIMEZONE              = "Asia/Tokyo"
        AYUMI_MFA                   = "optional"
        AYUMI_PUBLISH_APPROVAL      = "off"
        AYUMI_IDENTITY_VERIFICATION = "unverified"
        AYUMI_LIVE_FEED             = "off"
        AYUMI_COUNTER_SHARDS        = "8"
      } : lookup(local.api_plain_env, name, null) == value
    ])
    error_message = "list and enumeration variables"
  }

  assert {
    condition     = local.api_plain_env["AYUMI_PII_PLAIN_KEYS"] == "" && local.api_plain_env["AYUMI_URL_QUERY_ALLOWLIST"] == "utm_source,utm_medium,utm_campaign,utm_term,utm_content"
    error_message = "an empty list is passed as an empty value and the query allowlist defaults to the five utm_ names"
  }

  assert {
    condition     = local.api_secret_env["AYUMI_RECOVERY_PASSWORD_HASH"] == "recovery-password"
    error_message = "recovery hash reference"
  }
}

run "every_variable_is_a_known_api_variable" {
  command = plan

  variables {
    enable_edge               = true
    recovery_owner_email      = "recover@example.com"
    allowed_origins           = ["https://www.example.com"]
    recovery_password_hash    = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
    push_fcm_project_id       = "example-app-1"
    push_wif_audience         = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/acme-dev"
    push_wif_service_account  = "ayumi-push@example-app-1.iam.gserviceaccount.com"
    push_azure_token_audience = "api://acme-dev-push"
  }

  assert {
    condition = alltrue([
      for name in concat(keys(local.api_plain_env), keys(local.api_secret_env)) :
      name == "PORT" || contains([
        "AYUMI_ENV", "AYUMI_ENV_KIND", "AYUMI_CLOUD", "AYUMI_REGION", "AYUMI_PUBLIC_URL", "AYUMI_STORAGE",
        "AYUMI_COSMOS_ENDPOINT", "AYUMI_COSMOS_DATABASE", "AYUMI_COSMOS_CONTAINER",
        "AYUMI_CLIENT_KEY_WEB", "AYUMI_CLIENT_KEY_IOS", "AYUMI_CLIENT_KEY_ANDROID",
        "AYUMI_ALLOWED_ORIGINS", "AYUMI_MASTER_SECRET", "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_VERIFICATION",
        "AYUMI_IDENTITY_SECRET", "AYUMI_EDGE", "AYUMI_EDGE_SECRET", "AYUMI_CLIENT_ADDRESS_HEADER",
        "AYUMI_TRUSTED_PROXY_HOPS", "AYUMI_ADMIN_ALLOWED_ADDRESSES", "AYUMI_BOOTSTRAP_ADMIN_EMAIL", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH",
        "AYUMI_RECOVERY_OWNER_EMAIL", "AYUMI_RECOVERY_PASSWORD_HASH", "AYUMI_MFA", "AYUMI_PUBLISH_APPROVAL",
        "AYUMI_TIMEZONE", "AYUMI_EVENT_RETENTION_DAYS", "AYUMI_PROFILE_RETENTION_DAYS", "AYUMI_COUNTER_SHARDS",
        "AYUMI_LIVE_FEED", "AYUMI_PII_KEYS", "AYUMI_PII_PLAIN_KEYS", "AYUMI_URL_QUERY_ALLOWLIST",
        "AYUMI_URL_PATH_REDACT", "AYUMI_ASSET_ORIGINS", "AYUMI_LINK_SCHEMES", "AYUMI_ALLOW_HTTP_LINKS",
        "AYUMI_OBJECT_STORAGE", "AYUMI_BLOB_ENDPOINT", "AYUMI_BLOB_CONTAINER", "AYUMI_IMAGE_TOTAL_MB",
        "AYUMI_PASSWORD_SIGN_IN", "AYUMI_OIDC_ISSUER", "AYUMI_OIDC_CLIENT_ID", "AYUMI_OIDC_CLIENT_SECRET",
        "AYUMI_OIDC_ALLOWED_DOMAINS", "AYUMI_PUSH_FCM_PROJECT_ID", "AYUMI_PUSH_CREDENTIALS", "AYUMI_PUSH_WIF_AUDIENCE",
        "AYUMI_PUSH_WIF_SERVICE_ACCOUNT", "AYUMI_PUSH_AZURE_TOKEN_AUDIENCE", "AYUMI_PUSH_MAX_DEVICES", "AYUMI_PUSH_DAILY_LIMIT",
        "AYUMI_PUSH_TICK_MINUTES", "AYUMI_PUSH_CONCURRENCY",
      ], name)
    ])
    error_message = "an unknown AYUMI_ variable would stop the API at start-up"
  }
}

run "image_comes_from_the_registry" {
  command = plan

  assert {
    condition     = local.api_image == "acmedev0123abcd.azurecr.io/acme-dev-api:build-1" && local.app_registry_servers == tolist(["acmedev0123abcd.azurecr.io"])
    error_message = "image reference"
  }
}

run "missing_image_fails" {
  command = plan

  variables {
    api_image_tag = ""
  }

  expect_failures = [azurerm_container_app.api]
}

run "explicit_image_wins" {
  command = plan

  variables {
    create_registry = false
    api_image_tag   = ""
    api_image       = "other.azurecr.io/ayumi/api:build-2"
  }

  assert {
    condition     = local.api_image == "other.azurecr.io/ayumi/api:build-2" && local.app_registry_servers == tolist(["other.azurecr.io"])
    error_message = "explicit image"
  }
}

run "an_empty_query_allowlist_reaches_the_api_as_an_empty_value" {
  command = plan

  variables {
    url_query_allowlist = []
  }

  assert {
    condition     = one([for env in azurerm_container_app.api.template[0].container[0].env : env.value if env.name == "AYUMI_URL_QUERY_ALLOWLIST"]) == ""
    error_message = "an empty list is the empty value, not the API default (SPEC 18.1, 19.1)"
  }
}

run "no_bootstrap_owner_when_admin_email_is_empty" {
  command = plan

  variables {
    admin_email         = ""
    admin_password_hash = ""
  }

  assert {
    condition     = length(azurerm_key_vault_secret.admin_password) == 0 && !contains(keys(local.api_secret_names), "bootstrap-password")
    error_message = "no bootstrap hash secret without a bootstrap owner"
  }

  assert {
    condition     = length([for env in azurerm_container_app.api.template[0].container[0].env : env.name if startswith(env.name, "AYUMI_BOOTSTRAP_ADMIN_")]) == 0
    error_message = "no bootstrap variable reaches the API without a bootstrap owner"
  }
}

run "subscriber_email_worker" {
  command = plan
  variables {

    email_delivery = {
      from           = "hello@example.org"
      monthly_limit  = 17
      resource_id    = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/mail/providers/Microsoft.Communication/communicationServices/example-mail"
      sender_role_id = "/subscriptions/11111111-2222-3333-4444-555555555555/providers/Microsoft.Authorization/roleDefinitions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    }
  }
  assert {
    condition     = length(azurerm_container_app_job.email) == 1 && local.email_env.AYUMI_EMAIL_FROM == "hello@example.org" && local.email_env.AYUMI_EMAIL_MONTHLY_LIMIT == "17"
    error_message = "The enabled worker shares the verified sender and explicit limit with the API."
  }
}
