mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      tenant_id       = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      object_id       = "99999999-8888-7777-6666-555555555555"
      client_id       = "12345678-1234-1234-1234-123456789012"
      subscription_id = "11111111-2222-3333-4444-555555555555"
    }
  }

  mock_resource "azurerm_user_assigned_identity" {
    defaults = {
      principal_id = "77777777-6666-5555-4444-333333333333"
      client_id    = "22222222-6666-5555-4444-333333333333"
      tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id"
    }
  }
}
mock_provider "time" {}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  subscription_id         = "11111111-2222-3333-4444-555555555555"
  env                     = "prod-eu"
  env_kind                = "production"
  project                 = "acme"
  admin_email             = "owner@example.com"
  admin_password_hash     = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys             = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  static_dir              = "./tests/fixtures/static"
  api_image_tag           = "build-1"
}

run "names_follow_the_convention" {
  command = plan

  assert {
    condition     = azurerm_resource_group.main.name == "acme-prod-eu-rg"
    error_message = "resource group name"
  }

  assert {
    condition     = azurerm_user_assigned_identity.api.name == "acme-prod-eu-id"
    error_message = "identity name"
  }

  assert {
    condition     = azurerm_container_app.api.name == "acme-prod-eu-api"
    error_message = "app name"
  }

  assert {
    condition     = azurerm_cosmosdb_sql_database.main.name == "acme-prod-eu" && azurerm_cosmosdb_sql_container.main.name == "acme-prod-eu-data"
    error_message = "database and container names"
  }

  assert {
    condition     = azurerm_log_analytics_workspace.main.name == "acme-prod-eu-logs"
    error_message = "workspace name"
  }
}

run "globally_unique_names_carry_the_hashed_suffix" {
  command = plan

  assert {
    condition     = local.suffix == substr(sha256("11111111-2222-3333-4444-555555555555/acme/prod-eu"), 0, 8)
    error_message = "suffix is the first 8 hex characters of the hash of subscription, project and env"
  }

  assert {
    condition     = can(regex("^[0-9a-f]{8}$", local.suffix))
    error_message = "suffix is 8 hex characters"
  }

  assert {
    condition     = azurerm_key_vault.main.name == "acmeprodeu${local.suffix}" && length(azurerm_key_vault.main.name) <= 24
    error_message = "key vault name: project and env without hyphens, then the suffix, at most 24 characters"
  }

  assert {
    condition     = azurerm_storage_account.uploads.name == "acmeprodeu${local.suffix}" && can(regex("^[a-z0-9]{3,24}$", azurerm_storage_account.uploads.name))
    error_message = "image storage account name: project and env without hyphens, then the suffix, lowercase letters and digits only, at most 24 characters"
  }

  assert {
    condition     = azurerm_cosmosdb_account.main.name == "acme-prod-eu-cosmos-${local.suffix}" && length(azurerm_cosmosdb_account.main.name) <= 44
    error_message = "database account name"
  }

  assert {
    condition     = azurerm_container_registry.api[0].name == "acmeprodeu${local.suffix}"
    error_message = "registry name has no hyphens"
  }
}

run "consecutive_hyphens_in_env_are_refused" {
  command = plan

  variables {
    env = "prod--eu"
  }

  expect_failures = [var.env]
}

run "longest_valid_names_fit" {
  command = plan

  variables {
    project = "abcdefghij"
    env     = "abcdefghijklmnz"
  }

  assert {
    condition     = length(azurerm_key_vault.main.name) == 23 && length(azurerm_container_app.api.name) <= 32 && length(azurerm_cosmosdb_account.main.name) <= 44 && length(azurerm_container_registry.api[0].name) <= 50
    error_message = "every name fits the limit of its resource type"
  }
}

run "edge_endpoint_name_has_the_suffix" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = azurerm_cdn_frontdoor_endpoint.edge[0].name == "acme-prod-eu-edge-${local.suffix}"
    error_message = "edge endpoint name"
  }
}

run "tags_are_on_every_taggable_resource" {
  command = plan

  variables {
    labels = { owner = "platform" }
  }

  assert {
    condition = alltrue([
      for tags in [
        azurerm_resource_group.main.tags,
        azurerm_cosmosdb_account.main.tags,
        azurerm_key_vault.main.tags,
        azurerm_container_app.api.tags,
        azurerm_container_registry.api[0].tags,
        azurerm_log_analytics_workspace.main.tags,
        azurerm_user_assigned_identity.api.tags,
        azurerm_container_app_environment.main.tags,
      ] : tags["application"] == "ayumi" && tags["environment"] == "prod-eu" && tags["owner"] == "platform"
    ])
    error_message = "tags missing"
  }
}
