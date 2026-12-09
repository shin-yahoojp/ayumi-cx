mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789012"
    }
  }

  mock_data "google_secret_manager_secret_version" {
    defaults = {
      version = "1"
    }
  }

  mock_resource "google_secret_manager_secret_version" {
    defaults = {
      version = "1"
    }
  }

  mock_resource "google_service_account" {
    defaults = {
      email = "ayumi-api@example-project-1.iam.gserviceaccount.com"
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
  recovery_owner_email    = "recover@example.com"
  recovery_password_hash  = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  oidc_issuer             = "https://id.example.com"
  oidc_client_id          = "ayumi-console"
  oidc_client_secret      = "client-secret-0123456789"
  client_keys             = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  allowed_origins         = ["https://www.example.com"]
  api_image_tag           = "r1"
  static_dir              = "tests/fixtures/static"
}

run "the_api_reads_the_token_and_identity_versions_the_backend_reads" {
  command = apply

  assert {
    condition = alltrue([
      for e in google_cloud_run_v2_service.api.template[0].containers[0].env :
      e.value_source[0].secret_key_ref[0].version == "1" if contains(["AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_SECRET"], e.name)
    ])
    error_message = "the API is pinned to the latest token and identity versions"
  }

  assert {
    condition     = data.google_secret_manager_secret_version.rotatable["token"].fetch_secret_data == false && data.google_secret_manager_secret_version.rotatable["identity"].fetch_secret_data == false
    error_message = "only the version number is read, never the secret value"
  }

  assert {
    condition = length(data.google_secret_manager_secret_version.rotatable) == 2 && anytrue([
      for block in split("\ndata ", "\n${file("secrets.tf")}") :
      startswith(block, "\"google_secret_manager_secret_version\" \"rotatable\"") && strcontains(block, "google_secret_manager_secret_version.token.secret") && strcontains(block, "google_secret_manager_secret_version.identity.secret")
    ])
    error_message = "the version number is read only after Terraform has written a new version, so a raised secret_versions entry is not pinned to the version it replaces"
  }

  assert {
    condition     = output.identity_secret_ref == "projects/example-project-1/secrets/ayumi-prod-identity-secret/versions/latest"
    error_message = "the backend reads the latest identity version"
  }
}

run "a_version_written_outside_terraform_reaches_the_api_without_a_rewrite" {
  command = plan

  override_data {
    target          = data.google_secret_manager_secret_version.rotatable["token"]
    override_during = plan
    values = {
      version = "4"
    }
  }

  override_data {
    target          = data.google_secret_manager_secret_version.rotatable["identity"]
    override_during = plan
    values = {
      version = "6"
    }
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value_source[0].secret_key_ref[0].version if length(e.value_source) == 1 }["AYUMI_TOKEN_SECRET"] == "4" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value_source[0].secret_key_ref[0].version if length(e.value_source) == 1 }["AYUMI_IDENTITY_SECRET"] == "6"
    error_message = "the next apply pins the API to the version written by hand, which makes a new revision"
  }

  assert {
    condition     = google_secret_manager_secret_version.token.secret_data_wo_version == "1" && google_secret_manager_secret_version.identity.secret_data_wo_version == "1"
    error_message = "a version written by hand does not make Terraform write a generated value"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value_source[0].secret_key_ref[0].version if length(e.value_source) == 1 }["AYUMI_MASTER_SECRET"] == "1"
    error_message = "the master secret stays on the version Terraform wrote"
  }
}
