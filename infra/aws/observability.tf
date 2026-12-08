resource "aws_cloudwatch_log_group" "api" {
  name              = local.names.log_group
  retention_in_days = var.log_retention_days
  tags              = local.tags
}
