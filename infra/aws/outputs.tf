locals {
  always_billed = concat(
    [
      "aws_dynamodb_table.data (${local.names.table}): stored data and the continuous backup are billed by size while idle",
      "aws_s3_bucket.static (${local.names.bucket}): stored files and retained earlier versions are billed by size while idle",
      "aws_s3_bucket.uploads (${local.names.uploads_bucket}): stored uploaded images are billed by size while idle",
      "aws_cloudwatch_log_group.api (${local.names.log_group}): stored log data is billed by size until it expires",
    ],
    local.has_export ? ["aws_s3_bucket.export (${local.export_bucket_name}): exported files are billed by size until they expire after ${var.export_retention_days} days, and the table keeps the copies of the last three days"] : [],
    local.waf_owned ? ["aws_wafv2_web_acl.edge (${local.names.web_acl}): the web ACL and its rule carry a fixed charge while idle, and every request is inspected"] : [],
  )

  warnings = concat(
    [
      "SEC-44: the state holds the edge secret and must be handled as a secret; keep the state of a production environment in an encrypted remote backend.",
      "SEC-41: the TLS policy of the API's default execute-api host name is decided by the provider; direct requests that did not pass the edge are rejected by the API (SEC-40) but still count against the stage throttle.",
      "SEC-37: the stage throttle (${var.api_rate_limit} requests per second, burst ${var.api_burst_limit}) is shared by all clients; the table reads at most ${var.max_read_request_units} and writes at most ${var.max_write_request_units} request units per second.",
      "Edge secret rotation: raise secret_versions.edge by exactly one per apply; the API already accepts the next secret, so traffic continues.",
    ],
    local.has_custom_domain ? [] : [
      "SEC-41: without custom_domain the viewer-facing TLS policy is decided by the default CloudFront host name and is not under the module's control; an environment of the kind production requires custom_domain.",
    ],
    local.waf_enabled ? [] : [
      "SEC-37: no web ACL is attached (enable_waf), so nothing limits a single client at the edge; the limiters inside the function only bound a client loosely because every function instance keeps its own state.",
    ],
    var.waf_policy_id == "" ? [] : [
      "SEC-49: the web ACL in waf_policy_id is managed outside this module; the limit per client depends on its rules, and waf_requests_per_minute is not used.",
    ],
    var.max_instances == null ? [
      "SEC-37: max_instances is unset, so the function's concurrency is bounded only by the account's limit; the stage throttle still caps the request rate.",
    ] : [],
    length(var.admin_allowed_addresses) > 0 ? [] : [
      "SEC-26: admin_allowed_addresses is empty, so the admin API, sign-in included, accepts requests from every address; list the networks the console is used from to restrict it.",
    ],
    var.deletion_protection ? [] : [
      "deletion_protection is false: the table can be deleted and the static bucket is emptied on destroy.",
    ],
    var.identity_verification == "unverified" ? [
      "identity_verification is unverified: identity claims from the clients are accepted without a proof.",
    ] : [],
    var.mfa == "optional" ? ["mfa is optional: operators may sign in without a second factor."] : [],
    var.publish_approval == "off" ? ["publish_approval is off: one operator can publish without review."] : [],
    local.has_push_identity && !local.has_push ? [
      "Push notifications stay off: push_fcm_project_id is set without push_wif_audience, so only the push worker's role (push_worker_identity) exists. Admit it through a workload identity provider and let it use a service account without a key that holds the send role on the Firebase project (README), then set push_wif_audience and push_wif_service_account and apply again.",
    ] : [],
    local.has_push ? [
      "PRIV-01: push notifications are on; the push worker sends device tokens, notification texts, open tokens and links to fcm.googleapis.com and exchanges its role's identity at sts.googleapis.com${var.push_wif_service_account == "" ? "" : " and iamcredentials.googleapis.com"}.",
      "SEC-86: the push worker examines at most ${var.push_daily_limit} devices per day (push_daily_limit); every device examined is a read of the table.",
    ] : [],
    local.has_push && var.push_wif_service_account == "" ? [
      "SEC-83: push_wif_service_account is empty, so the push worker sends the federated token to FCM, which refuses it. Create a service account without a key, grant it the send role and let push_google_member use it (README), then set push_wif_service_account and apply again.",
    ] : [],
    local.has_export ? [
      "PRIV-16: the exported files are personal data under a pseudonym; whoever can read ${local.export_bucket_name} can follow one person across the files. Grant read access only to the people and roles that analyse the data.",
      "PRIV-07: an exported file stays up to ${var.export_retention_days} days (export_retention_days) plus the delay of the lifecycle rule; erasing a profile does not rewrite a file already written, it adds an erasure record under v1/erasures/.",
      "SEC-87: the export worker writes to the bucket of this account only and reads no secret; its read rate on the table is ${local.export_read_bytes_per_second} bytes per second, a quarter of max_read_request_units.",
    ] : [],
    ["A billing budget alert on the account is recommended; the ceilings above bound the request rate, not the monthly total."],
  )
}

output "public_url" {
  description = "Origin that serves the environment; the custom domain when set, otherwise the CloudFront host name."
  value       = local.public_url
}

output "admin_url" {
  description = "Address of the admin console."
  value       = "${local.public_url}/admin/"
}

output "snippet_url" {
  description = "Address of the current versioned web client file."
  value       = "${local.public_url}/${local.snippet_file}"

  precondition {
    condition     = local.manifest_current != null && local.snippet_file != ""
    error_message = "ayumi-manifest.json in static_dir must list the current version, with its file name, under files."
  }

  precondition {
    condition     = startswith(local.snippet_integrity, "sha384-")
    error_message = "The integrity value in ayumi-manifest.json must start with sha384-."
  }
}

output "snippet_integrity" {
  description = "Subresource Integrity value of the current versioned web client file."
  value       = local.snippet_integrity
}

output "client_keys" {
  description = "Client keys per platform."
  value       = var.client_keys
}

output "database_name" {
  description = "Name of the DynamoDB table."
  value       = aws_dynamodb_table.data.name
}

output "identity_secret_ref" {
  description = "ARN of the SSM parameter the application backend reads the identity secret from."
  value       = aws_ssm_parameter.identity_secret.arn
}

output "dns_records" {
  description = "Records to create when custom_domain is set. Use an alias record where the zone apex cannot hold a CNAME."
  value = local.has_custom_domain ? [
    {
      name  = var.custom_domain
      type  = "CNAME"
      value = aws_cloudfront_distribution.edge.domain_name
    },
  ] : []
}

output "always_billed" {
  description = "Resources of this environment that are charged while idle."
  value       = local.always_billed
}

output "warnings" {
  description = "What has no ceiling, what the module cannot control and what is switched off."
  value       = local.warnings
}

output "distribution_id" {
  description = "Identifier of the CloudFront distribution."
  value       = aws_cloudfront_distribution.edge.id
}

output "uploaded_image_store" {
  description = "Name of the private bucket that holds the uploaded images."
  value       = aws_s3_bucket.uploads.id
}

output "static_bucket" {
  description = "Name of the private bucket that holds the static files."
  value       = aws_s3_bucket.static.id
}

output "api_function_name" {
  description = "Name of the API function."
  value       = aws_lambda_function.api.function_name
}

output "push_worker_identity" {
  description = "ARN of the push worker's role, which the workload identity provider on the Firebase side admits; empty without push."
  value       = local.has_push_identity ? aws_iam_role.push[0].arn : ""
}

output "push_google_member" {
  description = "Federated IAM member to grant roles/iam.workloadIdentityUser on the service account to impersonate; <project-number> and <pool> stay to be filled while push_wif_audience is empty. Empty without push."
  value       = local.has_push_identity ? local.push_google_member : ""
}

output "export_store" {
  description = "Name of the private bucket that holds the exported analytics files; empty without enable_export."
  value       = local.has_export ? aws_s3_bucket.export[0].id : ""
}
