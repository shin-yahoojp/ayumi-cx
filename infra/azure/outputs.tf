output "public_url" {
  description = "Public origin of the environment (AYUMI_PUBLIC_URL)."
  value       = local.public_url
}

output "admin_url" {
  description = "Address of the admin console."
  value       = "${local.public_url}/admin/"
}

output "snippet_url" {
  description = "Versioned web client file named by the release manifest."
  value       = "${local.public_url}/${local.manifest_file.file}"
}

output "snippet_integrity" {
  description = "Subresource Integrity value of snippet_url."
  value       = local.manifest_file.integrity
}

output "client_keys" {
  description = "Client keys per platform. They identify the environment and are not secrets."
  value       = var.client_keys
}

output "database_name" {
  description = "Name of the Cosmos DB database."
  value       = azurerm_cosmosdb_sql_database.main.name
}

output "identity_secret_ref" {
  description = "Key Vault secret that holds the identity secret, for the application's backend."
  value       = azurerm_key_vault_secret.identity.versionless_id
}

output "dns_records" {
  description = "Records to create at the DNS provider when custom_domain is set."
  value = var.custom_domain == "" ? [] : [
    {
      name  = var.custom_domain
      type  = "CNAME"
      value = azurerm_cdn_frontdoor_endpoint.edge[0].host_name
    },
    {
      name  = "_dnsauth.${var.custom_domain}"
      type  = "TXT"
      value = azurerm_cdn_frontdoor_custom_domain.edge[0].validation_token
    },
  ]
}

output "image_repository" {
  description = "Repository to push the API image to: <image_repository>:<tag>. Empty when create_registry is false."
  value       = local.image_repository_name
}

output "uploaded_image_store" {
  description = "Storage account and container that hold the uploaded images (<account>/<container>)."
  value       = "${azurerm_storage_account.uploads.name}/${azurerm_storage_container.uploads.name}"
}

output "always_billed" {
  description = "Resources of this environment that are charged while idle."
  value = compact([
    "Cosmos DB: stored data and the continuous backup are billed per gigabyte while idle.",
    "Log Analytics workspace: ingested and retained logs are billed.",
    "Key Vault: secret operations are billed.",
    "Storage account ${local.names.uploads_account}: stored uploaded images are billed by size while idle.",
    local.has_export ? "Storage container export in ${local.names.uploads_account}: exported files are billed by size until they expire after ${var.export_retention_days} days, and Cosmos DB keeps the copies of the last three days." : "",
    var.create_registry ? "Container registry (Basic): a daily charge for the registry." : "",
    local.edge_enabled ? "Front Door Standard profile: a fixed base charge for the profile, plus transfer and requests." : "",
    local.waf_owned ? "Front Door WAF policy: a fixed charge for the policy and for its custom rules." : "",
  ])
}

output "warnings" {
  description = "What has no ceiling, what is not protected, and what the provider decides."
  value = compact([
    "Cosmos DB serverless has no throughput ceiling that an operator can set (SEC-37). Database spend is bounded only through max_instances times the request concurrency of one replica and the per-request storage budget. Create a billing budget alert on subscription or resource group ${azurerm_resource_group.main.name}.",
    "The concurrency of ${var.max_request_concurrency} requests per replica (max_request_concurrency) is the threshold at which Container Apps starts another replica, not a hard limit per replica. The hard limit is max_instances = ${var.max_instances}.",
    "Log Analytics ingestion has no ceiling configured by this module; log volume grows with traffic.",
    "Container Apps cannot mount the root file system read-only (SEC-65): the image runs as a non-root user, but the platform setting is not available.",
    "Key Vault and Cosmos DB keep public endpoints; access is limited by Entra ID roles only, because Container Apps without a virtual network has no fixed egress address.",
    var.custom_domain == "" && local.edge_enabled ? "The TLS policy of the Front Door default host name (azurefd.net) is decided by Azure, not by this module (SEC-41). Set custom_domain to control it." : "",
    !local.edge_enabled ? "The TLS policy of the default Container Apps host name is decided by Azure, not by this module (SEC-41)." : "",
    !local.edge_enabled ? "No edge: there is no web application firewall or edge rate limit (SEC-49), and the client address is taken from X-Forwarded-For with one trusted hop." : "",
    !local.edge_enabled ? "No edge: every display of an uploaded image is a request to the container app." : "",
    local.edge_enabled ? "The Container Apps host name stays reachable; the API refuses requests without the edge secret (403 edge_required) except GET /v1/health." : "",
    local.edge_enabled && !local.waf_enabled ? "enable_waf is false: no edge rate limit is applied (SEC-49)." : "",
    var.waf_policy_id != "" ? "SEC-49: the firewall policy in waf_policy_id is managed outside this module; the limit per client depends on its rules, and waf_requests_per_minute is not used." : "",
    local.edge_enabled ? "Front Door access logs are not enabled by this module because they would record client addresses (SEC-47)." : "",
    length(var.admin_allowed_addresses) > 0 ? "" : "SEC-26: admin_allowed_addresses is empty, so the admin API, sign-in included, accepts requests from every address; list the networks the console is used from to restrict it.",
    !var.deletion_protection ? "deletion_protection is false: the data resource group and key vault have no delete lock and the vault has no purge protection; terraform destroy deletes the database and the uploaded images." : "",
    !var.deletion_protection && var.env_kind == "production" ? "A production environment runs without deletion protection." : "",
    local.has_push_identity && !local.has_push ? "Push notifications stay off: push_fcm_project_id is set without push_wif_audience, so only the push worker's managed identity (push_worker_identity) exists. Create the Entra application, the workload identity provider and a service account without a key that holds the send role on the Firebase project (README), then set push_wif_audience, push_azure_token_audience and push_wif_service_account and apply again." : "",
    local.has_push ? "PRIV-01: push notifications are on; the push job sends device tokens, notification texts, open tokens and links to fcm.googleapis.com and exchanges its managed identity's token at sts.googleapis.com${var.push_wif_service_account == "" ? "" : " and iamcredentials.googleapis.com"}." : "",
    local.has_push && var.push_wif_service_account == "" ? "SEC-83: push_wif_service_account is empty, so the push job sends the federated token to FCM, which refuses it. Create a service account without a key, grant it the send role and let push_google_member use it (README), then set push_wif_service_account and apply again." : "",
    local.has_export ? "PRIV-16: the exported files are personal data under a pseudonym; whoever can read the container export of ${local.names.uploads_account} can follow one person across the files. Grant read access only to the people and roles that analyse the data." : "",
    local.has_export ? "PRIV-07: an exported file stays up to ${var.export_retention_days} days (export_retention_days) plus the delay of the lifecycle policy; erasing a profile does not rewrite a file already written, it adds an erasure record under v1/erasures/." : "",
    local.has_export ? "SEC-87: the export job reads no secret and may only write blobs of the container export; on Cosmos DB it holds the data role of the other workers, because the database cannot restrict access by partition." : "",
    local.has_export ? "SEC-37: Cosmos DB serverless has no ceiling that the operator sets; the export job reads at most ${local.export_read_bytes_per_second} bytes of documents per second." : "",
    local.has_push ? "SEC-86: the push job examines at most ${var.push_daily_limit} devices per day (push_daily_limit); every device examined is billed in Cosmos DB request units." : "",
  ])
}

output "push_worker_identity" {
  description = "Principal (object) id and client id of the push worker's managed identity, which the workload identity provider on the Firebase side admits; null without push."
  value = local.has_push_identity ? {
    principal_id = azurerm_user_assigned_identity.push[0].principal_id
    client_id    = azurerm_user_assigned_identity.push[0].client_id
  } : null
}

output "push_google_member" {
  description = "Federated IAM member to grant roles/iam.workloadIdentityUser on the service account to impersonate; <project-number> and <pool> stay to be filled while push_wif_audience is empty. Empty without push."
  value       = local.has_push_identity ? "principal://iam.googleapis.com/projects/${local.push_project_number}/locations/global/workloadIdentityPools/${local.push_pool}/subject/${azurerm_user_assigned_identity.push[0].principal_id}" : ""
}

output "export_store" {
  description = "Address of the private container that holds the exported analytics files; empty without enable_export."
  value       = local.has_export ? "${azurerm_storage_account.uploads.primary_blob_endpoint}${azurerm_storage_container.export[0].name}" : ""
}
