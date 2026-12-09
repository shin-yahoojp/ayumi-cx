resource "google_service_account" "push" {
  count = local.has_push ? 1 : 0

  project      = var.gcp_project_id
  account_id   = local.names.push_account
  display_name = "Ayumi push worker ${var.env}"
  description  = "Runtime identity of the Ayumi push worker ${local.names.push_service}; holds the send role on the Firebase project."

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "push_database" {
  count = local.has_push ? 1 : 0

  project = var.gcp_project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.push[0].email}"

  condition {
    title       = "${local.prefix}-push-database-only"
    description = "Limits the Firestore role of the push worker to the database of this environment."
    expression  = "resource.name == \"projects/${var.gcp_project_id}/databases/${local.names.database}\" || resource.name.startsWith(\"projects/${var.gcp_project_id}/databases/${local.names.database}/\")"
  }
}

resource "google_secret_manager_secret_iam_member" "push_reads_secret" {
  for_each = local.has_push ? local.secrets : {}

  project   = var.gcp_project_id
  secret_id = google_secret_manager_secret.this[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.push[0].email}"
}

resource "google_cloud_run_v2_service" "push" {
  count = local.has_push ? 1 : 0

  project             = var.gcp_project_id
  name                = local.names.push_service
  location            = var.region
  labels              = local.labels
  ingress             = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  deletion_protection = false

  template {
    service_account                  = google_service_account.push[0].email
    max_instance_request_concurrency = 1
    timeout                          = local.push_request_timeout
    labels                           = merge(local.labels, { secrets-revision = local.secrets_revision })

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      image = local.image
      args  = ["dist/push-worker/index.mjs", "--http"]

      ports {
        container_port = local.container_port
      }

      resources {
        limits = {
          cpu    = local.push_cpu_limit
          memory = local.push_memory
        }
        cpu_idle = true
      }

      dynamic "env" {
        for_each = local.plain_env

        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.secret_env

        content {
          name = env.key

          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this[env.value].secret_id
              version = local.secret_version_numbers[env.value]
            }
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.image != ""
      error_message = "Set api_image_tag (with create_registry = true) or api_image: the push worker runs the API image."
    }
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.push_reads_secret,
    google_project_iam_member.push_database,
    google_firestore_database.main,
  ]
}

resource "google_service_account" "push_scheduler" {
  count = local.has_push ? 1 : 0

  project      = var.gcp_project_id
  account_id   = local.names.push_scheduler
  display_name = "Ayumi push schedule ${var.env}"
  description  = "Identity with which Cloud Scheduler starts ${local.names.push_service}; it may only invoke that service."

  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_service_iam_member" "push_invoker" {
  count = local.has_push ? 1 : 0

  project  = var.gcp_project_id
  location = var.region
  name     = google_cloud_run_v2_service.push[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.push_scheduler[0].email}"
}

resource "google_cloud_scheduler_job" "push" {
  count = local.has_push ? 1 : 0

  project          = var.gcp_project_id
  region           = var.region
  name             = local.names.push_job
  description      = "Starts the Ayumi push worker ${local.names.push_service}."
  schedule         = local.push_schedule
  time_zone        = "Etc/UTC"
  attempt_deadline = local.push_deadline

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.push[0].uri}${local.push_tick_path}"

    oidc_token {
      service_account_email = google_service_account.push_scheduler[0].email
      audience              = google_cloud_run_v2_service.push[0].uri
    }
  }

  depends_on = [google_project_service.required, google_cloud_run_v2_service_iam_member.push_invoker]
}
