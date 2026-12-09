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
  for_each = local.edge_generations

  length = 32
}

resource "google_secret_manager_secret" "this" {
  for_each = local.secrets

  project             = var.gcp_project_id
  secret_id           = each.value
  labels              = local.labels
  deletion_protection = var.deletion_protection && !contains(["edge", "admin_password", "recovery_password", "oidc_client"], each.key)

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "master" {
  secret                 = google_secret_manager_secret.this["master"].id
  secret_data_wo         = ephemeral.random_bytes.master.base64
  secret_data_wo_version = 1

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_version" "token" {
  secret                 = google_secret_manager_secret.this["token"].id
  secret_data_wo         = ephemeral.random_bytes.token.base64
  secret_data_wo_version = local.secret_versions.token

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_version" "identity" {
  secret                 = google_secret_manager_secret.this["identity"].id
  secret_data_wo         = ephemeral.random_bytes.identity.base64
  secret_data_wo_version = local.secret_versions.identity

  lifecycle {
    create_before_destroy = true
  }
}

data "google_secret_manager_secret_version" "rotatable" {
  for_each = {
    token    = google_secret_manager_secret_version.token.secret
    identity = google_secret_manager_secret_version.identity.secret
  }

  secret            = each.value
  fetch_secret_data = false
}

resource "google_secret_manager_secret_version" "edge" {
  count = var.enable_edge ? 1 : 0

  secret                 = google_secret_manager_secret.this["edge"].id
  secret_data_wo         = local.edge_secret_value
  secret_data_wo_version = local.secret_versions.edge

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_version" "admin_password" {
  count = local.bootstrap_requested ? 1 : 0

  secret                 = google_secret_manager_secret.this["admin_password"].id
  secret_data_wo         = var.admin_password_hash
  secret_data_wo_version = local.secret_versions.admin_password

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_version" "recovery_password" {
  count = local.recovery_requested ? 1 : 0

  secret                 = google_secret_manager_secret.this["recovery_password"].id
  secret_data_wo         = var.recovery_password_hash
  secret_data_wo_version = local.secret_versions.recovery_password

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_secret_manager_secret_version" "oidc_client_secret" {
  count = local.single_sign_on ? 1 : 0

  secret                 = google_secret_manager_secret.this["oidc_client"].id
  secret_data_wo         = var.oidc_client_secret
  secret_data_wo_version = local.secret_versions.oidc_client_secret

  lifecycle {
    create_before_destroy = true
  }
}
