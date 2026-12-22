terraform {
  required_version = ">= 1.8.0"
  required_providers {
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.49"
    }
  }
}

provider "hcloud" {}

resource "hcloud_network" "studio_vpc" {
  name     = "frontier-studio-vpc-${var.environment}"
  ip_range = "10.24.0.0/16"
}

resource "hcloud_network_subnet" "studio_private_subnet" {
  network_id   = hcloud_network.studio_vpc.id
  type         = "cloud"
  network_zone = "eu-central"
  ip_range     = "10.24.1.0/24"
}

resource "hcloud_ssh_key" "operator_key" {
  name       = "frontier-operator-${var.environment}"
  public_key = var.ssh_public_key
}

resource "hcloud_firewall" "zero_trust_edge" {
  name = "frontier-zero-trust-${var.environment}"

  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "80"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "443"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "udp"
    port       = "443"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "udp"
    port       = "41641"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "22"
    source_ips = [var.admin_ssh_cidr]
  }
}

resource "hcloud_volume" "studio_data_vol" {
  name     = "frontier-data-${var.environment}"
  size     = 160
  location = var.location
  format   = "ext4"
}

resource "hcloud_server" "control_plane_vm" {
  name         = "frontier-control-${var.environment}"
  image        = "ubuntu-24.04"
  server_type  = var.control_plane_server_type
  location     = var.location
  ssh_keys     = [hcloud_ssh_key.operator_key.id]
  firewall_ids = [hcloud_firewall.zero_trust_edge.id]
  user_data    = file("${path.module}/../cloud-init/control-plane.yaml")

  network {
    network_id = hcloud_network.studio_vpc.id
    ip         = "10.24.1.10"
  }

  depends_on = [hcloud_network_subnet.studio_private_subnet]
}

resource "hcloud_volume_attachment" "studio_data_attach" {
  volume_id = hcloud_volume.studio_data_vol.id
  server_id = hcloud_server.control_plane_vm.id
  automount = true
}

resource "hcloud_server" "gpu_worker_vm" {
  count        = var.enable_gpu_worker_vm ? 1 : 0
  name         = "frontier-gpu-worker-${var.environment}"
  image        = "ubuntu-24.04"
  server_type  = var.gpu_worker_server_type
  location     = var.location
  ssh_keys     = [hcloud_ssh_key.operator_key.id]
  firewall_ids = [hcloud_firewall.zero_trust_edge.id]
  user_data    = file("${path.module}/../cloud-init/gpu-worker.yaml")

  public_net {
    ipv4_enabled = false
    ipv6_enabled = true
  }

  network {
    network_id = hcloud_network.studio_vpc.id
    ip         = "10.24.1.20"
  }

  depends_on = [hcloud_network_subnet.studio_private_subnet]
}
