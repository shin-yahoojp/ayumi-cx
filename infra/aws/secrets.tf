ephemeral "random_bytes" "master" {
  length = 32
}

ephemeral "random_bytes" "token" {
  length = 32
}

ephemeral "random_bytes" "identity" {
  length = 32
}

resource "random_password" "edge_slot_a" {
  length  = 47
  special = false

  keepers = {
    generation = tostring(floor(local.edge_version / 2))
  }
}

resource "random_password" "edge_slot_b" {
  length  = 47
  special = false

  keepers = {
    generation = tostring(floor((local.edge_version - 1) / 2))
  }
}

resource "aws_ssm_parameter" "master_secret" {
  name             = "${local.secrets_prefix}/${local.secret_names.master}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = ephemeral.random_bytes.master.base64
  value_wo_version = 1
  description      = "Root secret of the environment. It cannot be rotated."
  tags             = local.tags
}

resource "aws_ssm_parameter" "token_secret" {
  name             = "${local.secrets_prefix}/${local.secret_names.token}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = ephemeral.random_bytes.token.base64
  value_wo_version = local.secret_versions["token"]
  description      = "Secret for decision tokens."
  tags             = local.tags
}

resource "aws_ssm_parameter" "identity_secret" {
  name             = "${local.secrets_prefix}/${local.secret_names.identity}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = ephemeral.random_bytes.identity.base64
  value_wo_version = local.secret_versions["identity"]
  description      = "Secret for identity proofs; the application backend signs with it."
  tags             = local.tags
}

resource "aws_ssm_parameter" "edge_secret" {
  name             = "${local.secrets_prefix}/${local.secret_names.edge}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = local.edge_secret_parameter
  value_wo_version = local.edge_version
  description      = "Edge secrets accepted by the API: the one the edge sends now, then the one it sends after the next rotation."
  tags             = local.tags

  depends_on = [aws_cloudfront_distribution.edge]
}

resource "aws_ssm_parameter" "bootstrap_admin_password_hash" {
  count = local.has_bootstrap_admin ? 1 : 0

  name             = "${local.secrets_prefix}/${local.secret_names.bootstrap_admin}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = var.admin_password_hash
  value_wo_version = local.secret_versions["admin_password"]
  description      = "Password hash of the first owner."
  tags             = local.tags
}

resource "aws_ssm_parameter" "recovery_password_hash" {
  count = local.has_recovery_owner ? 1 : 0

  name             = "${local.secrets_prefix}/${local.secret_names.recovery}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = var.recovery_password_hash
  value_wo_version = local.secret_versions["recovery_password"]
  description      = "Password hash of the recovery owner."
  tags             = local.tags
}

resource "aws_ssm_parameter" "oidc_client_secret" {
  count = local.has_single_sign_on ? 1 : 0

  name             = "${local.secrets_prefix}/${local.secret_names.oidc_client}"
  type             = "SecureString"
  tier             = "Standard"
  value_wo         = var.oidc_client_secret
  value_wo_version = local.secret_versions["oidc_client_secret"]
  description      = "Client secret of single sign-on."
  tags             = local.tags
}
