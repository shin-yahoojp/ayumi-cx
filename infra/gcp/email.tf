locals {
  has_email = var.email_delivery != null
  email_env = local.has_email ? {
    AYUMI_EMAIL_FROM          = var.email_delivery.from
    AYUMI_EMAIL_MONTHLY_LIMIT = tostring(var.email_delivery.monthly_limit)
    AYUMI_EMAIL_SMTP_HOST     = var.email_delivery.smtp_host
    AYUMI_EMAIL_SMTP_PORT     = tostring(var.email_delivery.smtp_port)
  } : {}
}

locals {
  email_account = "${substr(local.prefix, 0, 16)}-${substr(local.suffix, 0, 5)}-email"
  smtp_secrets = try(var.email_delivery.smtp_auth, null) == null ? {} : {
    SMTP_USERNAME = var.email_delivery.smtp_auth.username_secret
    SMTP_PASSWORD = var.email_delivery.smtp_auth.password_secret
  }
}

resource "google_service_account" "email" {
  count = local.has_email ? 1 : 0

  project      = var.gcp_project_id
  account_id   = local.email_account
  display_name = "Ayumi email worker ${var.env}"
  description  = "Runtime identity of the Ayumi email worker."

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "email_database" {
  count = local.has_email ? 1 : 0

  project = var.gcp_project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.email[0].email}"

  condition {
    title       = "${local.prefix}-email-database-only"
    description = "Limits the Firestore role of the email worker to the database of this environment."
    expression  = "resource.name == \"projects/${var.gcp_project_id}/databases/${local.names.database}\" || resource.name.startsWith(\"projects/${var.gcp_project_id}/databases/${local.names.database}/\")"
  }
}

resource "google_secret_manager_secret_iam_member" "email_reads_secret" {
  for_each = local.has_email ? local.secrets : {}

  project   = var.gcp_project_id
  secret_id = google_secret_manager_secret.this[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.email[0].email}"
}


resource "google_secret_manager_secret_iam_member" "smtp" {
  for_each  = local.smtp_secrets
  project   = var.gcp_project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.email[0].email}"
}

resource "google_cloud_run_v2_job" "email" {
  count               = local.has_email ? 1 : 0
  project             = var.gcp_project_id
  location            = var.region
  name                = "${local.prefix}-email"
  labels              = local.labels
  deletion_protection = false
  template {
    task_count = 1
    template {
      service_account = google_service_account.email[0].email
      timeout         = "300s"
      max_retries     = 0
      containers {
        image   = local.image
        command = ["node", "/app/dist/email/index.mjs"]
        dynamic "env" {
          for_each = local.plain_env
          content {
            name  = env.key
            value = env.value
          }
        }
        dynamic "env" {
          for_each = merge(
            { for name, key in local.secret_env : name => { secret = google_secret_manager_secret.this[key].secret_id, version = local.secret_version_numbers[key] } },
            { for name, secret in local.smtp_secrets : name => { secret = secret, version = "latest" } }
          )
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value.secret
                version = env.value.version
              }
            }
          }
        }
      }
    }
  }
  depends_on = [google_project_iam_member.email_database, google_secret_manager_secret_iam_member.email_reads_secret, google_secret_manager_secret_iam_member.smtp]
}

resource "google_service_account" "email_scheduler" {
  count        = local.has_email ? 1 : 0
  project      = var.gcp_project_id
  account_id   = "${local.email_account}-s"
  display_name = "Ayumi email scheduler"
  depends_on   = [google_project_service.required]
}
resource "google_cloud_run_v2_job_iam_member" "email_scheduler" {
  count    = local.has_email ? 1 : 0
  project  = var.gcp_project_id
  location = var.region
  name     = google_cloud_run_v2_job.email[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.email_scheduler[0].email}"
}
resource "google_cloud_scheduler_job" "email" {
  count     = local.has_email ? 1 : 0
  project   = var.gcp_project_id
  region    = var.region
  name      = "${local.prefix}-email"
  schedule  = "*/${var.email_delivery.interval_minutes} * * * *"
  time_zone = "Etc/UTC"
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.email[0].id}:run"
    oauth_token {
      service_account_email = google_service_account.email_scheduler[0].email
    }
  }
  depends_on = [google_cloud_run_v2_job_iam_member.email_scheduler]
}
