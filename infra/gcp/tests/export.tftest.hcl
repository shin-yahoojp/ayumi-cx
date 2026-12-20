mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789012"
    }
  }
}

override_resource {
  target          = google_service_account.api
  override_during = plan
  values = {
    email = "ayumi-api@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.master
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.token
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.identity
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.admin_password
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.edge
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.recovery_password
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.oidc_client_secret
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_service_account.export[0]
  override_during = plan
  values = {
    email = "ayumi-prod-export@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_service_account.export_scheduler[0]
  override_during = plan
  values = {
    email = "ayumi-prod-export-tick@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_cloud_run_v2_job.export[0]
  override_during = plan
  values = {
    id = "projects/example-project-1/locations/asia-northeast1/jobs/ayumi-prod-export"
  }
}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  gcp_project_id          = "example-project-1"
  admin_email             = "owner@example.com"
  admin_password_hash     = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys             = { ios = "ck_ios_0123456789abcdef0123456789abcdef", android = "ck_android_0123456789abcdef0123456789abcdef" }
  api_image_tag           = "r1"
  static_dir              = "tests/fixtures/static"
}

run "export_off_creates_no_export_resource" {
  command = plan

  assert {
    condition = (
      length(google_storage_bucket.export) == 0 && length(google_storage_bucket_iam_member.export_store) == 0 &&
      length(google_service_account.export) == 0 && length(google_project_iam_member.export_database) == 0 &&
      length(google_cloud_run_v2_job.export) == 0 && length(google_service_account.export_scheduler) == 0 &&
      length(google_cloud_run_v2_job_iam_member.export_invoker) == 0 && length(google_cloud_scheduler_job.export) == 0 &&
      !contains(keys(google_project_service.required), "cloudscheduler.googleapis.com")
    )
    error_message = "Without enable_export no export resource exists and the scheduler API stays off."
  }

  assert {
    condition     = length([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name if startswith(env.name, "AYUMI_EXPORT")]) == 0
    error_message = "Without export the API has no AYUMI_EXPORT variable."
  }

  assert {
    condition     = output.export_store == "" && length([for line in output.always_billed : line if strcontains(line, "export")]) == 0 && length([for line in output.warnings : line if strcontains(line, "export")]) == 0
    error_message = "Without export the store is empty and nothing of export is named in the outputs."
  }
}

run "export_creates_a_private_bucket_that_expires_its_files" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      google_storage_bucket.export[0].name == "ayumi-prod-export-${substr(sha256("example-project-1/ayumi/prod"), 0, 8)}" &&
      google_storage_bucket.export[0].name != google_storage_bucket.uploads.name &&
      google_storage_bucket.export[0].location == google_storage_bucket.uploads.location
    )
    error_message = "The export bucket is its own bucket in the region."
  }

  assert {
    condition = (
      google_storage_bucket.export[0].uniform_bucket_level_access == true &&
      google_storage_bucket.export[0].public_access_prevention == "enforced" &&
      google_storage_bucket.export[0].versioning[0].enabled == false &&
      google_storage_bucket.export[0].soft_delete_policy[0].retention_duration_seconds == 0
    )
    error_message = "The export bucket is private, has uniform access, no versions and no soft delete (SEC-87)."
  }

  assert {
    condition = (
      length(google_storage_bucket.export[0].lifecycle_rule) == 1 &&
      one(one(google_storage_bucket.export[0].lifecycle_rule).action).type == "Delete" &&
      one(one(google_storage_bucket.export[0].lifecycle_rule).condition).age == 30 &&
      length(coalesce(one(one(google_storage_bucket.export[0].lifecycle_rule).condition).matches_prefix, [])) == 0 &&
      google_storage_bucket.export[0].force_destroy == true
    )
    error_message = "Every file of the bucket expires after export_retention_days (30 by default), and switching export off deletes the bucket with its files."
  }

  assert {
    condition     = output.export_store == google_storage_bucket.export[0].name
    error_message = "export_store names the bucket."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "Cloud Storage bucket ${google_storage_bucket.export[0].name}")]) == 1
    error_message = "always_billed names the export bucket while it exists."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-16")]) == 1 && length([for line in output.warnings : line if strcontains(line, "PRIV-07")]) == 1 && length([for line in output.warnings : line if strcontains(line, "Cloud Scheduler")]) == 1
    error_message = "warnings says that the files are pseudonymous personal data, how long they stay and what the scheduler costs."
  }
}

run "export_worker_has_its_own_identity_and_no_secret" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      google_storage_bucket_iam_member.export_store[0].role == "roles/storage.objectUser" &&
      google_storage_bucket_iam_member.export_store[0].bucket == google_storage_bucket.export[0].name &&
      google_storage_bucket_iam_member.export_store[0].member == "serviceAccount:ayumi-prod-export@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The worker holds the object role on the export bucket alone."
  }

  assert {
    condition     = google_storage_bucket_iam_member.api_uploads.bucket == google_storage_bucket.uploads.name && google_storage_bucket_iam_member.api_uploads.member == "serviceAccount:${google_service_account.api.email}"
    error_message = "Only the API reaches the image store, and the API has no binding on the export bucket."
  }

  assert {
    condition = (
      google_project_iam_member.export_database[0].role == "roles/datastore.user" &&
      google_project_iam_member.export_database[0].condition[0].expression == google_project_iam_member.database.condition[0].expression &&
      google_project_iam_member.export_database[0].member == "serviceAccount:ayumi-prod-export@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The worker's Firestore role is limited to the environment's database like the API's."
  }

  assert {
    condition     = length(google_secret_manager_secret_iam_member.api_reads_secret) > 0 && length([for name, member in google_secret_manager_secret_iam_member.api_reads_secret : name if strcontains(member.member, "export")]) == 0
    error_message = "The worker reads no secret."
  }

  assert {
    condition     = alltrue([for env in google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].env : env.value_source == null || length(env.value_source) == 0])
    error_message = "The worker's environment holds no reference to a secret."
  }
}

run "export_worker_is_a_job_that_runs_once_an_hour" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      google_cloud_run_v2_job.export[0].template[0].task_count == 1 &&
      google_cloud_run_v2_job.export[0].template[0].parallelism == 1 &&
      google_cloud_run_v2_job.export[0].template[0].template[0].max_retries == 0 &&
      google_cloud_run_v2_job.export[0].template[0].template[0].timeout == "300s" &&
      google_cloud_run_v2_job.export[0].template[0].template[0].service_account == "ayumi-prod-export@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The worker is a job with one task, one at a time, no retry, 300 seconds and its own service account."
  }

  assert {
    condition = (
      google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].image == google_cloud_run_v2_service.api.template[0].containers[0].image &&
      google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].command == tolist(["node", "/app/dist/export-worker/index.mjs"]) &&
      google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].args == tolist(["--once"])
    )
    error_message = "The job runs the API image with the export worker entry and --once."
  }

  assert {
    condition = (
      google_cloud_run_v2_job_iam_member.export_invoker[0].role == "roles/run.invoker" &&
      google_cloud_run_v2_job_iam_member.export_invoker[0].member == "serviceAccount:ayumi-prod-export-tick@example-project-1.iam.gserviceaccount.com" &&
      google_cloud_run_v2_job_iam_member.export_invoker[0].name == "ayumi-prod-export"
    )
    error_message = "Only the scheduler's service account may run the job, and only that job."
  }

  assert {
    condition     = google_cloud_run_v2_service_iam_member.invoker.name == google_cloud_run_v2_service.api.name
    error_message = "The public invoker binding belongs to the API service, never to the job."
  }

  assert {
    condition = (
      google_cloud_scheduler_job.export[0].schedule == "15 * * * *" &&
      google_cloud_scheduler_job.export[0].time_zone == "Etc/UTC" &&
      google_cloud_scheduler_job.export[0].retry_config[0].retry_count == 0 &&
      google_cloud_scheduler_job.export[0].http_target[0].http_method == "POST" &&
      google_cloud_scheduler_job.export[0].http_target[0].uri == "https://run.googleapis.com/v2/projects/example-project-1/locations/asia-northeast1/jobs/ayumi-prod-export:run" &&
      google_cloud_scheduler_job.export[0].http_target[0].oauth_token[0].service_account_email == "ayumi-prod-export-tick@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The scheduler runs the job at minute 15 of every hour in UTC with the scheduler's account, without retry."
  }

  assert {
    condition     = contains(keys(google_project_service.required), "cloudscheduler.googleapis.com")
    error_message = "The Cloud Scheduler API is enabled with export."
  }
}

run "export_reaches_the_api_and_the_worker_through_their_variables" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_EXPORT=on") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_EXPORT_RETENTION_DAYS=30") &&
      length([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name if startswith(env.name, "AYUMI_EXPORT") && env.name != "AYUMI_EXPORT" && env.name != "AYUMI_EXPORT_RETENTION_DAYS"]) == 0
    )
    error_message = "The API gets the switch and the retention, and nothing of the worker's location."
  }

  assert {
    condition = (
      toset([for env in google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].env : "${env.name}=${env.value}"]) == toset([
        "AYUMI_CLOUD=gcp",
        "AYUMI_REGION=asia-northeast1",
        "AYUMI_STORAGE=firestore",
        "AYUMI_FIRESTORE_DATABASE=ayumi-prod-db",
        "AYUMI_FIRESTORE_COLLECTION=ayumi",
        "AYUMI_EVENT_RETENTION_DAYS=180",
        "AYUMI_LOG_LEVEL=info",
        "AYUMI_EXPORT=on",
        "AYUMI_EXPORT_STORAGE=gcs",
        "AYUMI_EXPORT_GCS_BUCKET=${google_storage_bucket.export[0].name}",
        "AYUMI_EXPORT_READ_BYTES_PER_SECOND=409600",
      ])
    )
    error_message = "The worker gets exactly the eleven variables it reads: no secret and nothing of the web or sign-in settings."
  }
}

run "export_retention_follows_the_variable" {
  command = plan

  variables {
    enable_export         = true
    export_retention_days = 7
    event_retention_days  = 7
  }

  assert {
    condition = (
      one(one(google_storage_bucket.export[0].lifecycle_rule).condition).age == 7 &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_EXPORT_RETENTION_DAYS=7")
    )
    error_message = "The lifecycle rule and the API use export_retention_days."
  }
}

run "export_read_rate_follows_the_variable" {
  command = plan

  variables {
    enable_export                = true
    export_read_bytes_per_second = 100000000
  }

  assert {
    condition     = contains([for env in google_cloud_run_v2_job.export[0].template[0].template[0].containers[0].env : "${env.name}=${env.value}"], "AYUMI_EXPORT_READ_BYTES_PER_SECOND=100000000")
    error_message = "The worker reads at the pace of export_read_bytes_per_second."
  }
}

run "export_read_rate_must_be_at_least_what_the_worker_accepts" {
  command = plan

  variables {
    export_read_bytes_per_second = 4095
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_read_rate_must_be_at_most_what_the_worker_accepts" {
  command = plan

  variables {
    export_read_bytes_per_second = 100000001
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_read_rate_must_be_a_whole_number" {
  command = plan

  variables {
    export_read_bytes_per_second = 4096.5
  }

  expect_failures = [var.export_read_bytes_per_second]
}

run "export_retention_must_be_a_whole_number_of_days" {
  command = plan

  variables {
    export_retention_days = 1.5
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_must_be_at_least_one_day" {
  command = plan

  variables {
    export_retention_days = 0
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_cannot_exceed_the_event_retention" {
  command = plan

  variables {
    enable_export         = true
    export_retention_days = 181
  }

  expect_failures = [var.export_retention_days]
}

run "export_off_accepts_an_event_retention_shorter_than_the_default_export_retention" {
  command = plan

  variables {
    event_retention_days = 14
  }

  assert {
    condition     = var.export_retention_days == 30
    error_message = "With export off, a short event retention plans with the default export_retention_days."
  }
}

run "export_off_deletes_the_bucket_with_its_files_even_under_deletion_protection" {
  command = plan

  variables {
    enable_export       = true
    deletion_protection = true
  }

  assert {
    condition     = google_storage_bucket.export[0].force_destroy == true
    error_message = "Switching export off deletes the export bucket with its files, so that no file outlives the lifecycle rule (PRIV-07)."
  }
}
