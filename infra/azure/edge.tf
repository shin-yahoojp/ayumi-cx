resource "azurerm_cdn_frontdoor_profile" "edge" {
  count                    = local.edge_enabled ? 1 : 0
  name                     = local.names.front_door
  resource_group_name      = azurerm_resource_group.main.name
  sku_name                 = "Standard_AzureFrontDoor"
  response_timeout_seconds = 60
  tags                     = local.tags
}

resource "azurerm_cdn_frontdoor_endpoint" "edge" {
  count                    = local.edge_enabled ? 1 : 0
  name                     = local.names.edge_endpoint
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.edge[0].id
  tags                     = local.tags
}

resource "azurerm_cdn_frontdoor_origin_group" "api" {
  count                    = local.edge_enabled ? 1 : 0
  name                     = "api"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.edge[0].id

  load_balancing {}
}

resource "azurerm_cdn_frontdoor_origin" "api" {
  count                          = local.edge_enabled ? 1 : 0
  name                           = "api"
  cdn_frontdoor_origin_group_id  = azurerm_cdn_frontdoor_origin_group.api[0].id
  host_name                      = local.app_public_host
  origin_host_header             = local.app_public_host
  https_port                     = 443
  http_port                      = 80
  certificate_name_check_enabled = true
  enabled                        = true
  priority                       = 1
  weight                         = 1000
}

resource "azurerm_cdn_frontdoor_rule_set" "edge" {
  count                    = local.edge_enabled ? 1 : 0
  name                     = "ayumi"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.edge[0].id
}

resource "azurerm_cdn_frontdoor_rule" "origin_auth" {
  count                     = local.edge_enabled ? 1 : 0
  name                      = "OriginAuth"
  cdn_frontdoor_rule_set_id = azurerm_cdn_frontdoor_rule_set.edge[0].id
  order                     = 1
  behaviour_on_match        = "Continue"

  actions {
    modify_request_header {
      operator     = "Overwrite"
      header_name  = local.edge_header
      header_value = local.edge_secret_current
    }

    modify_request_header {
      operator     = "Overwrite"
      header_name  = local.address_header
      header_value = "{socket_ip}"
    }

    modify_response_header {
      operator     = "Overwrite"
      header_name  = "X-Content-Type-Options"
      header_value = "nosniff"
    }

    modify_response_header {
      operator     = "Overwrite"
      header_name  = "Referrer-Policy"
      header_value = "no-referrer"
    }
  }

  depends_on = [azurerm_container_app.api]
}

resource "azurerm_cdn_frontdoor_rule" "redirect_root" {
  count                     = local.edge_enabled ? 1 : 0
  name                      = "RedirectToConsole"
  cdn_frontdoor_rule_set_id = azurerm_cdn_frontdoor_rule_set.edge[0].id
  order                     = 2
  behaviour_on_match        = "Stop"

  conditions {
    request_path {
      operator = "Equal"
      values   = ["/", "/admin"]
    }
  }

  actions {
    url_redirect {
      redirect_type     = "Found"
      redirect_protocol = "Https"
      destination_path  = "/admin/"
    }
  }

  depends_on = [azurerm_cdn_frontdoor_rule.origin_auth]
}

resource "azurerm_cdn_frontdoor_rule" "console_headers" {
  count                     = local.edge_enabled ? 1 : 0
  name                      = "ConsoleHeaders"
  cdn_frontdoor_rule_set_id = azurerm_cdn_frontdoor_rule_set.edge[0].id
  order                     = 3
  behaviour_on_match        = "Continue"

  conditions {
    request_path {
      operator = "BeginsWith"
      values   = ["/admin/"]
    }
  }

  actions {
    modify_response_header {
      operator     = "Overwrite"
      header_name  = "X-Frame-Options"
      header_value = "DENY"
    }

    modify_response_header {
      operator     = "Overwrite"
      header_name  = "Cross-Origin-Opener-Policy"
      header_value = "same-origin"
    }

    modify_response_header {
      operator     = "Overwrite"
      header_name  = "Permissions-Policy"
      header_value = "camera=(), microphone=(), geolocation=(), payment=()"
    }
  }

  depends_on = [azurerm_cdn_frontdoor_rule.redirect_root]
}

resource "azurerm_cdn_frontdoor_custom_domain" "edge" {
  count                    = local.edge_enabled && var.custom_domain != "" ? 1 : 0
  name                     = "custom"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.edge[0].id
  host_name                = var.custom_domain

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

resource "azurerm_cdn_frontdoor_route" "api" {
  count                           = local.edge_enabled ? 1 : 0
  name                            = "api"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.edge[0].id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.api[0].id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.api[0].id]
  cdn_frontdoor_rule_set_ids      = [azurerm_cdn_frontdoor_rule_set.edge[0].id]
  patterns_to_match               = ["/v1/*"]
  supported_protocols             = ["Http", "Https"]
  forwarding_protocol             = "HttpsOnly"
  https_redirect_enabled          = true
  link_to_default_domain          = var.custom_domain == ""
  cdn_frontdoor_custom_domain_ids = azurerm_cdn_frontdoor_custom_domain.edge[*].id

  depends_on = [
    azurerm_cdn_frontdoor_rule.origin_auth,
    azurerm_cdn_frontdoor_rule.redirect_root,
    azurerm_cdn_frontdoor_rule.console_headers,
  ]
}

resource "azurerm_cdn_frontdoor_route" "static" {
  count                           = local.edge_enabled ? 1 : 0
  name                            = "static"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.edge[0].id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.api[0].id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.api[0].id]
  cdn_frontdoor_rule_set_ids      = [azurerm_cdn_frontdoor_rule_set.edge[0].id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  forwarding_protocol             = "HttpsOnly"
  https_redirect_enabled          = true
  link_to_default_domain          = var.custom_domain == ""
  cdn_frontdoor_custom_domain_ids = azurerm_cdn_frontdoor_custom_domain.edge[*].id

  cache {
    query_string_caching_behavior = "UseQueryString"
    compression_enabled           = true
    content_types_to_compress     = ["text/javascript", "text/css", "text/html", "application/json"]
  }

  depends_on = [
    azurerm_cdn_frontdoor_rule.origin_auth,
    azurerm_cdn_frontdoor_rule.redirect_root,
    azurerm_cdn_frontdoor_rule.console_headers,
  ]
}

resource "azurerm_cdn_frontdoor_custom_domain_association" "edge" {
  count                          = local.edge_enabled && var.custom_domain != "" ? 1 : 0
  cdn_frontdoor_custom_domain_id = azurerm_cdn_frontdoor_custom_domain.edge[0].id
  cdn_frontdoor_route_ids        = [azurerm_cdn_frontdoor_route.api[0].id, azurerm_cdn_frontdoor_route.static[0].id]
}

resource "azurerm_cdn_frontdoor_firewall_policy" "edge" {
  count                             = local.waf_owned ? 1 : 0
  name                              = local.names.waf_policy
  resource_group_name               = azurerm_resource_group.main.name
  sku_name                          = azurerm_cdn_frontdoor_profile.edge[0].sku_name
  mode                              = "Prevention"
  request_body_check_enabled        = true
  custom_block_response_status_code = 429
  tags                              = local.tags

  custom_rule {
    name                           = "RateLimitPerClient"
    enabled                        = true
    priority                       = 100
    type                           = "RateLimitRule"
    action                         = "Block"
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_requests_per_minute

    match_condition {
      match_variable     = "RequestUri"
      operator           = "Contains"
      negation_condition = false
      match_values       = ["/"]
    }
  }
}

resource "azurerm_cdn_frontdoor_security_policy" "edge" {
  count                    = local.waf_enabled ? 1 : 0
  name                     = "${local.prefix}-waf"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.edge[0].id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = local.waf_owned ? azurerm_cdn_frontdoor_firewall_policy.edge[0].id : var.waf_policy_id

      association {
        patterns_to_match = ["/*"]

        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_endpoint.edge[0].id
        }

        dynamic "domain" {
          for_each = azurerm_cdn_frontdoor_custom_domain.edge
          content {
            cdn_frontdoor_domain_id = domain.value.id
          }
        }
      }
    }
  }
}
