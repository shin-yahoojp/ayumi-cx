locals {
  has_export = var.enable_export

  export_names = {
    bucket    = "${local.prefix}-export-${local.suffix}"
    job       = "${local.prefix}-export"
    account   = length("${local.prefix}-export") <= 30 ? "${local.prefix}-export" : "${substr(local.prefix, 0, 15)}-${substr(local.suffix, 0, 4)}-export"
    scheduler = length("${local.prefix}-export-tick") <= 30 ? "${local.prefix}-export-tick" : "${substr(local.prefix, 0, 13)}-${substr(local.suffix, 0, 4)}-export-tick"
  }

  export_schedule              = "15 * * * *"
  export_read_bytes_per_second = 409600

  export_api_env = local.has_export ? {
    AYUMI_EXPORT                = "on"
    AYUMI_EXPORT_RETENTION_DAYS = tostring(var.export_retention_days)
  } : {}

  export_worker_env = {
    AYUMI_CLOUD                        = "gcp"
    AYUMI_REGION                       = var.region
    AYUMI_STORAGE                      = "firestore"
    AYUMI_FIRESTORE_DATABASE           = local.names.database
    AYUMI_FIRESTORE_COLLECTION         = local.firestore_collection
    AYUMI_EVENT_RETENTION_DAYS         = tostring(var.event_retention_days)
    AYUMI_LOG_LEVEL                    = "info"
    AYUMI_EXPORT                       = "on"
    AYUMI_EXPORT_STORAGE               = "gcs"
    AYUMI_EXPORT_GCS_BUCKET            = local.export_names.bucket
    AYUMI_EXPORT_READ_BYTES_PER_SECOND = tostring(local.export_read_bytes_per_second)
  }
}

resource "google_storage_bucket" "export" {
  count = local.has_export ? 1 : 0

  project                     = var.gcp_project_id
  name                        = local.export_names.bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true
  labels                      = local.labels

  versioning {
    enabled = false
  }

  soft_delete_policy {
    retention_duration_seconds = 0
  }

  lifecycle_rule {
    condition {
      age        = var.export_retention_days
      with_state = "ANY"
    }

    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_service_account" "export" {
  count = local.has_export ? 1 : 0

  project      = var.gcp_project_id
  account_id   = local.export_names.account
  display_name = "Ayumi export worker ${var.env}"
  description  = "Runtime identity of the Ayumi export worker ${local.export_names.job}; it reads no secret."

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "export_database" {
  count = local.has_export ? 1 : 0

  project = var.gcp_project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.export[0].email}"

  condition {
    title       = "${local.prefix}-export-database-only"
    description = "Limits the Firestore role of the export worker to the database of this environment."
    expression  = "resource.name == \"projects/${var.gcp_project_id}/databases/${local.names.database}\" || resource.name.startsWith(\"projects/${var.gcp_project_id}/databases/${local.names.database}/\")"
  }
}

resource "google_storage_bucket_iam_member" "export_store" {
  count = local.has_export ? 1 : 0

  bucket = google_storage_bucket.export[0].name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.export[0].email}"
}

resource "google_cloud_run_v2_job" "export" {
  count = local.has_export ? 1 : 0

  project             = var.gcp_project_id
  location            = var.region
  name                = local.export_names.job
  labels              = local.labels
  deletion_protection = false

  template {
    task_count  = 1
    parallelism = 1
    labels      = local.labels

    template {
      service_account = google_service_account.export[0].email
      timeout         = "300s"
      max_retries     = 0

      containers {
        image   = local.image
        command = ["node", "/app/dist/export-worker/index.mjs"]
        args    = ["--once"]

        dynamic "env" {
          for_each = local.export_worker_env

          content {
            name  = env.key
            value = env.value
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = local.image != ""
      error_message = "Set api_image_tag (with create_registry = true) or api_image: the export worker runs the API image."
    }
  }

  depends_on = [
    google_project_service.required,
    google_project_iam_member.export_database,
    google_storage_bucket_iam_member.export_store,
    google_firestore_database.main,
  ]
}

resource "google_service_account" "export_scheduler" {
  count = local.has_export ? 1 : 0

  project      = var.gcp_project_id
  account_id   = local.export_names.scheduler
  display_name = "Ayumi export schedule ${var.env}"
  description  = "Identity with which Cloud Scheduler starts ${local.export_names.job}; it may only run that job."

  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_job_iam_member" "export_invoker" {
  count = local.has_export ? 1 : 0

  project  = var.gcp_project_id
  location = var.region
  name     = google_cloud_run_v2_job.export[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.export_scheduler[0].email}"
}

resource "google_cloud_scheduler_job" "export" {
  count = local.has_export ? 1 : 0

  project     = var.gcp_project_id
  region      = var.region
  name        = local.export_names.job
  description = "Starts the Ayumi export worker ${local.export_names.job}."
  schedule    = local.export_schedule
  time_zone   = "Etc/UTC"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.export[0].id}:run"

    oauth_token {
      service_account_email = google_service_account.export_scheduler[0].email
    }
  }

  depends_on = [google_project_service.required, google_cloud_run_v2_job_iam_member.export_invoker]
}
