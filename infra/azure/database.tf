resource "azurerm_resource_group" "data" {
  name     = local.names.data_group
  location = var.region
  tags     = local.tags
}

resource "azurerm_management_lock" "cosmos" {
  count      = var.deletion_protection ? 1 : 0
  name       = "${local.prefix}-data-protect"
  scope      = azurerm_resource_group.data.id
  lock_level = "CanNotDelete"
  notes      = "Ayumi deletion protection. Set deletion_protection = false to remove."
}

resource "azurerm_cosmosdb_account" "main" {
  name                = local.names.cosmos_account
  resource_group_name = azurerm_resource_group.data.name
  location            = azurerm_resource_group.data.location
  offer_type          = "Standard"
  kind                = "GlobalDocumentDB"
  tags                = local.tags

  minimal_tls_version                = "Tls12"
  local_authentication_enabled       = false
  access_key_metadata_writes_enabled = false
  public_network_access_enabled      = true
  automatic_failover_enabled         = false
  multiple_write_locations_enabled   = false
  free_tier_enabled                  = false

  capabilities {
    name = "EnableServerless"
  }

  consistency_policy {
    consistency_level = "Strong"
  }

  geo_location {
    location          = azurerm_resource_group.data.location
    failover_priority = 0
    zone_redundant    = false
  }

  backup {
    type = "Continuous"
    tier = "Continuous7Days"
  }

  # Destroy order: the account goes before its lock and before the master secret, so a refused delete keeps both.
  depends_on = [azurerm_management_lock.cosmos, azurerm_key_vault_secret.master]
}

resource "azurerm_cosmosdb_sql_database" "main" {
  name                = local.names.cosmos_database
  resource_group_name = azurerm_resource_group.data.name
  account_name        = azurerm_cosmosdb_account.main.name
}

resource "azurerm_cosmosdb_sql_container" "main" {
  name                  = local.names.cosmos_container
  resource_group_name   = azurerm_resource_group.data.name
  account_name          = azurerm_cosmosdb_account.main.name
  database_name         = azurerm_cosmosdb_sql_database.main.name
  partition_key_paths   = ["/pk"]
  partition_key_version = 2
  default_ttl           = -1

  indexing_policy {
    indexing_mode = "consistent"

    included_path {
      path = "/pk/?"
    }

    included_path {
      path = "/sk/?"
    }

    excluded_path {
      path = "/*"
    }
  }
}
