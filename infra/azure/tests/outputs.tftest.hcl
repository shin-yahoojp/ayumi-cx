mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      tenant_id       = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      object_id       = "99999999-8888-7777-6666-555555555555"
      client_id       = "12345678-1234-1234-1234-123456789012"
      subscription_id = "11111111-2222-3333-4444-555555555555"
    }
  }

}
mock_provider "time" {}

override_resource {
  target          = azurerm_cdn_frontdoor_firewall_policy.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/acmedevwaf"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_route.static
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e/routes/static"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_route.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e/routes/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_rule_set.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/ruleSets/ayumi"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_origin.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/originGroups/api/origins/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_origin_group.api
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/originGroups/api"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_profile.edge
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd"
  }
}

override_resource {
  target          = azurerm_container_app_environment.main
  override_during = plan
  values = {
    id             = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.App/managedEnvironments/acme-dev-cae"
    default_domain = "example-env.japaneast.azurecontainerapps.io"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_endpoint.edge
  override_during = plan
  values = {
    id        = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/afdEndpoints/e"
    host_name = "acme-dev-edge-0123abcd-abcdefghijklmnop.z01.azurefd.net"
  }
}

override_resource {
  target          = azurerm_cdn_frontdoor_custom_domain.edge
  override_during = plan
  values = {
    id               = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.Cdn/profiles/acme-dev-fd/customDomains/custom"
    validation_token = "validation-token-value"
  }
}

override_resource {
  target          = azurerm_cosmosdb_account.main
  override_during = plan
  values = {
    id       = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.DocumentDB/databaseAccounts/acme-dev-cosmos-0123abcd"
    endpoint = "https://acme-dev-cosmos-0123abcd.documents.azure.com:443/"
  }
}

override_resource {
  target          = azurerm_container_registry.api
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ContainerRegistry/registries/acmedev0123abcd"
    login_server = "acmedev0123abcd.azurecr.io"
  }
}

override_resource {
  target          = azurerm_key_vault.main
  override_during = plan
  values = {
    id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.KeyVault/vaults/acmedev0123abcd"
  }
}

override_resource {
  target          = azurerm_user_assigned_identity.api
  override_during = plan
  values = {
    id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/acme-dev-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/acme-dev-id"
    principal_id = "77777777-6666-5555-4444-333333333333"
    client_id    = "22222222-6666-5555-4444-333333333333"
    tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
}

variables {
  subscription_id     = "11111111-2222-3333-4444-555555555555"
  env                 = "dev"
  env_kind            = "development"
  project             = "acme"
  admin_email         = "owner@example.com"
  admin_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys         = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  static_dir          = "./tests/fixtures/static"
  api_image_tag       = "build-1"
}


run "outputs_without_edge" {
  command = plan

  assert {
    condition     = output.public_url == "https://acme-dev-api.example-env.japaneast.azurecontainerapps.io"
    error_message = "without an edge the public URL is the default host of the app"
  }

  assert {
    condition     = output.admin_url == "https://acme-dev-api.example-env.japaneast.azurecontainerapps.io/admin/"
    error_message = "admin_url"
  }

  assert {
    condition     = output.snippet_url == "https://acme-dev-api.example-env.japaneast.azurecontainerapps.io/ayumi-1.4.0.js"
    error_message = "snippet_url names the current release of the manifest"
  }

  assert {
    condition     = startswith(output.snippet_integrity, "sha384-B")
    error_message = "snippet_integrity comes from the current release"
  }

  assert {
    condition     = output.client_keys["web"] == "ck_web_0123456789abcdef0123456789abcdef"
    error_message = "client_keys"
  }

  assert {
    condition     = output.database_name == "acme-dev"
    error_message = "database_name"
  }

  assert {
    condition     = output.image_repository == "acmedev0123abcd.azurecr.io/acme-dev-api"
    error_message = "image_repository"
  }

  assert {
    condition     = length(output.dns_records) == 0
    error_message = "no DNS records without a custom domain"
  }

  assert {
    condition     = length(azurerm_key_vault_secret.identity.name) > 0
    error_message = "identity_secret_ref"
  }
}

run "always_billed_and_warnings_without_edge" {
  command = plan

  assert {
    condition     = !anytrue([for item in output.always_billed : strcontains(item, "Front Door")])
    error_message = "no Front Door charge without the edge"
  }

  assert {
    condition     = anytrue([for item in output.always_billed : strcontains(item, "registry")]) && anytrue([for item in output.always_billed : strcontains(item, "uploaded images")])
    error_message = "the registry is billed while idle"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "no throughput ceiling")])
    error_message = "the missing database ceiling must be named (SEC-37)"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "TLS policy of the default Container Apps host")])
    error_message = "default host TLS policy must be named (SEC-41)"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "No edge")]) && anytrue([for item in output.warnings : strcontains(item, "every display of an uploaded image")])
    error_message = "missing edge protections must be named"
  }
}

run "registry_off_removes_its_charge" {
  command = plan

  variables {
    create_registry = false
    api_image       = "other.azurecr.io/ayumi/api:build-2"
  }

  assert {
    condition     = !anytrue([for item in output.always_billed : strcontains(item, "registry")])
    error_message = "no registry charge"
  }

  assert {
    condition     = output.image_repository == ""
    error_message = "no repository without a registry"
  }
}

run "edge_adds_front_door_charge" {
  command = plan

  variables {
    enable_edge = true
  }

  assert {
    condition     = output.public_url == "https://acme-dev-edge-0123abcd-abcdefghijklmnop.z01.azurefd.net"
    error_message = "with an edge the public URL is the edge host"
  }

  assert {
    condition     = anytrue([for item in output.always_billed : strcontains(item, "Front Door Standard")])
    error_message = "Front Door is billed while idle"
  }

  assert {
    condition     = !anytrue([for item in output.always_billed : strcontains(item, "WAF")])
    error_message = "no WAF charge without WAF"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "azurefd.net")])
    error_message = "default edge host TLS policy must be named (SEC-41)"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "no edge rate limit")])
    error_message = "missing rate limit must be named"
  }

  assert {
    condition     = !anytrue([for item in output.warnings : strcontains(item, "No edge")])
    error_message = "edge protections are present"
  }
}

run "waf_adds_its_charge_and_drops_the_warning" {
  command = plan

  variables {
    enable_edge = true
    enable_waf  = true
  }

  assert {
    condition     = anytrue([for item in output.always_billed : strcontains(item, "WAF")])
    error_message = "WAF is billed while idle"
  }

  assert {
    condition     = !anytrue([for item in output.warnings : strcontains(item, "no edge rate limit")])
    error_message = "rate limit present"
  }
}

run "custom_domain_gives_dns_records_and_url" {
  command = plan

  variables {
    enable_edge   = true
    custom_domain = "console.example.com"
  }

  assert {
    condition     = output.public_url == "https://console.example.com"
    error_message = "public URL is the custom domain"
  }

  assert {
    condition     = length(output.dns_records) == 2 && output.dns_records[0].type == "CNAME" && output.dns_records[0].name == "console.example.com" && output.dns_records[1].type == "TXT" && output.dns_records[1].name == "_dnsauth.console.example.com"
    error_message = "dns_records"
  }

  assert {
    condition     = !anytrue([for item in output.warnings : strcontains(item, "azurefd.net")])
    error_message = "custom domain removes the default host TLS warning"
  }

  assert {
    condition     = azurerm_cdn_frontdoor_custom_domain.edge[0].tls[0].minimum_version == "TLS12"
    error_message = "TLS 1.2 minimum on the custom domain"
  }
}

run "disabled_deletion_protection_warns" {
  command = plan

  variables {
    deletion_protection     = false
    admin_allowed_addresses = ["203.0.113.0/24"]
    env_kind                = "production"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "production environment runs without deletion protection")])
    error_message = "production without protection must warn"
  }
}
