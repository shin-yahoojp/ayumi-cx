data "archive_file" "api" {
  type             = "zip"
  source_dir       = var.lambda_package_dir
  output_path      = local.lambda_zip_path
  output_file_mode = "0644"
}

resource "aws_lambda_function" "api" {
  function_name = local.names.function
  role          = aws_iam_role.api.arn
  handler       = local.lambda_handler
  runtime       = local.lambda_runtime
  architectures = ["arm64"]
  memory_size   = var.memory_mb
  timeout       = local.lambda_timeout_seconds

  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256

  reserved_concurrent_executions = var.max_instances

  environment {
    variables = local.api_environment
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.api.name
  }

  tags = local.tags

  depends_on = [
    aws_iam_role_policy.api,
    aws_ssm_parameter.master_secret,
    aws_ssm_parameter.token_secret,
    aws_ssm_parameter.identity_secret,
    aws_ssm_parameter.edge_secret,
    aws_ssm_parameter.bootstrap_admin_password_hash,
    aws_ssm_parameter.recovery_password_hash,
    aws_ssm_parameter.oidc_client_secret,
  ]
}

resource "aws_apigatewayv2_api" "http" {
  name          = local.names.http_api
  protocol_type = "HTTP"
  tags          = local.tags
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_method     = "POST"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "v1" {
  api_id    = aws_apigatewayv2_api.http.id
  route_key = "ANY /v1/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit    = var.api_rate_limit
    throttling_burst_limit   = var.api_burst_limit
    detailed_metrics_enabled = false
  }

  tags = local.tags

  depends_on = [aws_apigatewayv2_route.v1]
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowInvokeFromHttpApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*/v1/*"
}
