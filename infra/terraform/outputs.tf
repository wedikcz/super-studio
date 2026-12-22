output "control_plane_public_ipv4" {
  value       = hcloud_server.control_plane_vm.ipv4_address
  description = "Public IPv4 of the Frontier Control-Plane VM (ports 80/443 HTTPS + 41641 Tailscale only)"
}

output "control_plane_private_ip" {
  value       = "10.24.1.10"
  description = "Private VPC IP of the Control-Plane VM"
}

output "gpu_worker_private_ip" {
  value       = var.enable_gpu_worker_vm ? "10.24.1.20" : "disabled"
  description = "Private VPC IP of the isolated AI GPU Worker VM"
}
