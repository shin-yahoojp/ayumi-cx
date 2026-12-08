resource "google_logging_project_bucket_config" "api" {
  project        = var.gcp_project_id
  location       = var.region
  bucket_id      = local.names.log_bucket
  retention_days = var.log_retention_days
  description    = "Application logs of ${local.names.service}."

  depends_on = [google_project_service.required]
}

resource "google_logging_project_sink" "api" {
  project                = var.gcp_project_id
  name                   = local.names.log_sink
  destination            = "logging.googleapis.com/${google_logging_project_bucket_config.api.id}"
  filter                 = "${local.api_log_filter} AND NOT log_id(\"run.googleapis.com/requests\")"
  unique_writer_identity = true
  description            = "Routes the application logs of ${local.names.service} to a bucket with its own retention. Request logs are never routed."
}

resource "google_logging_project_exclusion" "api_logs" {
  project     = var.gcp_project_id
  name        = local.names.log_exclusion
  description = "Keeps the request logs, which record client addresses, and the duplicate application logs of ${local.names.service} out of the default bucket (SEC-47)."
  filter      = local.api_log_filter

  depends_on = [google_project_service.required]
}
