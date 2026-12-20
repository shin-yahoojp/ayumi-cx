locals {
  has_export = var.enable_export

  export_container = "export"
  export_identity  = "${local.prefix}-export-id"
  export_job       = "${substr(local.prefix, 0, 18)}-${substr(local.suffix, 0, 4)}-export"
  export_schedule  = "15 * * * *"
  export_command   = ["node", "/app/dist/export-worker/index.mjs", "--once"]

  export_read_bytes_per_second = 409600

  export_api_env = local.has_export ? {
    AYUMI_EXPORT                = "on"
    AYUMI_EXPORT_RETENTION_DAYS = tostring(var.export_retention_days)
  } : {}

  export_worker_env = {
    AYUMI_CLOUD                        = "azure"
    AYUMI_REGION                       = var.region
    AYUMI_STORAGE                      = "cosmosdb"
    AYUMI_COSMOS_ENDPOINT              = azurerm_cosmosdb_account.main.endpoint
    AYUMI_COSMOS_DATABASE              = azurerm_cosmosdb_sql_database.main.name
    AYUMI_COSMOS_CONTAINER             = azurerm_cosmosdb_sql_container.main.name
    AYUMI_EVENT_RETENTION_DAYS         = tostring(var.event_retention_days)
    AYUMI_EXPORT                       = "on"
    AYUMI_EXPORT_STORAGE               = "azure-blob"
    AYUMI_BLOB_ENDPOINT                = azurerm_storage_account.uploads.primary_blob_endpoint
    AYUMI_EXPORT_BLOB_CONTAINER        = local.export_container
    AYUMI_EXPORT_READ_BYTES_PER_SECOND = tostring(local.export_read_bytes_per_second)
  }
}

resource "azurerm_storage_container" "export" {
  count = local.has_export ? 1 : 0

  name                  = local.export_container
  storage_account_id    = azurerm_storage_account.uploads.id
  container_access_type = "private"
}

resource "azurerm_storage_management_policy" "export" {
  count = local.has_export ? 1 : 0

  storage_account_id = azurerm_storage_account.uploads.id

  rule {
    name    = "expire-exported-files"
    enabled = true

    filters {
      prefix_match = ["${local.export_container}/"]
      blob_types   = ["blockBlob"]
    }

    actions {
      base_blob {
        delete_after_days_since_modification_greater_than = var.export_retention_days
      }
    }
  }
}

resource "azurerm_role_definition" "export_store" {
  count = local.has_export ? 1 : 0

  name              = "${local.prefix}-export-write"
  scope             = azurerm_storage_account.uploads.id
  description       = "Write exported files of ${local.prefix}; no reading, no listing, no deleting and no container operation."
  assignable_scopes = [azurerm_storage_container.export[0].id]

  permissions {
    data_actions = [
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
    ]
  }
}

resource "azurerm_user_assigned_identity" "export" {
  count = local.has_export ? 1 : 0

  name                = local.export_identity
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  tags                = local.tags
}

resource "azurerm_role_assignment" "export_store" {
  count = local.has_export ? 1 : 0

  scope              = azurerm_storage_container.export[0].id
  role_definition_id = azurerm_role_definition.export_store[0].role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.export[0].principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "export_registry_pull" {
  count = local.has_export && var.create_registry ? 1 : 0

  scope                = azurerm_container_registry.api[0].id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.export[0].principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_cosmosdb_sql_role_assignment" "export" {
  count = local.has_export ? 1 : 0

  resource_group_name = azurerm_resource_group.data.name
  account_name        = azurerm_cosmosdb_account.main.name
  role_definition_id  = azurerm_cosmosdb_sql_role_definition.api.id
  principal_id        = azurerm_user_assigned_identity.export[0].principal_id
  scope               = local.cosmos_container_scope
}

resource "time_sleep" "export_roles_ready" {
  count = local.has_export ? 1 : 0

  create_duration = local.keyvault_ready_delay

  depends_on = [
    azurerm_role_assignment.export_store,
    azurerm_role_assignment.export_registry_pull,
    azurerm_cosmosdb_sql_role_assignment.export,
  ]
}

resource "azurerm_container_app_job" "export" {
  count = local.has_export ? 1 : 0

  name                         = local.export_job
  location                     = azurerm_resource_group.main.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  replica_timeout_in_seconds   = 300
  replica_retry_limit          = 0
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.export[0].id]
  }

  schedule_trigger_config {
    cron_expression          = local.export_schedule
    parallelism              = 1
    replica_completion_count = 1
  }

  dynamic "registry" {
    for_each = local.app_registry_servers

    content {
      server   = registry.value
      identity = azurerm_user_assigned_identity.export[0].id
    }
  }

  template {
    container {
      name    = "export"
      image   = local.api_image
      command = local.export_command
      cpu     = 0.25
      memory  = "0.5Gi"

      dynamic "env" {
        for_each = local.export_worker_env

        content {
          name  = env.key
          value = env.value
        }
      }

      env {
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.export[0].client_id
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.api_image != ""
      error_message = "No API image: set api_image_tag (registry of this environment) or api_image (complete reference); the export job runs the API image."
    }
  }

  depends_on = [time_sleep.export_roles_ready]
}
