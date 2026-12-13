mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789012"
    }
  }
}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  gcp_project_id          = "example-project-1"
  admin_email             = "owner@example.com"
  admin_password_hash     = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys             = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  allowed_origins         = ["https://www.example.com"]
  api_image_tag           = "r1"
  static_dir              = "tests/fixtures/static"
}

run "names_follow_the_convention" {
  command = plan

  assert {
    condition     = length(google_cloud_run_v2_job.email) == 0 && length(local.email_env) == 0
    error_message = "Email delivery defaults to disabled."
  }

  assert {
    condition     = google_cloud_run_v2_service.api.name == "ayumi-prod-api"
    error_message = "service name"
  }

  assert {
    condition     = google_firestore_database.main.name == "ayumi-prod-db"
    error_message = "database name"
  }

  assert {
    condition     = google_service_account.api.account_id == "ayumi-prod-api"
    error_message = "service account name"
  }

  assert {
    condition     = google_secret_manager_secret.this["master"].secret_id == "ayumi-prod-master-secret" && google_secret_manager_secret.this["token"].secret_id == "ayumi-prod-token-secret" && google_secret_manager_secret.this["identity"].secret_id == "ayumi-prod-identity-secret" && google_secret_manager_secret.this["admin_password"].secret_id == "ayumi-prod-admin-password-hash"
    error_message = "secret names"
  }

  assert {
    condition     = google_logging_project_bucket_config.api.bucket_id == "ayumi-prod-logs"
    error_message = "log bucket name"
  }
}

run "registry_name_carries_the_hashed_suffix" {
  command = plan

  assert {
    condition     = google_artifact_registry_repository.images[0].repository_id == "ayumi-prod-images-${substr(sha256("example-project-1/ayumi/prod"), 0, 8)}"
    error_message = "registry name must end with the first 8 hex characters of SHA-256(project id/project/env)"
  }

  assert {
    condition     = can(regex("^ayumi-prod-images-[0-9a-f]{8}$", google_artifact_registry_repository.images[0].repository_id))
    error_message = "suffix shape"
  }

  assert {
    condition     = output.image_repository == "asia-northeast1-docker.pkg.dev/example-project-1/${google_artifact_registry_repository.images[0].repository_id}/api"
    error_message = "image repository path"
  }
}

run "other_project_and_env_change_every_name" {
  command = plan

  variables {
    project  = "acme"
    env      = "stg"
    env_kind = "staging"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.name == "acme-stg-api" && google_firestore_database.main.name == "acme-stg-db"
    error_message = "names must follow project and env"
  }

  assert {
    condition     = google_artifact_registry_repository.images[0].repository_id == "acme-stg-images-${substr(sha256("example-project-1/acme/stg"), 0, 8)}"
    error_message = "suffix must follow project id, project and env"
  }
}

run "service_account_id_stays_within_thirty_characters" {
  command = plan

  variables {
    project  = "abcdefghij"
    env      = "abcdefghijklmno1"
    env_kind = "development"
  }

  assert {
    condition     = length(google_service_account.api.account_id) <= 30 && can(regex("^abcdefghij-abcdef-[0-9a-f]{4}-api$", google_service_account.api.account_id))
    error_message = "a long project and env must shorten the account id with a hashed part"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.name == "abcdefghij-abcdefghijklmno1-api"
    error_message = "the service name keeps the full convention"
  }
}

run "api_image_replaces_the_repository_of_the_stack" {
  command = plan

  variables {
    create_registry = false
    api_image_tag   = ""
    api_image       = "europe-docker.pkg.dev/example-project-1/shared/api:r7"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].containers[0].image == "europe-docker.pkg.dev/example-project-1/shared/api:r7"
    error_message = "api_image must be used as given"
  }

  assert {
    condition     = output.image_repository == null
    error_message = "no repository output without a registry"
  }
}

run "subscriber_email_worker" {
  command = plan
  variables {

    email_delivery = {
      from          = "hello@example.org"
      monthly_limit = 17
      smtp_host     = "relay.example.org"
      smtp_port     = 587
    }
  }
  assert {
    condition     = length(google_cloud_run_v2_job.email) == 1 && local.email_env.AYUMI_EMAIL_FROM == "hello@example.org" && local.email_env.AYUMI_EMAIL_MONTHLY_LIMIT == "17"
    error_message = "The enabled worker shares the verified sender and explicit limit with the API."
  }
}
