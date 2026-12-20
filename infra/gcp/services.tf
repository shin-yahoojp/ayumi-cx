locals {
  required_services = toset(concat(
    [
      "run.googleapis.com",
      "firestore.googleapis.com",
      "secretmanager.googleapis.com",
      "artifactregistry.googleapis.com",
      "iam.googleapis.com",
      "logging.googleapis.com",
      "storage.googleapis.com",
    ],
    var.enable_edge ? ["compute.googleapis.com"] : [],
    local.has_email || local.has_export || var.push_fcm_project_id != "" ? ["cloudscheduler.googleapis.com"] : [],
  ))
}

resource "google_project_service" "required" {
  for_each = local.required_services

  project                    = var.gcp_project_id
  service                    = each.key
  disable_on_destroy         = false
  disable_dependent_services = false
}
