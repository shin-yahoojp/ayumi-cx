resource "aws_dynamodb_table" "data" {
  name         = local.names.table
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  deletion_protection_enabled = var.deletion_protection

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }

  on_demand_throughput {
    max_read_request_units  = var.max_read_request_units
    max_write_request_units = var.max_write_request_units
  }

  tags = local.tags

  # Destroy removes dependents first, so the master secret is deleted only after this table; a protected table never loses its key.
  depends_on = [aws_ssm_parameter.master_secret]
}
