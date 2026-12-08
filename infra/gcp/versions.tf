terraform {
  required_version = ">= 1.11"

  backend "local" {}

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "= 8.10.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "= 3.9.1"
    }
  }
}

provider "google" {
  project = var.gcp_project_id
  region  = var.region
}
