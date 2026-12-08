resource "azurerm_container_registry" "api" {
  count                         = var.create_registry ? 1 : 0
  name                          = local.names.registry
  resource_group_name           = azurerm_resource_group.main.name
  location                      = azurerm_resource_group.main.location
  sku                           = "Basic"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
  tags                          = local.tags
}

resource "azurerm_container_app" "api" {
  name                         = local.names.app
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  max_inactive_revisions       = 3
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.api.id]
  }

  dynamic "registry" {
    for_each = local.app_registry_servers
    content {
      server   = registry.value
      identity = azurerm_user_assigned_identity.api.id
    }
  }

  dynamic "secret" {
    for_each = local.api_secret_names
    content {
      name                = secret.key
      identity            = azurerm_user_assigned_identity.api.id
      key_vault_secret_id = secret.value.versionless_id
    }
  }

  ingress {
    external_enabled           = true
    target_port                = local.api_port
    transport                  = "http"
    allow_insecure_connections = false

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = 0
    max_replicas = var.max_instances

    http_scale_rule {
      name                = "concurrency"
      concurrent_requests = tostring(var.max_request_concurrency)
    }

    container {
      name   = "api"
      image  = local.api_image
      cpu    = local.cpu_cores
      memory = "${var.memory_mb / 1024}Gi"

      dynamic "env" {
        for_each = local.api_plain_env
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
        value = azurerm_user_assigned_identity.api.client_id
      }

      dynamic "env" {
        for_each = local.api_secret_env
        content {
          name        = env.key
          secret_name = env.value
        }
      }

      startup_probe {
        transport = "HTTP"
        port      = local.api_port
        path      = local.health_path
      }

      liveness_probe {
        transport = "HTTP"
        port      = local.api_port
        path      = local.health_path
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.api_image != ""
      error_message = "No API image: set api_image_tag (registry of this environment) or api_image (complete reference). The first apply may target only the registry."
    }
  }

  depends_on = [time_sleep.api_roles_ready]
}
