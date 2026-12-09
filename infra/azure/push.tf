resource "azurerm_user_assigned_identity" "push" {
  count = local.has_push_identity ? 1 : 0

  name                = local.names.push_identity
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  tags                = local.tags
}

resource "azurerm_role_assignment" "push_secrets" {
  for_each = local.has_push ? local.api_secret_names : {}

  scope                = each.value.resource_versionless_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.push[0].principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "push_registry_pull" {
  count = local.has_push && var.create_registry ? 1 : 0

  scope                = azurerm_container_registry.api[0].id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.push[0].principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_cosmosdb_sql_role_assignment" "push" {
  count = local.has_push ? 1 : 0

  resource_group_name = azurerm_resource_group.data.name
  account_name        = azurerm_cosmosdb_account.main.name
  role_definition_id  = azurerm_cosmosdb_sql_role_definition.api.id
  principal_id        = azurerm_user_assigned_identity.push[0].principal_id
  scope               = local.cosmos_container_scope
}

resource "time_sleep" "push_roles_ready" {
  count = local.has_push ? 1 : 0

  create_duration = local.keyvault_ready_delay

  depends_on = [
    azurerm_role_assignment.push_secrets,
    azurerm_role_assignment.push_registry_pull,
    azurerm_cosmosdb_sql_role_assignment.push,
  ]
}

resource "azurerm_container_app_job" "push" {
  count = local.has_push ? 1 : 0

  name                         = local.names.push_job
  location                     = azurerm_resource_group.main.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  replica_timeout_in_seconds   = local.push_timeout
  replica_retry_limit          = 0
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.push[0].id]
  }

  schedule_trigger_config {
    cron_expression          = local.push_schedule
    parallelism              = 1
    replica_completion_count = 1
  }

  dynamic "registry" {
    for_each = local.app_registry_servers
    content {
      server   = registry.value
      identity = azurerm_user_assigned_identity.push[0].id
    }
  }

  dynamic "secret" {
    for_each = local.api_secret_names
    content {
      name                = secret.key
      identity            = azurerm_user_assigned_identity.push[0].id
      key_vault_secret_id = secret.value.versionless_id
    }
  }

  template {
    container {
      name    = "push"
      image   = local.api_image
      command = local.push_command
      cpu     = local.push_cpu_cores
      memory  = local.push_memory

      dynamic "env" {
        for_each = local.push_worker_env
        content {
          name  = env.key
          value = env.value
        }
      }

      env {
        name  = "SECRETS_REVISION"
        value = local.secrets_revision
      }

      env {
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.push[0].client_id
      }

      dynamic "env" {
        for_each = local.api_secret_env
        content {
          name        = env.key
          secret_name = env.value
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.api_image != ""
      error_message = "No API image: set api_image_tag (registry of this environment) or api_image (complete reference); the push job runs the API image."
    }
  }

  depends_on = [time_sleep.push_roles_ready]
}
