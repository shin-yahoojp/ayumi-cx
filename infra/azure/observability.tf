resource "azurerm_log_analytics_workspace" "main" {
  name                         = local.names.log_workspace
  resource_group_name          = azurerm_resource_group.main.name
  location                     = azurerm_resource_group.main.location
  sku                          = "PerGB2018"
  retention_in_days            = var.log_retention_days
  local_authentication_enabled = false
  tags                         = local.tags
}

resource "azurerm_container_app_environment" "main" {
  name                = local.names.app_environment
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  logs_destination    = "azure-monitor"
  mutual_tls_enabled  = false
  tags                = local.tags
}

resource "azurerm_monitor_diagnostic_setting" "app_environment" {
  name                           = "${local.prefix}-logs"
  target_resource_id             = azurerm_container_app_environment.main.id
  log_analytics_workspace_id     = azurerm_log_analytics_workspace.main.id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "ContainerAppConsoleLogs"
  }

  enabled_log {
    category = "ContainerAppSystemLogs"
  }
}
