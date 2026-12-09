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
  target          = google_service_account.push[0]
  override_during = plan
  values = {
    email = "ayumi-prod-push@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_service_account.push_scheduler[0]
  override_during = plan
  values = {
    email = "ayumi-prod-push-tick@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_cloud_run_v2_service.push[0]
  override_during = plan
  values = {
    uri = "https://ayumi-prod-push-abcdefghij-an.a.run.app"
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

run "push_off_creates_no_push_resource" {
  command = plan

  assert {
    condition = (
      length(google_service_account.push) == 0 && length(google_cloud_run_v2_service.push) == 0 &&
      length(google_cloud_scheduler_job.push) == 0 && length(google_service_account.push_scheduler) == 0 &&
      length(google_cloud_run_v2_service_iam_member.push_invoker) == 0 && length(google_secret_manager_secret_iam_member.push_reads_secret) == 0 &&
      !contains(keys(google_project_service.required), "cloudscheduler.googleapis.com")
    )
    error_message = "Without push_fcm_project_id no push resource exists and the scheduler API stays off."
  }

  assert {
    condition     = length([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name if startswith(env.name, "AYUMI_PUSH_")]) == 0
    error_message = "Without push the API has no AYUMI_PUSH_ variable."
  }

  assert {
    condition     = output.push_worker_identity == "" && output.push_google_member == ""
    error_message = "Without push the push outputs are empty."
  }
}

run "push_runs_a_private_worker_on_a_schedule" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
  }

  assert {
    condition     = contains(keys(google_project_service.required), "cloudscheduler.googleapis.com")
    error_message = "The Cloud Scheduler API is enabled with push."
  }

  assert {
    condition = (
      google_cloud_run_v2_service.push[0].ingress == "INGRESS_TRAFFIC_INTERNAL_ONLY" &&
      google_cloud_run_v2_service.push[0].template[0].scaling[0].max_instance_count == 1 &&
      google_cloud_run_v2_service.push[0].template[0].scaling[0].min_instance_count == 0 &&
      google_cloud_run_v2_service.push[0].template[0].max_instance_request_concurrency == 1 &&
      google_cloud_run_v2_service.push[0].template[0].timeout == "120s" &&
      google_cloud_run_v2_service.push[0].template[0].containers[0].resources[0].limits["cpu"] == "0.5" &&
      google_cloud_run_v2_service.push[0].template[0].containers[0].resources[0].limits["memory"] == "512Mi" &&
      google_cloud_run_v2_service.push[0].template[0].containers[0].resources[0].cpu_idle == true
    )
    error_message = "The worker is internal only, one instance, one request, 0.5 vCPU, 512 MiB, 120 seconds, request-based billing."
  }

  assert {
    condition = (
      google_cloud_run_v2_service.push[0].template[0].containers[0].image == google_cloud_run_v2_service.api.template[0].containers[0].image &&
      google_cloud_run_v2_service.push[0].template[0].containers[0].args == tolist(["dist/push-worker/index.mjs", "--http"]) &&
      google_cloud_run_v2_service.push[0].template[0].service_account == "ayumi-prod-push@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The worker runs the API image with the push worker entry and its own service account."
  }

  assert {
    condition     = google_cloud_run_v2_service_iam_member.push_invoker[0].role == "roles/run.invoker" && google_cloud_run_v2_service_iam_member.push_invoker[0].member == "serviceAccount:ayumi-prod-push-tick@example-project-1.iam.gserviceaccount.com"
    error_message = "Only the scheduler's service account may invoke the worker (SEC-85)."
  }

  assert {
    condition     = google_cloud_run_v2_service_iam_member.invoker.name == google_cloud_run_v2_service.api.name
    error_message = "The public invoker binding belongs to the API service, never to the worker."
  }

  assert {
    condition = (
      google_cloud_scheduler_job.push[0].schedule == "*/1 * * * *" &&
      google_cloud_scheduler_job.push[0].time_zone == "Etc/UTC" &&
      google_cloud_scheduler_job.push[0].attempt_deadline == "150s" &&
      google_cloud_scheduler_job.push[0].retry_config[0].retry_count == 0 &&
      google_cloud_scheduler_job.push[0].http_target[0].http_method == "POST" &&
      google_cloud_scheduler_job.push[0].http_target[0].uri == "https://ayumi-prod-push-abcdefghij-an.a.run.app/tick" &&
      google_cloud_scheduler_job.push[0].http_target[0].oidc_token[0].service_account_email == "ayumi-prod-push-tick@example-project-1.iam.gserviceaccount.com" &&
      google_cloud_scheduler_job.push[0].http_target[0].oidc_token[0].audience == "https://ayumi-prod-push-abcdefghij-an.a.run.app"
    )
    error_message = "The job posts /tick every minute with an OIDC token of the scheduler's account, without retry."
  }

  assert {
    condition = (
      google_project_iam_member.push_database[0].role == "roles/datastore.user" &&
      google_project_iam_member.push_database[0].condition[0].expression == google_project_iam_member.database.condition[0].expression &&
      google_project_iam_member.push_database[0].member == "serviceAccount:ayumi-prod-push@example-project-1.iam.gserviceaccount.com"
    )
    error_message = "The worker's Firestore role is limited to the environment's database like the API's (SEC-43)."
  }

  assert {
    condition     = toset(keys(google_secret_manager_secret_iam_member.push_reads_secret)) == toset(keys(google_secret_manager_secret_iam_member.api_reads_secret)) && alltrue([for member in google_secret_manager_secret_iam_member.push_reads_secret : member.role == "roles/secretmanager.secretAccessor"])
    error_message = "The worker reads the environment's own secrets and nothing else."
  }

  assert {
    condition     = google_storage_bucket_iam_member.api_uploads.member == "serviceAccount:${google_service_account.api.email}"
    error_message = "Only the API reaches the image store; the worker has no binding on it."
  }

  assert {
    condition = (
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_FCM_PROJECT_ID=example-app-1") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_CREDENTIALS=gcp") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_TICK_MINUTES=1") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_DAILY_LIMIT=50000") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_MAX_DEVICES=200000") &&
      contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_CONCURRENCY=20")
    )
    error_message = "The API carries the push variables with their defaults."
  }

  assert {
    condition     = toset([for env in google_cloud_run_v2_service.push[0].template[0].containers[0].env : env.name]) == toset([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name])
    error_message = "The worker has the API's environment."
  }

  assert {
    condition = alltrue([
      for env in setunion(google_cloud_run_v2_service.api.template[0].containers[0].env, google_cloud_run_v2_service.push[0].template[0].containers[0].env) :
      env.name != "GOOGLE_APPLICATION_CREDENTIALS" && env.name != "AYUMI_PUSH_WIF_AUDIENCE"
    ])
    error_message = "No credential file and no federation on GCP (SEC-83)."
  }

  assert {
    condition     = strcontains(google_logging_project_exclusion.api_logs.filter, "ayumi-prod-push") && strcontains(google_logging_project_sink.api.filter, "ayumi-prod-push")
    error_message = "The worker's request logs stay out of the default bucket like the API's (SEC-47)."
  }

  assert {
    condition     = output.push_worker_identity == "ayumi-prod-push@example-project-1.iam.gserviceaccount.com" && output.push_google_member == "serviceAccount:ayumi-prod-push@example-project-1.iam.gserviceaccount.com"
    error_message = "The outputs name the worker's service account."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "push")]) == 0
    error_message = "Nothing of push is billed while idle."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-01: push")]) == 1
    error_message = "warnings names the outbound requests of push."
  }
}

run "push_tuning_reaches_the_worker_and_the_job" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_tick_minutes   = 15
    push_daily_limit    = 0
  }

  assert {
    condition     = google_cloud_scheduler_job.push[0].schedule == "*/15 * * * *"
    error_message = "The job follows push_tick_minutes."
  }

  assert {
    condition = (
      contains([for env in google_cloud_run_v2_service.push[0].template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_TICK_MINUTES=15") &&
      contains([for env in google_cloud_run_v2_service.push[0].template[0].containers[0].env : "${env.name}=${coalesce(env.value, "-")}"], "AYUMI_PUSH_DAILY_LIMIT=0")
    )
    error_message = "The tuning values reach the worker."
  }
}

run "push_refuses_federation_variables" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_wif_audience   = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
  }

  expect_failures = [var.push_wif_audience]
}

run "push_refuses_an_impersonated_account" {
  command = plan

  variables {
    push_fcm_project_id      = "example-app-1"
    push_wif_service_account = "ayumi-push@example-app-1.iam.gserviceaccount.com"
  }

  expect_failures = [var.push_wif_service_account]
}

run "push_project_id_must_match_the_pattern" {
  command = plan

  variables {
    push_fcm_project_id = "1example"
  }

  expect_failures = [var.push_fcm_project_id]
}

run "push_tick_minutes_has_bounds" {
  command = plan

  variables {
    push_tick_minutes = 0
  }

  expect_failures = [var.push_tick_minutes]
}

run "push_concurrency_has_bounds" {
  command = plan

  variables {
    push_concurrency = 51
  }

  expect_failures = [var.push_concurrency]
}

run "push_daily_limit_has_bounds" {
  command = plan

  variables {
    push_daily_limit = -1
  }

  expect_failures = [var.push_daily_limit]
}

run "push_max_devices_has_bounds" {
  command = plan

  variables {
    push_max_devices = 1000001
  }

  expect_failures = [var.push_max_devices]
}
