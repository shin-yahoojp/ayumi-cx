resource "azurerm_storage_account" "uploads" {
  name                = local.names.uploads_account
  resource_group_name = azurerm_resource_group.data.name
  location            = azurerm_resource_group.data.location
  tags                = local.tags

  account_kind                    = "StorageV2"
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  https_traffic_only_enabled      = true
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  shared_access_key_enabled       = false
  default_to_oauth_authentication = true
  public_network_access           = "Enabled"

  # Destroy order: the account goes before the lock of the data group, so a refused delete keeps the images.
  depends_on = [azurerm_management_lock.cosmos]
}

resource "azurerm_storage_container" "uploads" {
  name                  = local.names.uploads_container
  storage_account_id    = azurerm_storage_account.uploads.id
  container_access_type = "private"
}
