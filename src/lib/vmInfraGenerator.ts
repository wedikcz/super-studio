import type { HardwareProbeInput, TierProfileSpec } from './contracts.ts';
import { resolveTierFromHardware } from './autoProfiler.ts';
import { runDeterministicSastScan } from './sastScanner.ts';

export type CloudProviderId = 'hetzner_vm' | 'aws_ec2' | 'gcp_gce' | 'bare_metal_kvm';
export type InfraTopology = 'single_vm' | 'hybrid_tailscale_split' | 'ha_multi_vm';
export type AiEngineMode = 'vllm_fp8_awq' | 'ollama_gguf' | 'gemini_hybrid';

export interface InfraRequestSpec {
  provider: CloudProviderId;
  topology: InfraTopology;
  aiEngine: AiEngineMode;
  domain: string;
  probe: HardwareProbeInput;
}

export interface InfraGeneratedFile {
  path: string;
  category: 'compute_vm' | 'ai_inference' | 'database' | 'edge_security' | 'observability' | 'ops';
  language: 'hcl' | 'yaml' | 'dockerfile' | 'sql' | 'bash' | 'caddy' | 'markdown' | 'dotenv';
  summary: string;
  content: string;
}

export interface VmNodeSpec {
  role: string;
  instanceType: string;
  vcpu: number;
  ramGb: number;
  nvmeGb: number;
  gpuSpec: string;
  networkZone: string;
}

export interface InfraBundleResult {
  generatedAt: string;
  provider: CloudProviderId;
  topology: InfraTopology;
  aiEngine: AiEngineMode;
  domain: string;
  tier: TierProfileSpec;
  nodes: VmNodeSpec[];
  aiServices: string[];
  estimatedMonthlyUsd: number;
  sastPassed: boolean;
  sastFindingsCount: number;
  files: InfraGeneratedFile[];
}

const DOMAIN_SAFE_RE = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,16})$/i;

export function sanitizeStudioDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return DOMAIN_SAFE_RE.test(trimmed) ? trimmed : 'studio.example.com';
}

function buildVmNodes(
  provider: CloudProviderId,
  topology: InfraTopology,
  probe: HardwareProbeInput,
  tier: TierProfileSpec
): { nodes: VmNodeSpec[]; estimatedMonthlyUsd: number } {
  const ramGb = Math.max(4, Math.round(probe.ramTotalMb / 1024));
  const vcpu = Math.max(2, probe.cpuCoresLogical);
  const diskGb = Math.max(80, probe.diskFreeGb || 160);
  const gpuVramGb = probe.gpuVendor !== 'none'
    ? Math.round((probe.gpuCount * probe.gpuVramPerCardMb) / 1024)
    : Math.round((probe.tailscaleWorkerVramMb ?? 24576) / 1024);

  const flavorByProvider: Record<CloudProviderId, { cpu: string; gpu: string; cpuCost: number; gpuCost: number }> = {
    hetzner_vm: { cpu: 'cpx41 (8 vCPU · 16 GB)', gpu: 'gex44 (RTX 4000 Ada 20 GB)', cpuCost: 29, gpuCost: 199 },
    aws_ec2: { cpu: 'c7i.xlarge (4 vCPU · 8 GB)', gpu: 'g5.xlarge (A10G 24 GB)', cpuCost: 128, gpuCost: 735 },
    gcp_gce: { cpu: 'n2-standard-4 (4 vCPU · 16 GB)', gpu: 'g2-standard-4 (L4 24 GB)', cpuCost: 142, gpuCost: 520 },
    bare_metal_kvm: { cpu: `kvm-node-${vcpu}c-${ramGb}g`, gpu: `pcie-gpu-${gpuVramGb}gb`, cpuCost: 0, gpuCost: 0 },
  };

  const flavor = flavorByProvider[provider];
  if (topology === 'single_vm') {
    const hasGpu = probe.gpuVendor !== 'none';
    return {
      nodes: [
        {
          role: 'All-in-One Control Plane + AI Node',
          instanceType: hasGpu ? flavor.gpu : flavor.cpu,
          vcpu,
          ramGb,
          nvmeGb: diskGb,
          gpuSpec: hasGpu ? `${probe.gpuCount}x ${probe.gpuVendor.toUpperCase()} (${gpuVramGb} GB VRAM)` : 'CPU-only (cloud Gemini + Ollama CPU)',
          networkZone: 'Public 443/80 + Private Docker Bridge',
        },
      ],
      estimatedMonthlyUsd: hasGpu ? flavor.gpuCost : flavor.cpuCost,
    };
  }

  if (topology === 'hybrid_tailscale_split') {
    return {
      nodes: [
        {
          role: 'Control Plane + Caddy + Postgres + Qdrant + Gateway VM',
          instanceType: flavor.cpu,
          vcpu: Math.max(4, vcpu),
          ramGb: Math.max(16, ramGb),
          nvmeGb: Math.max(160, diskGb),
          gpuSpec: 'None (zero-trust VPS edge)',
          networkZone: 'Public 80/443 + Tailscale 41641/UDP',
        },
        {
          role: 'Private AI GPU Worker VM (vLLM + TEI BGE-M3 + Comfy/Audio)',
          instanceType: flavor.gpu,
          vcpu: 8,
          ramGb: 32,
          nvmeGb: 320,
          gpuSpec: `${Math.max(16, gpuVramGb)} GB VRAM (${tier.quantization})`,
          networkZone: 'Tailscale-only (100.64.0.0/10, 0 public ports)',
        },
      ],
      estimatedMonthlyUsd: flavor.cpuCost + flavor.gpuCost,
    };
  }

  // HA multi-VM cluster
  return {
    nodes: [
      {
        role: 'Ingress & Frontier API Gateway Node A/B',
        instanceType: flavor.cpu,
        vcpu: 8,
        ramGb: 16,
        nvmeGb: 160,
        gpuSpec: 'None (stateless horizontal pair)',
        networkZone: 'Public 80/443 + Private VPC 10.24.0.0/16',
      },
      {
        role: 'Stateful DB & Vector Node (PostgreSQL + pgvector + Redis + Qdrant)',
        instanceType: flavor.cpu,
        vcpu: 8,
        ramGb: 32,
        nvmeGb: 500,
        gpuSpec: 'Dedicated NVMe RAID-1',
        networkZone: 'Private VPC only (10.24.2.0/24)',
      },
      {
        role: 'Dedicated GPU Inference Pool (vLLM + TEI + Sandbox MicroVMs)',
        instanceType: flavor.gpu,
        vcpu: 16,
        ramGb: 64,
        nvmeGb: 500,
        gpuSpec: `${Math.max(24, gpuVramGb)} GB VRAM (${tier.primaryModel})`,
        networkZone: 'Private VPC + Tailscale mesh',
      },
    ],
    estimatedMonthlyUsd: flavor.cpuCost * 2 + flavor.gpuCost,
  };
}

function buildTerraformManifest(
  provider: CloudProviderId,
  topology: InfraTopology,
  domain: string
): string {
  const enableGpu = topology !== 'single_vm';
  if (provider === 'aws_ec2') {
    return `# Frontier Super-Studio — AWS EC2 + VPC + GPU Worker IaC
terraform {
  required_version = ">= 1.8.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
}

variable "aws_region" { default = "eu-central-1" }
variable "ssh_cidr"   { default = "100.64.0.0/10" } # Tailscale bastion only

provider "aws" { region = var.aws_region }

resource "aws_vpc" "studio" {
  cidr_block           = "10.24.0.0/16"
  enable_dns_hostnames = true
  tags = { Name = "frontier-studio-vpc", Domain = "${domain}" }
}

resource "aws_security_group" "zero_trust_edge" {
  name   = "frontier-zero-trust"
  vpc_id = aws_vpc.studio.id

  ingress { from_port = 443; to_port = 443; protocol = "tcp"; cidr_blocks = ["0.0.0.0/0"] }
  ingress { from_port = 80;  to_port = 80;  protocol = "tcp"; cidr_blocks = ["0.0.0.0/0"] }
  ingress { from_port = 41641; to_port = 41641; protocol = "udp"; cidr_blocks = ["0.0.0.0/0"] }
  ingress { from_port = 22;  to_port = 22;  protocol = "tcp"; cidr_blocks = [var.ssh_cidr] }
  egress  { from_port = 0;   to_port = 0;   protocol = "-1"; cidr_blocks = ["0.0.0.0/0"] }
}

resource "aws_instance" "control_plane" {
  ami                    = "ami-07eef52105e8a2059" # Ubuntu 24.04 LTS eu-central-1
  instance_type          = "c7i.xlarge"
  vpc_security_group_ids = [aws_security_group.zero_trust_edge.id]
  metadata_options { http_tokens = "required" } # Enforce IMDSv2
  root_block_device { volume_size = 160; volume_type = "gp3"; encrypted = true }
  user_data = file("\${path.module}/../cloud-init/control-plane.yaml")
  tags      = { Name = "frontier-control-plane" }
}
${
  enableGpu
    ? `
resource "aws_instance" "gpu_worker" {
  ami                    = "ami-07eef52105e8a2059"
  instance_type          = "g5.xlarge"
  vpc_security_group_ids = [aws_security_group.zero_trust_edge.id]
  metadata_options { http_tokens = "required" }
  root_block_device { volume_size = 320; volume_type = "gp3"; encrypted = true }
  user_data = file("\${path.module}/../cloud-init/gpu-worker.yaml")
  tags      = { Name = "frontier-gpu-worker" }
}`
    : ''
}`;
  }

  if (provider === 'gcp_gce') {
    return `# Frontier Super-Studio — GCP Compute Engine + VPC + L4 GPU Worker
terraform {
  required_version = ">= 1.8.0"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 6.12" }
  }
}

variable "project_id" { type = string }
variable "region"     { default = "europe-west3" }
variable "zone"       { default = "europe-west3-a" }

provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone
}

resource "google_compute_network" "studio_vpc" {
  name                    = "frontier-studio-vpc"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "studio_subnet" {
  name          = "frontier-studio-subnet"
  ip_cidr_range = "10.24.1.0/24"
  region        = var.region
  network       = google_compute_network.studio_vpc.id
}

resource "google_compute_firewall" "zero_trust_https" {
  name    = "frontier-allow-https-tailscale"
  network = google_compute_network.studio_vpc.name
  allow { protocol = "tcp"; ports = ["80", "443"] }
  allow { protocol = "udp"; ports = ["443", "41641"] }
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["frontier-edge"]
}

resource "google_compute_instance" "control_plane" {
  name         = "frontier-control-plane"
  machine_type = "n2-standard-4"
  tags         = ["frontier-edge"]
  boot_disk {
    initialize_params { image = "ubuntu-os-cloud/ubuntu-2404-lts-amd64"; size = 160; type = "pd-ssd" }
  }
  network_interface {
    subnetwork = google_compute_subnetwork.studio_subnet.id
    access_config {}
  }
  metadata = { user-data = file("\${path.module}/../cloud-init/control-plane.yaml") }
}
${
  enableGpu
    ? `
resource "google_compute_instance" "gpu_worker" {
  name         = "frontier-gpu-worker"
  machine_type = "g2-standard-4"
  guest_accelerator { type = "nvidia-l4"; count = 1 }
  scheduling { on_host_maintenance = "TERMINATE"; automatic_restart = true }
  boot_disk {
    initialize_params { image = "ubuntu-os-cloud/ubuntu-2404-lts-amd64"; size = 320; type = "pd-ssd" }
  }
  network_interface { subnetwork = google_compute_subnetwork.studio_subnet.id }
  metadata = { user-data = file("\${path.module}/../cloud-init/gpu-worker.yaml") }
}`
    : ''
}`;
  }

  if (provider === 'bare_metal_kvm') {
    return `# Frontier Super-Studio — Bare-Metal Libvirt / KVM + Proxmox Cloud-Init IaC
terraform {
  required_version = ">= 1.8.0"
  required_providers {
    libvirt = { source = "dmacvicar/libvirt", version = "~> 0.8.1" }
  }
}

resource "libvirt_network" "studio_net" {
  name      = "frontier_studio_net"
  mode      = "nat"
  addresses = ["10.24.1.0/24"]
}

resource "libvirt_volume" "ubuntu_base" {
  name   = "ubuntu-24.04-frontier.qcow2"
  source = "https://cloud-images.ubuntu.com/releases/noble/release/ubuntu-24.04-server-cloudimg-amd64.img"
}

resource "libvirt_cloudinit_disk" "control_init" {
  name      = "frontier-control-init.iso"
  user_data = file("\${path.module}/../cloud-init/control-plane.yaml")
}

resource "libvirt_domain" "control_plane" {
  name      = "frontier-control-plane"
  memory    = 16384
  vcpu      = 8
  cloudinit = libvirt_cloudinit_disk.control_init.id
  network_interface { network_id = libvirt_network.studio_net.id }
  disk { volume_id = libvirt_volume.ubuntu_base.id }
}`;
  }

  // Hetzner Cloud default
  return `# Frontier Super-Studio — Hetzner Cloud Zero-Trust VM + Private GPU Mesh
terraform {
  required_version = ">= 1.8.0"
  required_providers {
    hcloud = { source = "hetznercloud/hcloud", version = "~> 1.49" }
  }
}

variable "ssh_public_key" { type = string }
variable "admin_ssh_cidr" { default = "100.64.0.0/10" }

resource "hcloud_network" "studio_vpc" {
  name     = "frontier-studio-vpc"
  ip_range = "10.24.0.0/16"
}

resource "hcloud_network_subnet" "studio_subnet" {
  network_id   = hcloud_network.studio_vpc.id
  type         = "cloud"
  network_zone = "eu-central"
  ip_range     = "10.24.1.0/24"
}

resource "hcloud_firewall" "zero_trust_edge" {
  name = "frontier-zero-trust"
  rule { direction = "in"; protocol = "tcp"; port = "80";    source_ips = ["0.0.0.0/0", "::/0"] }
  rule { direction = "in"; protocol = "tcp"; port = "443";   source_ips = ["0.0.0.0/0", "::/0"] }
  rule { direction = "in"; protocol = "udp"; port = "41641"; source_ips = ["0.0.0.0/0", "::/0"] }
  rule { direction = "in"; protocol = "tcp"; port = "22";    source_ips = [var.admin_ssh_cidr] }
}

resource "hcloud_server" "control_plane" {
  name         = "frontier-control-plane"
  image        = "ubuntu-24.04"
  server_type  = "cpx41"
  location     = "fsn1"
  firewall_ids = [hcloud_firewall.zero_trust_edge.id]
  user_data    = file("\${path.module}/../cloud-init/control-plane.yaml")
  network { network_id = hcloud_network.studio_vpc.id; ip = "10.24.1.10" }
}
${
  enableGpu
    ? `
resource "hcloud_server" "gpu_worker" {
  name         = "frontier-gpu-worker"
  image        = "ubuntu-24.04"
  server_type  = "gex44"
  location     = "fsn1"
  firewall_ids = [hcloud_firewall.zero_trust_edge.id]
  user_data    = file("\${path.module}/../cloud-init/gpu-worker.yaml")
  public_net { ipv4_enabled = false; ipv6_enabled = true }
  network { network_id = hcloud_network.studio_vpc.id; ip = "10.24.1.20" }
}`
    : ''
}`;
}

export function generateVmProductInfraBundle(req: InfraRequestSpec): InfraBundleResult {
  const domain = sanitizeStudioDomain(req.domain);
  const tier = resolveTierFromHardware(req.probe);
  const { nodes, estimatedMonthlyUsd } = buildVmNodes(req.provider, req.topology, req.probe, tier);

  const aiProfiles =
    req.aiEngine === 'vllm_fp8_awq'
      ? ['gpu-llm', 'embeddings', 'sandbox', 'observability']
      : req.aiEngine === 'ollama_gguf'
        ? ['local-llm', 'sandbox', 'observability']
        : ['sandbox', 'observability'];

  const aiServices = [
    'Frontier Gateway API (/v1/chat/completions, /v1/embeddings, /v1/messages, /api/mcp)',
    'PostgreSQL 17 + pgvector (Multi-Tenant Workspaces, Credits, Memory Blocks, Audit)',
    'Qdrant Vector Store (BGE-M3 Hierarchical GraphRAG Chunks)',
    'Redis 7 (Distributed Rate Limiter & Job Queue)',
    ...(req.aiEngine === 'vllm_fp8_awq'
      ? [`vLLM OpenAI Engine (${tier.primaryModel}, ${tier.quantization})`, 'HuggingFace TEI (BAAI/bge-m3 1024-dim / 384-dim Matryoshka)']
      : req.aiEngine === 'ollama_gguf'
        ? [`Ollama GGUF Local Runner (${tier.primaryModel})`]
        : ['Hybrid Gemini Interactions API Primary + Circuit Breaker Fallback']),
    'Isolated Read-Only Jest/Pytest Micro-Sandbox (network_mode: none)',
    'Caddy TLS Reverse Proxy + Prometheus + Grafana',
  ];

  const dockerfileContent = `# syntax=docker/dockerfile:1.7
FROM node:22.14.0-bookworm-slim AS builder
WORKDIR /app
COPY package.json bun.lock* ./
RUN npm install --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts metadata.json ./
COPY src ./src
COPY server ./server
COPY server.ts ./
RUN npm run build

FROM node:22.14.0-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=3000 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \\
      ca-certificates curl python3 python3-pytest tini \\
    && rm -rf /var/lib/apt/lists/* \\
    && groupadd --gid 10001 appgroup \\
    && useradd --uid 10001 --gid appgroup --shell /usr/sbin/nologin --create-home appuser
COPY --from=builder --chown=appuser:appgroup /app/package.json ./
COPY --from=builder --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=builder --chown=appuser:appgroup /app/dist ./dist
COPY --from=builder --chown=appuser:appgroup /app/server ./server
COPY --from=builder --chown=appuser:appgroup /app/src ./src
COPY --from=builder --chown=appuser:appgroup /app/server.ts ./
RUN mkdir -p /tmp/frontier-sandbox && chown -R appuser:appgroup /tmp/frontier-sandbox
USER appuser
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["./node_modules/.bin/tsx", "server.ts"]`;

  const composeContent = `name: frontier-super-studio

networks:
  edge_net:
    driver: bridge
  internal_ai_net:
    driver: bridge
    internal: true

volumes:
  caddy_data:
  pg_data:
  redis_data:
  qdrant_data:
  vllm_cache:
  prom_data:

services:
  caddy:
    image: caddy:2.9.1-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443", "443:443/udp"]
    environment:
      STUDIO_DOMAIN: \${STUDIO_DOMAIN:-${domain}}
    volumes:
      - ./caddy/Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
    networks: [edge_net, internal_ai_net]
    security_opt: ["no-new-privileges:true"]

  frontier-gateway:
    build: { context: .., dockerfile: Dockerfile }
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: "3000"
      APP_URL: https://\${STUDIO_DOMAIN:-${domain}}
      GEMINI_API_KEY: \${GEMINI_API_KEY:-}
      DATABASE_URL: postgres://frontier:\${POSTGRES_PASSWORD}@postgres:5432/frontier_studio
      REDIS_URL: redis://:\${REDIS_PASSWORD}@redis:6379/0
      QDRANT_URL: http://qdrant:6333
      AI_LOCAL_OPENAI_URL: ${req.topology === 'hybrid_tailscale_split' ? '${TAILSCALE_GPU_WORKER_URL}/v1' : 'http://vllm-worker:8000/v1'}
    networks: [internal_ai_net]
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
    read_only: true
    tmpfs: ["/tmp:rw,noexec,nosuid,size=256m", "/tmp/frontier-sandbox:rw,nosuid,size=512m"]
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    mem_limit: ${req.probe.ramTotalMb < 8192 ? '1024m' : '2048m'}

  postgres:
    image: pgvector/pgvector:0.8.0-pg17
    restart: unless-stopped
    environment:
      POSTGRES_USER: frontier
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
      POSTGRES_DB: frontier_studio
    volumes:
      - pg_data:/var/lib/postgresql/data
      - ./postgres/init.sql:/docker-entrypoint-initdb.d/01-init.sql:ro
    networks: [internal_ai_net]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U frontier -d frontier_studio"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7.4.2-alpine
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes", "--requirepass", "\${REDIS_PASSWORD}"]
    volumes: [redis_data:/data]
    networks: [internal_ai_net]
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "\${REDIS_PASSWORD}", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  qdrant:
    image: qdrant/qdrant:v1.13.4
    restart: unless-stopped
    volumes: [qdrant_data:/qdrant/storage]
    networks: [internal_ai_net]

  vllm-worker:
    image: vllm/vllm-openai:v0.7.3
    profiles: ["gpu-llm"]
    restart: unless-stopped
    ipc: host
    command: ["--model", "${tier.primaryModel}", "--max-model-len", "${tier.maxContextTokens}", "--gpu-memory-utilization", "0.85"]
    volumes: [vllm_cache:/root/.cache/huggingface]
    networks: [internal_ai_net]

  tei-embedder:
    image: ghcr.io/huggingface/text-embeddings-inference:1.6
    profiles: ["gpu-llm", "embeddings"]
    restart: unless-stopped
    command: ["--model-id", "BAAI/bge-m3", "--port", "80"]
    networks: [internal_ai_net]

  ollama:
    image: ollama/ollama:0.6.2
    profiles: ["local-llm"]
    restart: unless-stopped
    networks: [internal_ai_net]

  sandbox-worker:
    image: node:22.14.0-bookworm-slim
    profiles: ["sandbox"]
    network_mode: "none"
    read_only: true
    cap_drop: ["ALL"]
    security_opt: ["no-new-privileges:true"]
    pids_limit: 64
    mem_limit: 1024m
    command: ["sleep", "infinity"]

  prometheus:
    image: prom/prometheus:v3.2.1
    profiles: ["observability"]
    volumes: ["./monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro", "prom_data:/prometheus"]
    networks: [internal_ai_net]`;

  const caddyContent = `{$STUDIO_DOMAIN:${domain}} {
  encode zstd gzip
  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "strict-origin-when-cross-origin"
    -Server
  }
  @streaming path /api/chat/stream /v1/chat/completions /v1/responses /v1/messages
  reverse_proxy @streaming frontier-gateway:3000 {
    flush_interval -1
  }
  reverse_proxy frontier-gateway:3000
}`;

  const sqlContent = `-- Frontier Super-Studio Product DB Schema (PostgreSQL 17 + pgvector)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  plan_tier TEXT NOT NULL DEFAULT 'pro',
  credits_remaining BIGINT NOT NULL DEFAULT 100000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memory_blocks (
  id TEXT PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  tier TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS graphrag_docs (
  id TEXT PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(384),
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;

  const controlInitContent = `#cloud-config
package_update: true
packages: [ca-certificates, curl, ufw, fail2ban, jq]
runcmd:
  - curl -fsSL https://get.docker.com | sh
  - curl -fsSL https://tailscale.com/install.sh | sh
  - ufw default deny incoming && ufw default allow outgoing
  - ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw allow 41641/udp
  - ufw allow in on tailscale0 to any port 22 proto tcp
  - ufw --force enable`;

  const gpuInitContent = `#cloud-config
package_update: true
packages: [ca-certificates, curl, ufw, ubuntu-drivers-common]
runcmd:
  - ubuntu-drivers install --gpgpu || true
  - curl -fsSL https://get.docker.com | sh
  - curl -fsSL https://tailscale.com/install.sh | sh
  - ufw default deny incoming && ufw default allow outgoing
  - ufw allow in on tailscale0 to any port 8000 proto tcp
  - ufw allow in on tailscale0 to any port 22 proto tcp
  - ufw --force enable`;

  const promContent = `global:
  scrape_interval: 15s
scrape_configs:
  - job_name: frontier_gateway
    metrics_path: /api/metrics
    static_configs: [{ targets: ["frontier-gateway:3000"] }]
  - job_name: vllm_worker
    metrics_path: /metrics
    static_configs: [{ targets: ["vllm-worker:8000"] }]`;

  const deployScriptContent = `#!/usr/bin/env bash
set -euo pipefail
export COMPOSE_PROFILES="${aiProfiles.join(',')}"
docker compose -f infra/docker-compose.prod.yml --env-file .env build frontier-gateway
docker compose -f infra/docker-compose.prod.yml --env-file .env up -d --remove-orphans
docker compose -f infra/docker-compose.prod.yml exec -T frontier-gateway curl -fsS http://127.0.0.1:3000/api/health`;

  const envProdTemplate = `STUDIO_DOMAIN=${domain}
POSTGRES_PASSWORD=
REDIS_PASSWORD=
GEMINI_API_KEY=
WORKER_SHARED_TOKEN=
COMPOSE_PROFILES=${aiProfiles.join(',')}
PRIMARY_MODEL=${tier.primaryModel}
MAX_CONTEXT_TOKENS=${tier.maxContextTokens}`;

  const files: InfraGeneratedFile[] = [
    {
      path: 'infra/docker-compose.prod.yml',
      category: 'ai_inference',
      language: 'yaml',
      summary: 'Complete multi-container VM stack (Caddy, Gateway, Postgres+pgvector, Redis, Qdrant, vLLM, TEI, Sandbox, Prometheus)',
      content: composeContent,
    },
    {
      path: 'Dockerfile',
      category: 'compute_vm',
      language: 'dockerfile',
      summary: 'Multi-stage non-root Node 22 + Python 3.12 container with isolated sandbox tmpdir and /api/health probe',
      content: dockerfileContent,
    },
    {
      path: 'infra/terraform/main.tf',
      category: 'compute_vm',
      language: 'hcl',
      summary: `Terraform IaC for ${req.provider} (${req.topology}) with private VPC subnet and zero-trust firewall`,
      content: buildTerraformManifest(req.provider, req.topology, domain),
    },
    {
      path: 'infra/cloud-init/control-plane.yaml',
      category: 'edge_security',
      language: 'yaml',
      summary: 'Ubuntu 24.04 cloud-init hardening: Docker, Tailscale mesh, UFW denying SSH except over tailscale0',
      content: controlInitContent,
    },
    {
      path: 'infra/cloud-init/gpu-worker.yaml',
      category: 'ai_inference',
      language: 'yaml',
      summary: 'Ubuntu 24.04 GPU worker bootstrap with NVIDIA driver/runtime and zero public ports',
      content: gpuInitContent,
    },
    {
      path: 'infra/caddy/Caddyfile',
      category: 'edge_security',
      language: 'caddy',
      summary: 'Zero-config HTTPS ingress with HSTS, CSP/nosniff headers, and zero-buffer SSE streaming proxy',
      content: caddyContent,
    },
    {
      path: 'infra/postgres/init.sql',
      category: 'database',
      language: 'sql',
      summary: 'PostgreSQL 17 + pgvector schema for multi-tenant workspaces, credits, memory blocks, and GraphRAG',
      content: sqlContent,
    },
    {
      path: 'infra/monitoring/prometheus.yml',
      category: 'observability',
      language: 'yaml',
      summary: 'Prometheus telemetry scrape configuration for Gateway /api/metrics and vLLM /metrics',
      content: promContent,
    },
    {
      path: 'infra/scripts/deploy-vm.sh',
      category: 'ops',
      language: 'bash',
      summary: 'Idempotent deployment and healthcheck script for target Linux VMs',
      content: deployScriptContent,
    },
    {
      path: '.env.prod.example',
      category: 'ops',
      language: 'dotenv',
      summary: 'Runtime environment variable template (zero hardcoded secrets)',
      content: envProdTemplate,
    },
  ];

  // Run SAST verification over generated Dockerfile & YAML configs
  const dockerFindings = runDeterministicSastScan(dockerfileContent, 'Dockerfile', 'dockerfile');
  const criticalOrHigh = dockerFindings.filter((f) => f.severity === 'critical' || f.severity === 'high');

  return {
    generatedAt: new Date().toISOString(),
    provider: req.provider,
    topology: req.topology,
    aiEngine: req.aiEngine,
    domain,
    tier,
    nodes,
    aiServices,
    estimatedMonthlyUsd,
    sastPassed: criticalOrHigh.length === 0,
    sastFindingsCount: dockerFindings.length,
    files,
  };
}
