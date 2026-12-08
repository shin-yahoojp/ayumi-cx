resource "azurerm_resource_group" "main" {
  name     = local.names.resource_group
  location = var.region
  tags     = local.tags
}

resource "azurerm_user_assigned_identity" "api" {
  name                = local.names.identity
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  tags                = local.tags
}
