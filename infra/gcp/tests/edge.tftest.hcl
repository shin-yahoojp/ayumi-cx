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
  enable_edge             = true
  custom_domain           = "ayumi.example.com"
  static_dir              = "tests/fixtures/static"
}

run "edge_is_the_only_public_entry" {
  command = plan

  assert {
    condition     = google_cloud_run_v2_service.api.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" && google_cloud_run_v2_service.api.default_uri_disabled == true
    error_message = "the service accepts traffic from the load balancer only and has no default address"
  }

  assert {
    condition     = output.public_url == "https://ayumi.example.com" && output.admin_url == "https://ayumi.example.com/admin/"
    error_message = "the public URL is the custom domain"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_PUBLIC_URL"] == "https://ayumi.example.com"
    error_message = "the API knows its public URL"
  }

  assert {
    condition     = google_compute_backend_service.static[0].cdn_policy[0].cache_key_policy[0].include_query_string == false && !anytrue([for line in output.warnings : strcontains(line, "uploaded image")])
    error_message = "the query string of an image request stays out of the cache key, and the image warning is only for an environment without an edge"
  }
}

run "api_is_told_about_the_edge" {
  command = plan

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_EDGE"] == "required" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_CLIENT_ADDRESS_HEADER"] == "X-Ayumi-Client-Address"
    error_message = "AYUMI_EDGE=required with the client address header"
  }

  assert {
    condition     = contains([for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name], "AYUMI_EDGE_SECRET") && !contains([for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name], "AYUMI_TRUSTED_PROXY_HOPS")
    error_message = "the edge secret is handed over as a secret reference; proxy hops are not used with an edge"
  }

  assert {
    condition     = contains(keys(google_secret_manager_secret.this), "edge") && length(google_secret_manager_secret_iam_member.api_reads_secret) == 5
    error_message = "the edge secret has its own secret and its own read grant"
  }
}

run "tls_policy_is_one_point_two_or_newer_and_http_redirects" {
  command = plan

  assert {
    condition     = google_compute_ssl_policy.edge[0].min_tls_version == "TLS_1_2" && google_compute_ssl_policy.edge[0].profile == "RESTRICTED"
    error_message = "TLS 1.2 minimum with the restricted profile"
  }

  assert {
    condition     = length(google_compute_target_https_proxy.edge[0].ssl_certificates) == 1
    error_message = "one managed certificate on the HTTPS proxy"
  }

  assert {
    condition     = google_compute_global_forwarding_rule.https[0].port_range == "443" && google_compute_global_forwarding_rule.http[0].port_range == "80"
    error_message = "ports"
  }

  assert {
    condition     = google_compute_url_map.http_redirect[0].default_url_redirect[0].https_redirect == true && google_compute_url_map.http_redirect[0].default_service == null
    error_message = "port 80 only redirects to HTTPS"
  }

  assert {
    condition     = google_compute_managed_ssl_certificate.edge[0].managed[0].domains == tolist(["ayumi.example.com"])
    error_message = "certificate for the custom domain"
  }
}

run "backends_carry_the_edge_secret_and_never_log_client_addresses" {
  command = plan

  assert {
    condition     = length(google_compute_backend_service.api[0].custom_request_headers) == 2 && length(google_compute_backend_service.static[0].custom_request_headers) == 2
    error_message = "two request headers on the API backend"
  }

  assert {
    condition     = contains(google_compute_backend_service.api[0].custom_request_headers, "X-Ayumi-Edge-Auth: ZWRnZXNlY3JldGVkZ2VzZWNyZXRlZGdlc2VjcmV0MTI=") && contains(google_compute_backend_service.static[0].custom_request_headers, "X-Ayumi-Edge-Auth: ZWRnZXNlY3JldGVkZ2VzZWNyZXRlZGdlc2VjcmV0MTI=")
    error_message = "edge secret header"
  }

  assert {
    condition     = contains(google_compute_backend_service.api[0].custom_request_headers, "X-Ayumi-Client-Address: {client_ip_address}") && contains(google_compute_backend_service.static[0].custom_request_headers, "X-Ayumi-Client-Address: {client_ip_address}")
    error_message = "the edge sets the client address header"
  }

  assert {
    condition     = google_compute_backend_service.api[0].log_config[0].enable == false && google_compute_backend_service.static[0].log_config[0].enable == false
    error_message = "load balancer request logs record client addresses and are off"
  }

  assert {
    condition     = google_compute_backend_service.api[0].enable_cdn == false && google_compute_backend_service.static[0].enable_cdn == true && google_compute_backend_service.static[0].cdn_policy[0].cache_mode == "USE_ORIGIN_HEADERS"
    error_message = "/v1/* is never cached; static files honor the origin cache headers"
  }

  assert {
    condition     = google_compute_backend_service.api[0].protocol == "HTTPS" && google_compute_backend_service.static[0].load_balancing_scheme == "EXTERNAL_MANAGED"
    error_message = "backend protocol and scheme"
  }
}

run "routing_sends_v1_to_the_api_and_redirects_the_root" {
  command = plan

  assert {
    condition     = length(google_compute_url_map.edge[0].path_matcher[0].route_rules) == 3
    error_message = "two redirects and the API route"
  }

  assert {
    condition = alltrue([
      for rule in google_compute_url_map.edge[0].path_matcher[0].route_rules :
      rule.url_redirect[0].path_redirect == "/admin/" if length(rule.url_redirect) == 1
    ])
    error_message = "redirects go to /admin/"
  }

  assert {
    condition     = contains([for rule in google_compute_url_map.edge[0].path_matcher[0].route_rules : rule.match_rules[0].prefix_match], "/v1/") && contains([for rule in google_compute_url_map.edge[0].path_matcher[0].route_rules : rule.match_rules[0].full_path_match], "/") && contains([for rule in google_compute_url_map.edge[0].path_matcher[0].route_rules : rule.match_rules[0].full_path_match], "/admin")
    error_message = "match rules for /v1/, / and /admin"
  }
}

run "dns_records_point_the_domain_at_the_edge_address" {
  command = plan

  assert {
    condition     = length(output.dns_records) == 1 && output.dns_records[0].name == "ayumi.example.com" && output.dns_records[0].type == "A" && output.dns_records[0].value == "203.0.113.10"
    error_message = "one A record for the custom domain"
  }
}

run "cloud_armor_only_with_enable_waf" {
  command = plan

  variables {
    enable_waf = false
  }

  assert {
    condition     = length(google_compute_security_policy.edge) == 0 && google_compute_backend_service.api[0].security_policy == null && google_compute_backend_service.static[0].security_policy == null
    error_message = "no policy without enable_waf"
  }
}

run "cloud_armor_is_on_by_default_for_production_with_the_edge" {
  command = plan

  override_resource {
    target          = google_compute_security_policy.edge
    override_during = plan
    values = {
      id = "projects/example-project/global/securityPolicies/ayumi-prod-edge-waf"
    }
  }

  assert {
    condition     = length(google_compute_security_policy.edge) == 1 && google_compute_backend_service.api[0].security_policy == google_compute_security_policy.edge[0].id && google_compute_backend_service.static[0].security_policy == google_compute_security_policy.edge[0].id
    error_message = "an unset enable_waf means a Cloud Armor policy in production"
  }
}

run "cloud_armor_is_off_by_default_outside_production" {
  command = plan

  variables {
    env_kind = "staging"
  }

  assert {
    condition     = length(google_compute_security_policy.edge) == 0 && google_compute_backend_service.api[0].security_policy == null
    error_message = "an unset enable_waf means no policy outside production"
  }
}

run "an_existing_cloud_armor_policy_is_attached_and_none_is_created" {
  command = plan

  variables {
    waf_policy_id = "projects/shared-security/global/securityPolicies/shared-edge"
  }

  assert {
    condition     = length(google_compute_security_policy.edge) == 0 && google_compute_backend_service.api[0].security_policy == "projects/shared-security/global/securityPolicies/shared-edge" && google_compute_backend_service.static[0].security_policy == "projects/shared-security/global/securityPolicies/shared-edge"
    error_message = "both backends use the existing policy and the module creates none"
  }

  assert {
    condition     = anytrue([for line in output.warnings : strcontains(line, "managed outside this module")]) && !anytrue([for line in output.always_billed : strcontains(line, "Cloud Armor")])
    error_message = "the warnings name the existing policy and it is not billed to this environment"
  }
}

run "cloud_armor_rate_limits_each_client" {
  command = plan

  variables {
    enable_waf = true
  }

  assert {
    condition     = length(google_compute_security_policy.edge) == 1 && length([for rule in google_compute_security_policy.edge[0].rule : rule if rule.action == "throttle" && rule.rate_limit_options[0].enforce_on_key == "IP" && rule.rate_limit_options[0].exceed_action == "deny(429)" && rule.rate_limit_options[0].rate_limit_threshold[0].interval_sec == 60]) == 1
    error_message = "per-address rate limit"
  }

  assert {
    condition     = one([for rule in google_compute_security_policy.edge[0].rule : rule.rate_limit_options[0].rate_limit_threshold[0].count if rule.action == "throttle"]) == 240
    error_message = "the default is 240 requests per minute"
  }
}

run "cloud_armor_threshold_follows_waf_requests_per_minute" {
  command = plan

  variables {
    enable_waf              = true
    waf_requests_per_minute = 90
  }

  assert {
    condition     = one([for rule in google_compute_security_policy.edge[0].rule : rule.rate_limit_options[0].rate_limit_threshold[0].count if rule.action == "throttle"]) == 90
    error_message = "the threshold is waf_requests_per_minute"
  }
}

run "edge_secret_has_one_generation_at_version_one" {
  command = plan

  assert {
    condition     = length(random_bytes.edge) == 1 && contains(keys(random_bytes.edge), "1")
    error_message = "no previous secret at version one"
  }

  assert {
    condition     = google_secret_manager_secret_version.edge[0].secret_data_wo_version == "1"
    error_message = "write-only version of the edge secret"
  }
}

run "edge_secret_rotation_keeps_the_previous_generation" {
  command = plan

  variables {
    secret_versions = { edge = 3 }
  }

  assert {
    condition     = length(random_bytes.edge) == 2 && contains(keys(random_bytes.edge), "3") && contains(keys(random_bytes.edge), "2")
    error_message = "the new generation and the previous one are kept, older ones are dropped"
  }

  assert {
    condition     = google_secret_manager_secret_version.edge[0].secret_data_wo_version == "3" && google_cloud_run_v2_service.api.template[0].labels["secrets-revision"] == "t1-i1-e3-a1-r1-o1"
    error_message = "raising the number rewrites the secret and restarts the API"
  }
}

run "the_api_service_is_updated_before_the_edge" {
  command = plan

  assert {
    condition     = google_compute_region_network_endpoint_group.api[0].cloud_run[0].service == "ayumi-prod-api"
    error_message = "the load balancer reaches the service through its endpoint group, so the service changes first"
  }
}
