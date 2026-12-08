resource "google_firestore_database" "main" {
  project                           = var.gcp_project_id
  name                              = local.names.database
  location_id                       = var.region
  type                              = "FIRESTORE_NATIVE"
  point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_ENABLED"
  delete_protection_state           = var.deletion_protection ? "DELETE_PROTECTION_ENABLED" : "DELETE_PROTECTION_DISABLED"
  deletion_policy                   = var.deletion_protection ? "ABANDON" : "DELETE"

  depends_on = [google_project_service.required]
}

resource "google_firestore_field" "expires_at" {
  project    = var.gcp_project_id
  database   = google_firestore_database.main.name
  collection = local.firestore_collection
  field      = "expiresAt"

  ttl_config {}
}

resource "google_firestore_field" "data" {
  project    = var.gcp_project_id
  database   = google_firestore_database.main.name
  collection = local.firestore_collection
  field      = "data"

  index_config {}

  depends_on = [google_firestore_field.expires_at]
}

resource "google_firestore_field" "write_token" {
  project    = var.gcp_project_id
  database   = google_firestore_database.main.name
  collection = local.firestore_collection
  field      = "w"

  index_config {}

  depends_on = [google_firestore_field.data]
}

resource "google_firestore_index" "partition_ascending" {
  project     = var.gcp_project_id
  database    = google_firestore_database.main.name
  collection  = local.firestore_collection
  query_scope = "COLLECTION"

  fields {
    field_path = "pk"
    order      = "ASCENDING"
  }

  fields {
    field_path = "sk"
    order      = "ASCENDING"
  }

  depends_on = [google_firestore_field.write_token]
}

resource "google_firestore_index" "partition_descending" {
  project     = var.gcp_project_id
  database    = google_firestore_database.main.name
  collection  = local.firestore_collection
  query_scope = "COLLECTION"

  fields {
    field_path = "pk"
    order      = "ASCENDING"
  }

  fields {
    field_path = "sk"
    order      = "DESCENDING"
  }

  depends_on = [google_firestore_index.partition_ascending]
}
