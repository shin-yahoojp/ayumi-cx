resource "google_compute_global_address" "edge" {
  count = var.enable_edge ? 1 : 0

  project      = var.gcp_project_id
  name         = local.names.edge_address
  ip_version   = "IPV4"
  address_type = "EXTERNAL"
  labels       = local.labels

  depends_on = [google_project_service.required]
}

resource "google_compute_region_network_endpoint_group" "api" {
  count = var.enable_edge ? 1 : 0

  project               = var.gcp_project_id
  name                  = local.names.edge_neg
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.api.name
  }
}

resource "google_compute_security_policy" "edge" {
  count = local.waf_owned ? 1 : 0

  project     = var.gcp_project_id
  name        = local.names.edge_waf
  description = "Rate limit per client address in front of ${local.names.service}."

  rule {
    action      = "throttle"
    priority    = 1000
    description = "Limit the request rate of one client address."

    match {
      versioned_expr = "SRC_IPS_V1"

      config {
        src_ip_ranges = ["*"]
      }
    }

    rate_limit_options {
      conform_action = "allow"
      exceed_action  = "deny(429)"
      enforce_on_key = "IP"

      rate_limit_threshold {
        count        = var.waf_requests_per_minute
        interval_sec = 60
      }
    }
  }

  rule {
    action      = "allow"
    priority    = 2147483647
    description = "Default rule."

    match {
      versioned_expr = "SRC_IPS_V1"

      config {
        src_ip_ranges = ["*"]
      }
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_compute_backend_service" "api" {
  count = var.enable_edge ? 1 : 0

  project               = var.gcp_project_id
  name                  = local.names.edge_api
  protocol              = "HTTPS"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  enable_cdn            = false
  security_policy       = local.waf_policy

  custom_request_headers = [
    "${local.edge_header_name}: ${local.edge_secret_current}",
    "${local.client_address_header}: {client_ip_address}",
  ]

  backend {
    group = google_compute_region_network_endpoint_group.api[0].id
  }

  log_config {
    enable = false
  }

  depends_on = [google_secret_manager_secret_version.edge]
}

resource "google_compute_backend_service" "static" {
  count = var.enable_edge ? 1 : 0

  project               = var.gcp_project_id
  name                  = local.names.edge_static
  protocol              = "HTTPS"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  enable_cdn            = true
  security_policy       = local.waf_policy

  custom_request_headers = [
    "${local.edge_header_name}: ${local.edge_secret_current}",
    "${local.client_address_header}: {client_ip_address}",
  ]

  cdn_policy {
    cache_mode        = "USE_ORIGIN_HEADERS"
    negative_caching  = false
    serve_while_stale = 0

    cache_key_policy {
      include_host         = true
      include_protocol     = true
      include_query_string = false
    }
  }

  backend {
    group = google_compute_region_network_endpoint_group.api[0].id
  }

  log_config {
    enable = false
  }

  depends_on = [google_secret_manager_secret_version.edge]
}

resource "google_compute_url_map" "edge" {
  count = var.enable_edge ? 1 : 0

  project         = var.gcp_project_id
  name            = local.names.edge_url_map
  default_service = google_compute_backend_service.static[0].id

  host_rule {
    hosts        = [var.custom_domain]
    path_matcher = "ayumi"
  }

  path_matcher {
    name            = "ayumi"
    default_service = google_compute_backend_service.static[0].id

    route_rules {
      priority = 1
      match_rules {
        full_path_match = "/"
      }
      url_redirect {
        path_redirect          = "/admin/"
        redirect_response_code = "FOUND"
        strip_query            = true
      }
    }

    route_rules {
      priority = 2
      match_rules {
        full_path_match = "/admin"
      }
      url_redirect {
        path_redirect          = "/admin/"
        redirect_response_code = "FOUND"
        strip_query            = true
      }
    }

    route_rules {
      priority = 10
      service  = google_compute_backend_service.api[0].id
      match_rules {
        prefix_match = "/v1/"
      }
    }
  }
}

resource "google_compute_managed_ssl_certificate" "edge" {
  count = var.enable_edge ? 1 : 0

  project = var.gcp_project_id
  name    = "${local.names.edge_cert}${substr(sha256(var.custom_domain), 0, 8)}"

  managed {
    domains = [var.custom_domain]
  }

  depends_on = [google_project_service.required]

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_compute_ssl_policy" "edge" {
  count = var.enable_edge ? 1 : 0

  project         = var.gcp_project_id
  name            = local.names.edge_tls_policy
  profile         = "RESTRICTED"
  min_tls_version = "TLS_1_2"

  depends_on = [google_project_service.required]
}

resource "google_compute_target_https_proxy" "edge" {
  count = var.enable_edge ? 1 : 0

  project          = var.gcp_project_id
  name             = local.names.edge_https
  url_map          = google_compute_url_map.edge[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.edge[0].id]
  ssl_policy       = google_compute_ssl_policy.edge[0].id
}

resource "google_compute_global_forwarding_rule" "https" {
  count = var.enable_edge ? 1 : 0

  project               = var.gcp_project_id
  name                  = local.names.edge_https_fr
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "443"
  ip_address            = google_compute_global_address.edge[0].id
  target                = google_compute_target_https_proxy.edge[0].id
  labels                = local.labels
}

resource "google_compute_url_map" "http_redirect" {
  count = var.enable_edge ? 1 : 0

  project = var.gcp_project_id
  name    = local.names.edge_redirect

  default_url_redirect {
    https_redirect         = true
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
    strip_query            = false
  }

  depends_on = [google_project_service.required]
}

resource "google_compute_target_http_proxy" "redirect" {
  count = var.enable_edge ? 1 : 0

  project = var.gcp_project_id
  name    = local.names.edge_http
  url_map = google_compute_url_map.http_redirect[0].id
}

resource "google_compute_global_forwarding_rule" "http" {
  count = var.enable_edge ? 1 : 0

  project               = var.gcp_project_id
  name                  = local.names.edge_http_fr
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "80"
  ip_address            = google_compute_global_address.edge[0].id
  target                = google_compute_target_http_proxy.redirect[0].id
  labels                = local.labels
}
