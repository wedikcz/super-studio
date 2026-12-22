variable "environment" {
  type        = string
  default     = "production"
  description = "Deployment environment label"
}

variable "location" {
  type        = string
  default     = "fsn1"
  description = "Cloud datacenter location (e.g. Hetzner fsn1/nbg1 or region)"
}

variable "ssh_public_key" {
  type        = string
  description = "Admin ED25519 SSH public key injected via cloud-init"
}

variable "admin_ssh_cidr" {
  type        = string
  default     = "100.64.0.0/10"
  description = "Trusted WireGuard/Tailscale or Bastion CIDR allowed for SSH port 22"
}

variable "control_plane_server_type" {
  type        = string
  default     = "cpx41"
  description = "Control-plane VM flavor (8 vCPU, 16 GB RAM)"
}

variable "enable_gpu_worker_vm" {
  type        = bool
  default     = true
  description = "Provision dedicated private GPU VM linked over Tailscale mesh"
}

variable "gpu_worker_server_type" {
  type        = string
  default     = "gex44"
  description = "GPU worker VM flavor (RTX 4000 Ada / L4 24 GB VRAM)"
}

variable "tailscale_auth_key" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Optional ephemeral Tailscale auth key injected only via runtime TF_VAR"
}
