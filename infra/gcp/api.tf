resource "google_artifact_registry_repository" "images" {
  count = var.create_registry ? 1 : 0

  project       = var.gcp_project_id
  location      = var.region
  repository_id = local.names.registry
  format        = "DOCKER"
  description   = "API images of ${local.prefix}."
  labels        = local.labels

  docker_config {
    immutable_tags = true
  }

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"

    most_recent_versions {
      keep_count = local.registry_keep_count
    }
  }

  cleanup_policies {
    id     = "expire-old"
    action = "DELETE"

    condition {
      older_than = local.registry_expire_after
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_service" "api" {
  project              = var.gcp_project_id
  name                 = local.names.service
  location             = var.region
  labels               = local.labels
  ingress              = var.enable_edge ? "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" : "INGRESS_TRAFFIC_ALL"
  default_uri_disabled = var.enable_edge
  deletion_protection  = var.deletion_protection

  template {
    service_account                  = google_service_account.api.email
    max_instance_request_concurrency = var.max_request_concurrency
    timeout                          = local.request_timeout
    labels                           = merge(local.labels, { secrets-revision = local.secrets_revision })

    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }

    containers {
      image = local.image

      ports {
        container_port = local.container_port
      }

      resources {
        limits = {
          cpu    = local.cpu_limit
          memory = "${var.memory_mb}Mi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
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

      startup_probe {
        initial_delay_seconds = 0
        period_seconds        = 3
        timeout_seconds       = 2
        failure_threshold     = 20

        http_get {
          path = local.health_path
        }
      }

      liveness_probe {
        period_seconds    = 30
        timeout_seconds   = 3
        failure_threshold = 3

        http_get {
          path = local.health_path
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.image != ""
      error_message = "Set api_image_tag (with create_registry = true) or api_image: the service needs an image."
    }

    precondition {
      condition     = var.custom_domain == "" || var.enable_edge
      error_message = "custom_domain is served only through the edge: set enable_edge = true or leave custom_domain empty."
    }

    precondition {
      condition     = var.create_registry || var.api_image != ""
      error_message = "api_image is required when create_registry is false."
    }
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.api_reads_secret,
    google_project_iam_member.database,
    google_storage_bucket_iam_member.api_uploads,
    google_firestore_database.main,
  ]
}
