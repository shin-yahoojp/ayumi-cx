mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }

  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}

mock_provider "aws" {
  alias = "global"
}

mock_provider "archive" {}

override_resource {
  target          = aws_cloudfront_distribution.edge
  override_during = plan
  values = {
    id          = "E2EXAMPLE0001"
    arn         = "arn:aws:cloudfront::123456789012:distribution/E2EXAMPLE0001"
    domain_name = "d111111abcdef8.cloudfront.net"
  }
}

override_resource {
  target          = aws_apigatewayv2_api.http
  override_during = plan
  values = {
    id            = "abc123xyz"
    api_endpoint  = "https://abc123xyz.execute-api.ap-northeast-1.amazonaws.com"
    execution_arn = "arn:aws:execute-api:ap-northeast-1:123456789012:abc123xyz"
  }
}

override_resource {
  target          = aws_s3_bucket.static
  override_during = plan
  values = {
    id                          = "ayumi-prod-static-c22c1e67"
    arn                         = "arn:aws:s3:::ayumi-prod-static-c22c1e67"
    bucket_regional_domain_name = "ayumi-prod-static-c22c1e67.s3.ap-northeast-1.amazonaws.com"
  }
}

override_resource {
  target          = aws_s3_bucket.uploads
  override_during = plan
  values = {
    id                          = "ayumi-prod-uploads-c22c1e67"
    arn                         = "arn:aws:s3:::ayumi-prod-uploads-c22c1e67"
    bucket_regional_domain_name = "ayumi-prod-uploads-c22c1e67.s3.ap-northeast-1.amazonaws.com"
  }
}

override_resource {
  target          = aws_dynamodb_table.data
  override_during = plan
  values = {
    arn = "arn:aws:dynamodb:ap-northeast-1:123456789012:table/ayumi-prod-data"
  }
}

override_resource {
  target          = aws_cloudwatch_log_group.api
  override_during = plan
  values = {
    arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-api"
  }
}

override_resource {
  target          = aws_iam_role.api
  override_during = plan
  values = {
    id  = "ayumi-prod-api"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-api"
  }
}

override_resource {
  target          = aws_lambda_function.api
  override_during = plan
  values = {
    arn        = "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-api"
    invoke_arn = "arn:aws:apigateway:ap-northeast-1:lambda:path/2015-03-31/functions/arn/invocations"
  }
}

override_resource {
  target          = aws_ssm_parameter.master_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/master-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.token_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/token-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.identity_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.edge_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/edge-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.bootstrap_admin_password_hash[0]
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/bootstrap-admin-password-hash"
  }
}

override_resource {
  target          = aws_ssm_parameter.recovery_password_hash[0]
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/recovery-password-hash"
  }
}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  project                 = "ayumi"
  region                  = "ap-northeast-1"

  custom_domain       = "ayumi.example.com"
  acm_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-2222-3333-4444-555555555555"

  admin_email          = "owner@example.com"
  recovery_owner_email = "recovery@example.com"

  allowed_origins = ["https://www.example.com"]
  client_keys = {
    web = "ck_web_0123456789abcdef0123456789abcdef"
    ios = "ck_ios_0123456789abcdef0123456789abcdef"
  }

  static_dir         = "tests/fixtures/static"
  lambda_package_dir = "tests/fixtures/lambda"
}

run "names_follow_the_convention" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_lambda_function.email) == 0 && length(local.email_env) == 0
    error_message = "Email delivery defaults to disabled."
  }

  assert {
    condition     = local.name_suffix == "c22c1e67"
    error_message = "The suffix is the first 8 hex characters of SHA-256 of account/project/env."
  }

  assert {
    condition     = aws_s3_bucket.static.bucket == "ayumi-prod-static-c22c1e67" && aws_s3_bucket.uploads.bucket == "ayumi-prod-uploads-c22c1e67"
    error_message = "The globally unique bucket names carry the hashed suffix."
  }

  assert {
    condition     = output.uploaded_image_store == "ayumi-prod-uploads-c22c1e67"
    error_message = "The output names the bucket of the uploaded images."
  }

  assert {
    condition     = aws_dynamodb_table.data.name == "ayumi-prod-data"
    error_message = "The table is named project-env-purpose."
  }

  assert {
    condition     = aws_lambda_function.api.function_name == "ayumi-prod-api" && aws_iam_role.api.name == "ayumi-prod-api"
    error_message = "The function and its role are named project-env-purpose."
  }

  assert {
    condition     = aws_cloudwatch_log_group.api.name == "/aws/lambda/ayumi-prod-api"
    error_message = "The log group follows the function name."
  }

  assert {
    condition     = aws_ssm_parameter.master_secret.name == "/ayumi/prod/master-secret"
    error_message = "Secrets live under /project/env."
  }
}

run "names_change_with_project_and_env" {
  command = plan

  variables {
    env                    = "stg"
    env_kind               = "staging"
    project                = "acme"
    custom_domain          = ""
    acm_certificate_arn    = ""
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = local.name_suffix == substr(sha256("123456789012/acme/stg"), 0, 8)
    error_message = "The suffix depends on account, project and env."
  }

  assert {
    condition     = aws_dynamodb_table.data.name == "acme-stg-data" && aws_s3_bucket.static.bucket == "acme-stg-static-${local.name_suffix}"
    error_message = "Names follow project and env."
  }
}

run "tags_are_on_every_taggable_resource" {
  command = plan

  variables {
    labels                 = { owner = "platform" }
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = alltrue([
      for tags in [
        aws_s3_bucket.static.tags,
        aws_s3_bucket.uploads.tags,
        aws_dynamodb_table.data.tags,
        aws_lambda_function.api.tags,
        aws_cloudwatch_log_group.api.tags,
        aws_iam_role.api.tags,
        aws_apigatewayv2_api.http.tags,
        aws_apigatewayv2_stage.default.tags,
        aws_cloudfront_distribution.edge.tags,
        aws_ssm_parameter.master_secret.tags,
        aws_ssm_parameter.token_secret.tags,
        aws_ssm_parameter.identity_secret.tags,
        aws_ssm_parameter.edge_secret.tags,
      ] : tags["Project"] == "ayumi" && tags["Environment"] == "prod" && tags["EnvKind"] == "production" && tags["owner"] == "platform"
    ])
    error_message = "Every taggable resource carries the project tags and the operator's labels."
  }
}

run "every_output_exists" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = output.public_url == "https://ayumi.example.com" && output.admin_url == "https://ayumi.example.com/admin/"
    error_message = "The public and admin URLs follow the custom domain."
  }

  assert {
    condition     = output.snippet_url == "https://ayumi.example.com/ayumi-1.0.0.js"
    error_message = "The snippet URL is the current versioned file of the manifest."
  }

  assert {
    condition     = startswith(output.snippet_integrity, "sha384-")
    error_message = "The integrity value comes from the manifest."
  }

  assert {
    condition     = output.client_keys["web"] == "ck_web_0123456789abcdef0123456789abcdef"
    error_message = "Client keys are echoed."
  }

  assert {
    condition     = output.database_name == "ayumi-prod-data"
    error_message = "database_name is the table name."
  }

  assert {
    condition     = output.identity_secret_ref == "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret"
    error_message = "identity_secret_ref points to the identity secret parameter."
  }

  assert {
    condition     = length(output.dns_records) == 1 && output.dns_records[0].name == "ayumi.example.com" && output.dns_records[0].type == "CNAME" && output.dns_records[0].value == "d111111abcdef8.cloudfront.net"
    error_message = "A custom domain yields one CNAME record to the distribution."
  }

  assert {
    condition     = length(output.always_billed) >= 1 && length(output.warnings) >= 1
    error_message = "always_billed and warnings are filled."
  }
}

run "no_custom_domain_uses_the_edge_host_and_no_dns_records" {
  command = plan

  variables {
    env_kind             = "development"
    custom_domain        = ""
    acm_certificate_arn  = ""
    admin_email          = ""
    recovery_owner_email = ""
  }

  assert {
    condition     = output.public_url == "https://d111111abcdef8.cloudfront.net"
    error_message = "Without a custom domain the edge host name is the public URL."
  }

  assert {
    condition     = length(output.dns_records) == 0
    error_message = "No DNS records without a custom domain."
  }
}

run "unknown_current_version_in_the_manifest_fails" {
  command = plan

  variables {
    static_dir             = "tests/fixtures/bad-manifest"
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  expect_failures = [output.snippet_url]
}

run "subscriber_email_worker" {
  command = plan
  variables {
    lambda_email_package_dir = "tests/fixtures/lambda"
    admin_password_hash      = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash   = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    email_delivery = {
      from          = "hello@example.org"
      monthly_limit = 17
      identity      = "example.org"
    }
  }
  assert {
    condition     = length(aws_lambda_function.email) == 1 && local.email_env.AYUMI_EMAIL_FROM == "hello@example.org" && local.email_env.AYUMI_EMAIL_MONTHLY_LIMIT == "17"
    error_message = "The enabled worker shares the verified sender and explicit limit with the API."
  }
}
