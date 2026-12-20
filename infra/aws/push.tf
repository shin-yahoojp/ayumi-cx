data "aws_iam_policy_document" "push_assume" {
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

resource "aws_iam_role" "push" {
  count = local.has_push_identity ? 1 : 0

  name               = local.names.push_role
  assume_role_policy = data.aws_iam_policy_document.push_assume.json
  tags               = local.tags
}

data "aws_iam_policy_document" "push" {
  count = local.has_push ? 1 : 0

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
    sid       = "WriteOwnLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.push[0].arn}:*"]
  }
}

resource "aws_iam_role_policy" "push" {
  count = local.has_push ? 1 : 0

  name   = "${local.names.push_role}-runtime"
  role   = aws_iam_role.push[0].id
  policy = data.aws_iam_policy_document.push[0].json
}

resource "aws_cloudwatch_log_group" "push" {
  count = local.has_push ? 1 : 0

  name              = local.names.push_log_group
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

data "archive_file" "push" {
  count = local.has_push ? 1 : 0

  type             = "zip"
  source_dir       = var.lambda_push_package_dir
  output_path      = local.push_zip_path
  output_file_mode = "0644"
}

resource "aws_lambda_function" "push" {
  count = local.has_push ? 1 : 0

  function_name = local.names.push_function
  role          = aws_iam_role.push[0].arn
  handler       = local.lambda_handler
  runtime       = local.lambda_runtime
  architectures = ["arm64"]
  memory_size   = local.push_memory_mb
  timeout       = local.push_timeout_seconds

  filename         = data.archive_file.push[0].output_path
  source_code_hash = data.archive_file.push[0].output_base64sha256

  reserved_concurrent_executions = var.push_reserved_concurrency

  environment {
    variables = local.push_worker_environment
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.push[0].name
  }

  tags = local.tags

  depends_on = [aws_iam_role_policy.push]
}

resource "aws_lambda_function_event_invoke_config" "push" {
  count = local.has_push ? 1 : 0

  function_name                = aws_lambda_function.push[0].function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 60
}

data "aws_iam_policy_document" "push_scheduler_assume" {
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

data "aws_iam_policy_document" "push_scheduler" {
  count = local.has_push ? 1 : 0

  statement {
    sid       = "StartThePushWorker"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.push[0].arn]
  }
}

resource "aws_iam_role" "push_scheduler" {
  count = local.has_push ? 1 : 0

  name               = local.names.push_scheduler
  assume_role_policy = data.aws_iam_policy_document.push_scheduler_assume.json
  tags               = local.tags
}

resource "aws_iam_role_policy" "push_scheduler" {
  count = local.has_push ? 1 : 0

  name   = "${local.names.push_scheduler}-invoke"
  role   = aws_iam_role.push_scheduler[0].id
  policy = data.aws_iam_policy_document.push_scheduler[0].json
}

resource "aws_scheduler_schedule" "push" {
  count = local.has_push ? 1 : 0

  name                         = local.names.push_schedule
  schedule_expression          = local.push_schedule
  schedule_expression_timezone = "UTC"
  state                        = "ENABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.push[0].arn
    role_arn = aws_iam_role.push_scheduler[0].arn
    input    = local.push_tick_input

    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }

  depends_on = [aws_iam_role_policy.push_scheduler]
}
