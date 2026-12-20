locals {
  has_export = var.enable_export

  export_name            = "${local.name_prefix}-export"
  export_bucket_name     = "${local.name_prefix}-export-${local.name_suffix}"
  export_scheduler_name  = "${local.export_name}-tick"
  export_log_group       = "/aws/lambda/${local.export_name}"
  export_zip_path        = "${path.module}/.build/export.zip"
  export_timeout_seconds = 300
  export_memory_mb       = 512
  export_schedule        = "cron(15 * * * ? *)"
  export_tick_input      = jsonencode({ ayumi = "export-tick" })

  # A quarter of the table's read ceiling is left to the worker, in 4 KiB units, within the bounds the worker accepts.
  export_read_bytes_per_second = min(floor(var.max_read_request_units / 4), 24414) * 4096

  export_api_environment = local.has_export ? {
    AYUMI_EXPORT                = "on"
    AYUMI_EXPORT_RETENTION_DAYS = tostring(var.export_retention_days)
  } : {}

  export_worker_environment = {
    AYUMI_CLOUD                        = "aws"
    AYUMI_REGION                       = var.region
    AYUMI_STORAGE                      = "dynamodb"
    AYUMI_DYNAMODB_TABLE               = local.names.table
    AYUMI_EVENT_RETENTION_DAYS         = tostring(var.event_retention_days)
    AYUMI_EXPORT                       = "on"
    AYUMI_EXPORT_STORAGE               = "s3"
    AYUMI_EXPORT_S3_BUCKET             = local.export_bucket_name
    AYUMI_EXPORT_READ_BYTES_PER_SECOND = tostring(local.export_read_bytes_per_second)
  }
}

resource "aws_s3_bucket" "export" {
  count = local.has_export ? 1 : 0

  bucket        = local.export_bucket_name
  force_destroy = true
  tags          = local.tags
}

resource "aws_s3_bucket_ownership_controls" "export" {
  count = local.has_export ? 1 : 0

  bucket = aws_s3_bucket.export[0].id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "export" {
  count = local.has_export ? 1 : 0

  bucket = aws_s3_bucket.export[0].id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "export" {
  count = local.has_export ? 1 : 0

  bucket = aws_s3_bucket.export[0].id

  rule {
    bucket_key_enabled = true

    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "export" {
  count = local.has_export ? 1 : 0

  bucket = aws_s3_bucket.export[0].id

  rule {
    id     = "expire-exported-files"
    status = "Enabled"

    filter {
      prefix = "v1/"
    }

    expiration {
      days = var.export_retention_days
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

data "aws_iam_policy_document" "export_bucket" {
  count = local.has_export ? 1 : 0

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.export[0].arn, "${aws_s3_bucket.export[0].arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  statement {
    sid       = "DenyOldTls"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.export[0].arn, "${aws_s3_bucket.export[0].arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "NumericLessThan"
      variable = "s3:TlsVersion"
      values   = ["1.2"]
    }
  }
}

resource "aws_s3_bucket_policy" "export" {
  count = local.has_export ? 1 : 0

  bucket = aws_s3_bucket.export[0].id
  policy = data.aws_iam_policy_document.export_bucket[0].json

  depends_on = [aws_s3_bucket_public_access_block.export]
}

data "aws_iam_policy_document" "export_assume" {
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

resource "aws_iam_role" "export" {
  count = local.has_export ? 1 : 0

  name               = local.export_name
  assume_role_policy = data.aws_iam_policy_document.export_assume.json
  tags               = local.tags
}

data "aws_iam_policy_document" "export" {
  count = local.has_export ? 1 : 0

  statement {
    sid    = "ReadAndWriteTheExportPartitions"
    effect = "Allow"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:Query",
    ]
    resources = [aws_dynamodb_table.data.arn]

    condition {
      test     = "ForAllValues:StringLike"
      variable = "dynamodb:LeadingKeys"
      values   = ["EXPORT#*", "EXPORT_ERASED", "EXPORT_STATE"]
    }
  }

  statement {
    sid       = "WriteExportedFilesInThisAccount"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.export[0].arn}/v1/*"]

    condition {
      test     = "StringEquals"
      variable = "s3:ResourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }

  statement {
    sid       = "WriteOwnLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.export[0].arn}:*"]
  }
}

resource "aws_iam_role_policy" "export" {
  count = local.has_export ? 1 : 0

  name   = "${local.export_name}-runtime"
  role   = aws_iam_role.export[0].id
  policy = data.aws_iam_policy_document.export[0].json
}

resource "aws_cloudwatch_log_group" "export" {
  count = local.has_export ? 1 : 0

  name              = local.export_log_group
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

data "archive_file" "export" {
  count = local.has_export ? 1 : 0

  type             = "zip"
  source_dir       = var.lambda_export_package_dir
  output_path      = local.export_zip_path
  output_file_mode = "0644"
}

resource "aws_lambda_function" "export" {
  count = local.has_export ? 1 : 0

  function_name = local.export_name
  role          = aws_iam_role.export[0].arn
  handler       = local.lambda_handler
  runtime       = local.lambda_runtime
  architectures = ["arm64"]
  memory_size   = local.export_memory_mb
  timeout       = local.export_timeout_seconds

  filename         = data.archive_file.export[0].output_path
  source_code_hash = data.archive_file.export[0].output_base64sha256

  reserved_concurrent_executions = var.export_reserved_concurrency

  environment {
    variables = local.export_worker_environment
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.export[0].name
  }

  tags = local.tags

  depends_on = [aws_iam_role_policy.export]
}

resource "aws_lambda_function_event_invoke_config" "export" {
  count = local.has_export ? 1 : 0

  function_name                = aws_lambda_function.export[0].function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 60
}

data "aws_iam_policy_document" "export_scheduler_assume" {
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

data "aws_iam_policy_document" "export_scheduler" {
  count = local.has_export ? 1 : 0

  statement {
    sid       = "StartTheExportWorker"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.export[0].arn]
  }
}

resource "aws_iam_role" "export_scheduler" {
  count = local.has_export ? 1 : 0

  name               = local.export_scheduler_name
  assume_role_policy = data.aws_iam_policy_document.export_scheduler_assume.json
  tags               = local.tags
}

resource "aws_iam_role_policy" "export_scheduler" {
  count = local.has_export ? 1 : 0

  name   = "${local.export_scheduler_name}-invoke"
  role   = aws_iam_role.export_scheduler[0].id
  policy = data.aws_iam_policy_document.export_scheduler[0].json
}

resource "aws_scheduler_schedule" "export" {
  count = local.has_export ? 1 : 0

  name                         = local.export_name
  schedule_expression          = local.export_schedule
  schedule_expression_timezone = "UTC"
  state                        = "ENABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.export[0].arn
    role_arn = aws_iam_role.export_scheduler[0].arn
    input    = local.export_tick_input

    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }

  depends_on = [aws_iam_role_policy.export_scheduler]
}
