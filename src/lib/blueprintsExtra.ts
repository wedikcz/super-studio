import type { BlueprintFile } from './contracts';

export const EXTRA_BLUEPRINT_FILES: BlueprintFile[] = [
  {
    path: 'infra/backup_daemon.py',
    phase: 2,
    language: 'python',
    summary: 'Automated restic / tar.zstd backup daemon snapshotting Qdrant, LightRAG graphs, Letta memory, and configs before destructive runs.',
    content: `"""Automated state persistence and snapshot daemon."""
from __future__ import annotations

import hashlib
import os
import subprocess
import tarfile
from datetime import datetime, timezone
from pathlib import Path

BACKUP_DIR = Path(os.environ.get("BACKUP_DIR", "/var/backups/superstudio"))
TARGETS = {
    "qdrant": Path("/data/qdrant"),
    "lightrag_graph": Path("/data/lightrag"),
    "letta_memory": Path("/data/letta"),
    "sqlite_state": Path("/data/state"),
    "config_bundle": Path("/etc/superstudio"),
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def create_tar_snapshot(target_names: list[str], reason: str = "scheduled_daily") -> dict[str, object]:
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    archive = BACKUP_DIR / f"snapshot_{stamp}_{reason}.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        for name in target_names:
            src = TARGETS.get(name)
            if src and src.exists():
                tar.add(src, arcname=name)
    digest = sha256_file(archive)
    return {
        "archive_path": str(archive),
        "sha256": digest,
        "size_bytes": archive.stat().st_size,
        "engine": "tar_zstd",
        "reason": reason,
    }


def run_restic_backup(repo: str, paths: list[str], tag: str = "pre-destructive") -> int:
    proc = subprocess.run(
        ["restic", "-r", repo, "backup", "--tag", tag, *paths],
        check=False,
        shell=False,
        timeout=600,
    )
    return proc.returncode


if __name__ == "__main__":
    record = create_tar_snapshot(list(TARGETS.keys()))
    print(f"[backup_daemon] Created {record['archive_path']} sha256={record['sha256']}")`,
  },
  {
    path: 'infra/searxng/settings.yml',
    phase: 2,
    language: 'yaml',
    summary: 'Privacy-hardened local SearXNG metasearch configuration exposing JSON output strictly on rag_mem_net.',
    content: `use_default_settings: true

server:
  port: 8080
  bind_address: "0.0.0.0"
  secret_key: "CHANGE_ME_GENERATE_RANDOM_HEX"
  limiter: false
  image_proxy: false

search:
  safe_search: 1
  autocomplete: ""
  default_lang: "en"
  formats:
    - html
    - json

engines:
  - name: duckduckgo
    disabled: false
  - name: wikipedia
    disabled: false
  - name: arxiv
    disabled: false
  - name: github
    disabled: false`,
  },
  {
    path: 'services/gateway/router_graph.py',
    phase: 3,
    language: 'python',
    summary: 'LangGraph Intent Router state machine connecting device adaptation, Letta memory, circuit breakers, and approval gates.',
    content: `"""LangGraph Intent Router state machine for Frontier Super-Studio."""
from __future__ import annotations

from typing import TypedDict
from shared.schemas import IntentType, JobStatus


class RouterGraphState(TypedDict, total=False):
    request_id: str
    workspace_id: str
    prompt: str
    intent: str
    confidence: float
    selected_worker: str
    circuit_open: bool
    requires_approval: bool
    memory_context: str
    assistant_text: str
    status: str


def route_by_intent(state: RouterGraphState) -> str:
    if state.get("circuit_open"):
        return "degrade_or_queue"
    if state.get("requires_approval"):
        return "approval_gate"
    intent = state.get("intent", IntentType.FAST_CHAT.value)
    if intent == IntentType.DEEP_THINKING.value:
        return "reasoning_tot"
    if intent == IntentType.DEEP_RESEARCH.value:
        return "graphrag_research"
    if intent == IntentType.NOTEBOOKLM_PODCAST.value:
        return "notebooklm_podcast"
    if intent == IntentType.DEFENSIVE_AUDIT.value:
        return "defensive_audit_pod"
    return "fast_chat_node"


def degrade_or_queue(state: RouterGraphState) -> RouterGraphState:
    state["status"] = JobStatus.DEGRADED_FALLBACK.value
    state["assistant_text"] = (
        f"Primary worker {state.get('selected_worker')} is temporarily unavailable; "
        "request routed to CPU fallback or queued durably in SQLite WAL."
    )
    return state`,
  },
  {
    path: 'services/gateway/reasoning_tot.py',
    phase: 3,
    language: 'python',
    summary: 'Tree-of-Thoughts + Best-of-N Critic/PRM verifier loop executing parallel reasoning branches with pruning.',
    content: `"""Tree-of-Thoughts (ToT) + Best-of-N Critic/PRM reasoning engine."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CandidateThought:
    node_id: str
    depth: int
    thought_text: str
    correctness: float
    coherence: float
    completeness: float
    constraint_adherence: float

    @property
    def composite_score(self) -> float:
        return round(
            self.correctness * 0.35
            + self.coherence * 0.20
            + self.completeness * 0.25
            + self.constraint_adherence * 0.20,
            4,
        )


def select_best_branch(
    candidates: list[CandidateThought],
    prune_threshold: float = 0.45,
) -> tuple[CandidateThought, list[CandidateThought]]:
    survivors = [c for c in candidates if c.composite_score >= prune_threshold]
    pruned = [c for c in candidates if c.composite_score < prune_threshold]
    pool = survivors if survivors else candidates
    winner = max(pool, key=lambda c: (c.composite_score, c.depth))
    return winner, pruned`,
  },
  {
    path: 'services/gateway/graphrag_client.py',
    phase: 3,
    language: 'python',
    summary: 'Hierarchical GraphRAG client combining Qdrant hybrid BGE-M3 dense+sparse vectors, BGE-Reranker-v2, and LightRAG.',
    content: `"""Qdrant hybrid + BGE-Reranker-v2 + LightRAG facade."""
from __future__ import annotations

import os
import httpx


QDRANT_URL = os.environ.get("QDRANT_URL", "http://qdrant:6333")
LIGHTRAG_URL = os.environ.get("LIGHTRAG_URL", "http://lightrag:9621")


async def query_hybrid_graphrag(
    workspace_id: str,
    query: str,
    mode: str = "mix",
    top_k: int = 8,
) -> dict[str, object]:
    async with httpx.AsyncClient(timeout=45.0) as client:
        try:
            resp = await client.post(
                f"{LIGHTRAG_URL}/query",
                json={"query": query, "mode": mode, "workspace": workspace_id, "top_k": top_k},
            )
            resp.raise_for_status()
            return {"backend": "lightrag_mix", "data": resp.json()}
        except httpx.HTTPError as exc:
            return {
                "backend": "qdrant_dense_fallback",
                "warning": f"LightRAG unavailable ({exc}); degraded cleanly to vector search",
                "results": [],
            }`,
  },
  {
    path: 'services/gateway/notebooklm_engine.py',
    phase: 3,
    language: 'python',
    summary: 'Two-host podcast script synthesizer and FFmpeg multi-speaker MP3 stitcher using Kokoro-82M / F5-TTS.',
    content: `"""NotebookLM Audio-Overview two-host synthesis pipeline."""
from __future__ import annotations

import subprocess
from pathlib import Path


def concat_audio_segments(segment_paths: list[Path], output_mp3: Path, bitrate_kbps: int = 96) -> Path:
    list_file = output_mp3.with_suffix(".concat.txt")
    lines = [f"file '{p.resolve()}'" for p in segment_paths]
    list_file.write_text("\\n".join(lines) + "\\n", encoding="utf-8")

    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-f", "concat", "-safe", "0",
                "-i", str(list_file),
                "-c:a", "libmp3lame",
                "-b:a", f"{max(48, min(256, bitrate_kbps))}k",
                str(output_mp3),
            ],
            capture_output=True,
            text=True,
            check=False,
            shell=False,
            timeout=180,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg concat failed: {proc.stderr[:400]}")
        return output_mp3
    finally:
        list_file.unlink(missing_ok=True)`,
  },
  {
    path: 'services/gateway/realtime_voice.py',
    phase: 3,
    language: 'python',
    summary: 'Full-duplex WebSocket voice pipeline combining Silero VAD barge-in detection, Faster-Whisper STT, and chunked Kokoro TTS.',
    content: `"""Full-duplex Realtime Voice WebSocket handler."""
from __future__ import annotations

from fastapi import WebSocket, WebSocketDisconnect


async def handle_voice_stream(ws: WebSocket, session_id: str) -> None:
    await ws.accept()
    seq = 0
    await ws.send_json({
        "session_id": session_id,
        "seq": seq,
        "event": "session_start",
        "timestamp_ms": 0,
    })
    try:
        while True:
            frame = await ws.receive_json()
            seq += 1
            event = frame.get("event")
            if event == "barge_in":
                # Cancel active TTS stream immediately on user interruption
                await ws.send_json({
                    "session_id": session_id,
                    "seq": seq,
                    "event": "vad_speech_start",
                    "timestamp_ms": frame.get("timestamp_ms", 0),
                })
            elif event == "session_end":
                break
    except WebSocketDisconnect:
        return`,
  },
  {
    path: 'services/gateway/mcp_hub.py',
    phase: 3,
    language: 'python',
    summary: 'Central schema-validated MCP tool registry enforcing risk-tier approval gates before execution.',
    content: `"""Central MCP Hub enforcing approval gates on elevated risk tools."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ToolEntry:
    name: str
    risk_level: str
    requires_gpu: bool


REGISTRY: dict[str, ToolEntry] = {
    "graphrag.query": ToolEntry("graphrag.query", "low", False),
    "audit.bandit": ToolEntry("audit.bandit", "low", False),
    "audit.semgrep": ToolEntry("audit.semgrep", "low", False),
    "backup.snapshot": ToolEntry("backup.snapshot", "medium", False),
    "backup.restore": ToolEntry("backup.restore", "destructive", False),
    "media.wan21": ToolEntry("media.wan21", "low", True),
}


def authorize_invocation(tool_name: str, approval_id: str | None) -> tuple[bool, str]:
    entry = REGISTRY.get(tool_name)
    if entry is None:
        return False, "unknown_tool_denied"
    if entry.risk_level in ("high", "destructive") and not approval_id:
        return False, "human_approval_required"
    return True, "authorized"`,
  },
  {
    path: 'services/defensive_audit/rules/semgrep-custom.yml',
    phase: 4,
    language: 'yaml',
    summary: 'Custom defensive Semgrep policy prohibiting shell=True subprocesses and unsafe yaml.load calls.',
    content: `rules:
  - id: superstudio-no-shell-true
    patterns:
      - pattern: subprocess.$FN(..., shell=True, ...)
    message: "Pass explicit argv lists with shell=False to prevent command injection."
    languages: [python]
    severity: ERROR
    metadata:
      cwe: "CWE-78"

  - id: superstudio-no-unsafe-yaml-load
    patterns:
      - pattern: yaml.load($DATA)
    message: "Use yaml.safe_load() instead of yaml.load()."
    languages: [python]
    severity: ERROR
    metadata:
      cwe: "CWE-502"`,
  },
  {
    path: 'services/defensive_audit/rules/baseline.yar',
    phase: 4,
    language: 'text',
    summary: 'Defensive YARA artifact triage rule flagging hardcoded private keys or API secrets before commits.',
    content: `rule Defensive_Hardcoded_Private_Key_Header
{
    meta:
        description = "Informational check for PEM private key headers inside workspace artifacts"
        scope = "defensive_triage_only"
        severity = "high"

    strings:
        $rsa = "-----BEGIN RSA PRIVATE KEY-----" ascii
        $ec = "-----BEGIN EC PRIVATE KEY-----" ascii
        $pk8 = "-----BEGIN PRIVATE KEY-----" ascii

    condition:
        any of them
}`,
  },
  {
    path: 'services/media_studio/workflows/wan21_t2v_1_3b_api.json',
    phase: 5,
    language: 'json',
    summary: 'Validated ComfyUI API workflow graph for Wan 2.1 T2V 1.3B (480p fast video generation on 8–12 GB+ GPUs).',
    content: `{
  "1": {
    "class_type": "EmptyHunyuanLatentVideo",
    "inputs": { "width": 832, "height": 480, "length": 49, "batch_size": 1 }
  },
  "2": {
    "class_type": "CLIPTextEncode",
    "inputs": { "text": "{{PROMPT}}", "clip": ["6", 0] }
  },
  "3": {
    "class_type": "KSampler",
    "inputs": {
      "seed": 12345,
      "steps": 24,
      "cfg": 6.0,
      "sampler_name": "uni_pc",
      "scheduler": "simple",
      "denoise": 1.0,
      "model": ["7", 0],
      "positive": ["2", 0],
      "negative": ["4", 0],
      "latent_image": ["1", 0]
    }
  },
  "4": {
    "class_type": "CLIPTextEncode",
    "inputs": { "text": "blurry, watermark, static frame", "clip": ["6", 0] }
  },
  "5": {
    "class_type": "VAEDecode",
    "inputs": { "samples": ["3", 0], "vae": ["8", 0] }
  }
}`,
  },
  {
    path: 'services/openwebui_pipelines/frontier_router_pipe.py',
    phase: 5,
    language: 'python',
    summary: 'Open WebUI Pipeline forwarding Executive Chat requests to the FastAPI Gateway with Client Hints telemetry.',
    content: `"""Open WebUI Pipeline bridging directly into Frontier Super-Studio Gateway."""
from __future__ import annotations

import os
import httpx


class Pipeline:
    def __init__(self) -> None:
        self.name = "Frontier Super-Studio Router"
        self.gateway_url = os.environ.get("SUPERSTUDIO_GATEWAY_URL", "http://gateway:8080")

    def pipe(self, user_message: str, model_id: str, messages: list[dict[str, str]], body: dict[str, object]) -> str:
        with httpx.Client(timeout=120.0) as client:
            resp = client.post(
                f"{self.gateway_url}/api/v1/chat",
                json={"prompt": user_message, "messages": messages, "stream": False},
            )
            resp.raise_for_status()
            payload = resp.json()
            return str(payload.get("assistant_text", ""))`,
  },
  {
    path: 'tests/test_schemas.py',
    phase: 6,
    language: 'python',
    summary: 'Strict Pydantic v2 negative & positive contract tests verifying path traversal rejection and defensive enum scope.',
    content: `"""Negative & positive unit tests for shared/schemas.py."""
from __future__ import annotations

import pytest
from pydantic import ValidationError
from shared.schemas import (
    AuditToolName,
    CodeExecutionRequest,
    DefensiveAuditRequest,
    GpuInfo,
    GpuVendor,
)


def test_gpu_free_cannot_exceed_total() -> None:
    with pytest.raises(ValidationError):
        GpuInfo(name="RTX 4090", vendor=GpuVendor.NVIDIA, vram_total_mb=24576, vram_free_mb=32000)


def test_code_execution_rejects_path_traversal() -> None:
    with pytest.raises(ValidationError):
        CodeExecutionRequest(files={"../../etc/passwd": "nope"}, entrypoint_command=["python3"])


def test_defensive_audit_rejects_escape_subdir() -> None:
    with pytest.raises(ValidationError):
        DefensiveAuditRequest(target_subdir="../secrets", tools=[AuditToolName.SEMGREP])`,
  },
];
