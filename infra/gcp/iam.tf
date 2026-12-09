resource "google_service_account" "api" {
  project      = var.gcp_project_id
  account_id   = local.names.service_account
  display_name = "Ayumi API ${var.env}"
  description  = "Runtime identity of the Ayumi API service ${local.names.service}."

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "database" {
  project = var.gcp_project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.api.email}"

  condition {
    title       = "${local.prefix}-database-only"
    description = "Limits the Firestore role to the database of this environment."
    expression  = "resource.name == \"projects/${var.gcp_project_id}/databases/${local.names.database}\" || resource.name.startsWith(\"projects/${var.gcp_project_id}/databases/${local.names.database}/\")"
  }
}

resource "google_storage_bucket_iam_member" "api_uploads" {
  bucket = google_storage_bucket.uploads.name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.api.email}"
}

resource "google_secret_manager_secret_iam_member" "api_reads_secret" {
  for_each = local.secrets

  project   = var.gcp_project_id
  secret_id = google_secret_manager_secret.this[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

resource "google_cloud_run_v2_service_iam_member" "invoker" {
  project  = var.gcp_project_id
  location = var.region
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
