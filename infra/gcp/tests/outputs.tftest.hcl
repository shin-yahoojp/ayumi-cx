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
  target          = google_compute_global_address.edge
  override_during = plan
  values = {
    address = "203.0.113.10"
  }
}

override_resource {
  target          = random_bytes.edge
  override_during = plan
  values = {
    base64 = "ZWRnZXNlY3JldGVkZ2VzZWNyZXRlZGdlc2VjcmV0MTI="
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

run "every_output_exists_without_an_edge" {
  command = plan

  assert {
    condition     = output.public_url == "https://ayumi-prod-api-123456789012.asia-northeast1.run.app"
    error_message = "public_url is the default host of the service"
  }

  assert {
    condition     = output.admin_url == "https://ayumi-prod-api-123456789012.asia-northeast1.run.app/admin/"
    error_message = "admin_url"
  }

  assert {
    condition     = output.snippet_url == "https://ayumi-prod-api-123456789012.asia-northeast1.run.app/ayumi-1.2.3.js"
    error_message = "snippet_url is the versioned file of the manifest"
  }

  assert {
    condition     = output.snippet_integrity == "sha384-GccYeaM4AIORjp0zrDwlCeFxMiqVqnJ9BxqTADDhecsSjWbouSSSUCSOamMstJ62"
    error_message = "snippet_integrity is read from the manifest"
  }

  assert {
    condition     = output.client_keys == tomap({ web = "ck_web_0123456789abcdef0123456789abcdef" })
    error_message = "client_keys"
  }

  assert {
    condition     = output.database_name == "ayumi-prod-db"
    error_message = "database_name"
  }

  assert {
    condition     = output.identity_secret_ref == "projects/example-project-1/secrets/ayumi-prod-identity-secret/versions/latest"
    error_message = "identity_secret_ref"
  }

  assert {
    condition     = length(output.dns_records) == 0
    error_message = "no DNS records without a custom domain"
  }

  assert {
    condition     = output.image_repository != null
    error_message = "image_repository"
  }
}

run "always_billed_without_an_edge_names_no_load_balancer" {
  command = plan

  assert {
    condition     = length(output.always_billed) == 5 && anytrue([for line in output.always_billed : strcontains(line, "uploaded images")]) && anytrue([for line in output.always_billed : strcontains(line, "Firestore")]) && anytrue([for line in output.always_billed : strcontains(line, "Secret Manager")]) && anytrue([for line in output.always_billed : strcontains(line, "Artifact Registry")])
    error_message = "database, secrets, logs, uploaded images and the registry are charged while idle"
  }

  assert {
    condition     = !anytrue([for line in output.always_billed : strcontains(line, "Load Balancer") || strcontains(line, "Cloud Armor")])
    error_message = "no load balancer, no Cloud Armor"
  }
}

run "always_billed_drops_the_registry_when_it_is_not_created" {
  command = plan

  variables {
    create_registry = false
    api_image_tag   = ""
    api_image       = "europe-docker.pkg.dev/example-project-1/shared/api:r7"
  }

  assert {
    condition     = length(output.always_billed) == 4 && !anytrue([for line in output.always_billed : strcontains(line, "Artifact Registry")])
    error_message = "no registry charge"
  }
}

run "always_billed_with_an_edge_names_the_load_balancer" {
  command = plan

  variables {
    enable_waf    = false
    enable_edge   = true
    custom_domain = "ayumi.example.com"
  }

  assert {
    condition     = length(output.always_billed) == 6 && anytrue([for line in output.always_billed : strcontains(line, "Load Balancer")])
    error_message = "the load balancer is charged while idle"
  }

  assert {
    condition     = !anytrue([for line in output.always_billed : strcontains(line, "address")])
    error_message = "a static external address assigned to a forwarding rule is not charged"
  }

  assert {
    condition     = !anytrue([for line in output.always_billed : strcontains(line, "Cloud Armor")])
    error_message = "no Cloud Armor without enable_waf"
  }

  assert {
    condition     = output.public_url == "https://ayumi.example.com" && length(output.dns_records) == 1
    error_message = "custom domain"
  }
}

run "always_billed_with_the_waf_names_cloud_armor" {
  command = plan

  variables {
    enable_edge   = true
    custom_domain = "ayumi.example.com"
    enable_waf    = true
  }

  assert {
    condition     = anytrue([for line in output.always_billed : strcontains(line, "Cloud Armor")])
    error_message = "Cloud Armor is charged while idle"
  }

  assert {
    condition     = !anytrue([for line in output.warnings : strcontains(line, "Cloud Armor is off")])
    error_message = "the warning about a missing WAF disappears"
  }
}

run "warnings_name_the_missing_database_ceiling" {
  command = plan

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "no operator-set throughput ceiling") && strcontains(line, "billing budget alert") && strcontains(line, "example-project-1")])
    error_message = "SEC-37 warning about Firestore and the budget alert"
  }
}

run "warnings_without_an_edge_name_the_provider_tls_policy" {
  command = plan

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "Google decides the TLS policy")])
    error_message = "SEC-41 warning about the default host name"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "every display of an uploaded image is a request to the Cloud Run service")])
    error_message = "without an edge every image display reaches the service"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "A production environment without an edge")])
    error_message = "a production environment without an edge is called out"
  }
}

run "warnings_with_an_edge_and_no_waf" {
  command = plan

  variables {
    enable_waf    = false
    enable_edge   = true
    custom_domain = "ayumi.example.com"
  }

  assert {
    condition     = !anytrue([for line in output.warnings : strcontains(line, "Google decides the TLS policy")])
    error_message = "the TLS policy is ours with an edge"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "Cloud Armor is off")]) && anytrue([for line in output.warnings : strcontains(line, "Terraform state")]) && anytrue([for line in output.warnings : strcontains(line, "ayumi.example.com")])
    error_message = "WAF off, state holds the edge secret, certificate needs DNS"
  }
}

run "warnings_name_switched_off_deletion_protection" {
  command = plan

  variables {
    deletion_protection = false
    env_kind            = "development"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "deletion_protection is false")])
    error_message = "unprotected resources are called out"
  }

  assert {
    condition     = !anytrue([for line in output.warnings : strcontains(line, "A production environment without an edge")])
    error_message = "the production warning is for production only"
  }
}

run "outputs_contain_no_money_amounts_and_no_secret_values" {
  command = plan

  assert {
    condition     = !anytrue([for line in concat(output.always_billed, output.warnings) : can(regex("\\p{Sc}", line))])
    error_message = "no currency in outputs"
  }

  assert {
    condition     = can(regex("\\p{Sc}", "a${substr(output.public_url, 0, 0)}$b"))
    error_message = "the currency pattern itself must work"
  }

  assert {
    condition     = !anytrue([for line in concat(output.always_billed, output.warnings) : strcontains(line, "scrypt.")])
    error_message = "no password hash in outputs"
  }
}
