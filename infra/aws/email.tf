locals {
  has_email = var.email_delivery != null
  email_env = local.has_email ? {
    AYUMI_EMAIL_FROM          = var.email_delivery.from
    AYUMI_EMAIL_MONTHLY_LIMIT = tostring(var.email_delivery.monthly_limit)

  } : {}
}

locals {
  email_name           = "${local.name_prefix}-email"
  email_scheduler_name = "${local.email_name}-tick"
  email_log_group      = "/aws/lambda/${local.email_name}"
  email_schedule       = try(var.email_delivery.interval_minutes, 5) == 1 ? "rate(1 minute)" : "rate(${try(var.email_delivery.interval_minutes, 5)} minutes)"
  lambda_email_timeout = 300
  lambda_email_memory  = 512
}

data "aws_iam_policy_document" "email_assume" {
  statement {
    sid     = "LambdaAssumesRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "email" {
  count = local.has_email ? 1 : 0

  name               = local.email_name
  assume_role_policy = data.aws_iam_policy_document.email_assume.json
  tags               = local.tags
}

data "aws_iam_policy_document" "email" {
  count = local.has_email ? 1 : 0

  statement {
    sid    = "ReadAndWriteTheTable"
    effect = "Allow"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:BatchWriteItem",
      "dynamodb:ConditionCheckItem",
      "dynamodb:Query",
    ]
    resources = [aws_dynamodb_table.data.arn]
  }

  statement {
    sid       = "ReadOwnSecrets"
    effect    = "Allow"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = local.secret_parameter_arns
  }

  statement {
    sid       = "ReadOwnSecretPath"
    effect    = "Allow"
    actions   = ["ssm:GetParametersByPath"]
    resources = ["arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${local.secrets_prefix}"]
  }

  statement {
    sid       = "SendFromVerifiedIdentity"
    actions   = ["ses:SendEmail"]
    resources = ["arn:aws:ses:${var.region}:${data.aws_caller_identity.current.account_id}:identity/${var.email_delivery.identity}"]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [var.email_delivery.from]
    }
  }

  statement {
    sid       = "WriteOwnLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.email[0].arn}:*"]
  }
}

resource "aws_iam_role_policy" "email" {
  count = local.has_email ? 1 : 0

  name   = "${local.email_name}-runtime"
  role   = aws_iam_role.email[0].id
  policy = data.aws_iam_policy_document.email[0].json
}

resource "aws_cloudwatch_log_group" "email" {
  count = local.has_email ? 1 : 0

  name              = local.email_log_group
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

data "archive_file" "email" {
  count = local.has_email ? 1 : 0

  type             = "zip"
  source_dir       = var.lambda_email_package_dir
  output_path      = "${path.module}/.build/email.zip"
  output_file_mode = "0644"
}

resource "aws_lambda_function" "email" {
  count = local.has_email ? 1 : 0

  function_name = local.email_name
  role          = aws_iam_role.email[0].arn
  handler       = local.lambda_handler
  runtime       = local.lambda_runtime
  architectures = ["arm64"]
  memory_size   = local.lambda_email_memory
  timeout       = local.lambda_email_timeout

  filename         = data.archive_file.email[0].output_path
  source_code_hash = data.archive_file.email[0].output_base64sha256

  reserved_concurrent_executions = 1

  environment {
    variables = local.api_environment
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.email[0].name
  }

  tags = local.tags

  depends_on = [aws_iam_role_policy.email]
}

resource "aws_lambda_function_event_invoke_config" "email" {
  count = local.has_email ? 1 : 0

  function_name                = aws_lambda_function.email[0].function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 60
}

data "aws_iam_policy_document" "email_scheduler_assume" {
  statement {
    sid     = "SchedulerAssumesRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

data "aws_iam_policy_document" "email_scheduler" {
  count = local.has_email ? 1 : 0

  statement {
    sid       = "StartTheEmailWorker"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.email[0].arn]
  }
}

resource "aws_iam_role" "email_scheduler" {
  count = local.has_email ? 1 : 0

  name               = local.email_scheduler_name
  assume_role_policy = data.aws_iam_policy_document.email_scheduler_assume.json
  tags               = local.tags
}

resource "aws_iam_role_policy" "email_scheduler" {
  count = local.has_email ? 1 : 0

  name   = "${local.email_scheduler_name}-invoke"
  role   = aws_iam_role.email_scheduler[0].id
  policy = data.aws_iam_policy_document.email_scheduler[0].json
}

resource "aws_scheduler_schedule" "email" {
  count = local.has_email ? 1 : 0

  name                         = local.email_name
  schedule_expression          = local.email_schedule
  schedule_expression_timezone = "UTC"
  state                        = "ENABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.email[0].arn
    role_arn = aws_iam_role.email_scheduler[0].arn
    input    = "{}"

    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }

  depends_on = [aws_iam_role_policy.email_scheduler]
}
