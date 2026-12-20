output "public_url" {
  description = "Public origin of the environment."
  value       = local.public_url
}

output "admin_url" {
  description = "Address of the admin console."
  value       = "${local.public_url}/admin/"
}

output "snippet_url" {
  description = "Address of the current versioned web client file."
  value       = "${local.public_url}/${local.manifest_current.file}"

  precondition {
    condition     = local.manifest_current != null && can(regex("^ayumi-[0-9A-Za-z.+-]{1,64}\\.js$", local.manifest_current.file))
    error_message = "ayumi-manifest.json in static_dir must name a current release with a file of the form ayumi-<version>.js."
  }
}

output "snippet_integrity" {
  description = "Subresource integrity value of the current versioned web client file."
  value       = local.manifest_current.integrity

  precondition {
    condition     = local.manifest_current != null && can(regex("^sha384-[A-Za-z0-9+/]{64}$", local.manifest_current.integrity))
    error_message = "ayumi-manifest.json in static_dir must carry a sha384 integrity value for the current release."
  }
}

output "client_keys" {
  description = "Public client keys per platform."
  value       = var.client_keys
}

output "database_name" {
  description = "Name of the Firestore database."
  value       = google_firestore_database.main.name
}

output "identity_secret_ref" {
  description = "Secret Manager resource name from which the application backend reads the identity secret."
  value       = "projects/${var.gcp_project_id}/secrets/${google_secret_manager_secret.this["identity"].secret_id}/versions/latest"
}

output "dns_records" {
  description = "DNS records to create for custom_domain."
  value = var.enable_edge ? [
    {
      name  = var.custom_domain
      type  = "A"
      value = google_compute_global_address.edge[0].address
    },
  ] : []
}

output "always_billed" {
  description = "Resources of this environment that are charged while idle."
  value       = local.always_billed
}

output "warnings" {
  description = "What has no ceiling and what depends on the provider's defaults."
  value       = local.warnings
}

output "uploaded_image_store" {
  description = "Name of the private Cloud Storage bucket that holds the uploaded images."
  value       = google_storage_bucket.uploads.name
}

output "image_repository" {
  description = "Artifact Registry path to tag and push the API image to (<image_repository>:<tag>); null when create_registry is false."
  value       = local.image_repository
}

output "push_worker_identity" {
  description = "E-mail of the push worker's service account, which needs the send role on the Firebase project; empty without push."
  value       = local.has_push ? google_service_account.push[0].email : ""
}

output "push_google_member" {
  description = "IAM member to grant the send role on the Firebase project; empty without push."
  value       = local.has_push ? "serviceAccount:${google_service_account.push[0].email}" : ""
}

output "export_store" {
  description = "Name of the private bucket that holds the exported analytics files; empty without enable_export."
  value       = local.has_export ? google_storage_bucket.export[0].name : ""
}
