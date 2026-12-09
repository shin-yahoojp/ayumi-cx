resource "azurerm_key_vault" "main" {
  name                       = local.names.key_vault
  resource_group_name        = azurerm_resource_group.main.name
  location                   = azurerm_resource_group.main.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  purge_protection_enabled   = var.deletion_protection
  soft_delete_retention_days = var.deletion_protection ? 90 : 7
  tags                       = local.tags

  network_acls {
    default_action = "Allow"
    bypass         = "AzureServices"
  }
}

resource "azurerm_management_lock" "key_vault" {
  count      = var.deletion_protection ? 1 : 0
  name       = "${local.prefix}-vault-protect"
  scope      = azurerm_key_vault.main.id
  lock_level = "CanNotDelete"
  notes      = "Ayumi deletion protection. Set deletion_protection = false to remove."
}

resource "azurerm_role_assignment" "deployer_secrets" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "time_sleep" "deployer_secrets_ready" {
  create_duration = local.keyvault_ready_delay
  depends_on      = [azurerm_role_assignment.deployer_secrets]
}

ephemeral "random_bytes" "master" {
  length = 32
}

ephemeral "random_bytes" "token" {
  length = 32
}

ephemeral "random_bytes" "identity" {
  length = 32
}

resource "random_bytes" "edge" {
  for_each = local.edge_secret_versions
  length   = 32
}

resource "azurerm_key_vault_secret" "master" {
  name             = "master-secret"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = ephemeral.random_bytes.master.base64
  value_wo_version = 1
  content_type     = "ayumi master secret"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}

resource "azurerm_key_vault_secret" "token" {
  name             = "token-secret"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = ephemeral.random_bytes.token.base64
  value_wo_version = local.secret_versions["token"]
  content_type     = "ayumi token secret"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}

resource "azurerm_key_vault_secret" "identity" {
  name             = "identity-secret"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = ephemeral.random_bytes.identity.base64
  value_wo_version = local.secret_versions["identity"]
  content_type     = "ayumi identity secret"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}

resource "azurerm_key_vault_secret" "edge" {
  count            = local.edge_enabled ? 1 : 0
  name             = "edge-secret"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = local.edge_secret_for_api
  value_wo_version = local.secret_versions["edge"]
  content_type     = "ayumi edge secret, current[,previous]"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}

resource "azurerm_key_vault_secret" "admin_password" {
  count            = local.has_bootstrap_admin ? 1 : 0
  name             = "bootstrap-password"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = var.admin_password_hash
  value_wo_version = local.secret_versions["admin_password"]
  content_type     = "ayumi first owner password hash"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}

resource "azurerm_key_vault_secret" "recovery_password" {
  count            = local.has_recovery ? 1 : 0
  name             = "recovery-password"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = var.recovery_password_hash
  value_wo_version = local.secret_versions["recovery_password"]
  content_type     = "ayumi owner recovery password hash"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]

  lifecycle {
    precondition {
      condition     = var.recovery_password_hash != ""
      error_message = "recovery_owner_email is set, so recovery_password_hash must be supplied (TF_VAR_recovery_password_hash)."
    }
  }
}

resource "azurerm_key_vault_secret" "oidc_client_secret" {
  count            = local.has_single_sign_on ? 1 : 0
  name             = "oidc-client-secret"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = var.oidc_client_secret
  value_wo_version = local.secret_versions["oidc_client_secret"]
  content_type     = "ayumi single sign-on client secret"
  tags             = local.tags
  depends_on       = [time_sleep.deployer_secrets_ready]
}
