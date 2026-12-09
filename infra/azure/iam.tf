resource "azurerm_role_assignment" "api_secrets" {
  for_each             = local.api_secret_names
  scope                = each.value.resource_versionless_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "api_registry_pull" {
  count                = var.create_registry ? 1 : 0
  scope                = azurerm_container_registry.api[0].id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_cosmosdb_sql_role_definition" "api" {
  name                = "${local.prefix}-data-access"
  resource_group_name = azurerm_resource_group.data.name
  account_name        = azurerm_cosmosdb_account.main.name
  type                = "CustomRole"
  assignable_scopes   = [local.cosmos_container_scope]

  permissions {
    data_actions = [
      "Microsoft.DocumentDB/databaseAccounts/readMetadata",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/create",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/read",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/replace",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/upsert",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/delete",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/executeQuery",
      "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/readChangeFeed",
    ]
  }
}

resource "azurerm_cosmosdb_sql_role_assignment" "api" {
  resource_group_name = azurerm_resource_group.data.name
  account_name        = azurerm_cosmosdb_account.main.name
  role_definition_id  = azurerm_cosmosdb_sql_role_definition.api.id
  principal_id        = azurerm_user_assigned_identity.api.principal_id
  scope               = local.cosmos_container_scope
}

resource "azurerm_role_definition" "api_uploads" {
  name              = "${local.prefix}-uploads-access"
  scope             = azurerm_storage_account.uploads.id
  description       = "Read, write and delete the uploaded images of ${local.prefix}; no listing and no container operation."
  assignable_scopes = [azurerm_storage_container.uploads.id]

  permissions {
    data_actions = [
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read",
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete",
    ]
  }
}

resource "azurerm_role_assignment" "api_uploads" {
  scope              = azurerm_storage_container.uploads.id
  role_definition_id = azurerm_role_definition.api_uploads.role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "time_sleep" "api_roles_ready" {
  create_duration = local.keyvault_ready_delay

  depends_on = [
    azurerm_role_assignment.api_secrets,
    azurerm_role_assignment.api_registry_pull,
    azurerm_cosmosdb_sql_role_assignment.api,
    azurerm_role_assignment.api_uploads,
  ]
}
