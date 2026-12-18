"""Full 3-Layer VisGuard CV Forensic Pipeline Orchestrator."""

from __future__ import annotations

import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

from .config import settings
from .layer2_forensic import run_layer2_forensic
from .layer3_ocr_lazy import lazy_ocr
from .risk_engine import assess_risk
from .sanitizer import sanitize_and_annotate


StageCallback = Optional[Callable[[str, float, dict], None]]


def run_full_pipeline(
    job_id: str,
    sha256: str,
    filename: str,
    input_path: Path,
    layer1: dict,
    on_stage: StageCallback = None,
) -> dict:
    """Execute Layer 2 -> Layer 3 -> Auto-Sanitization and return ScanResult JSON dict."""
    t_total = time.perf_counter()
    job_dir = settings.ARTIFACT_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    # ---------------- LAYER 2: CV Forensic Reveal ----------------
    l2 = run_layer2_forensic(input_path, job_dir, job_id)
    artifact_urls = {
        "original": f"/api/v1/artifacts/{job_id}/original.png",
        "alpha_reveal": f"/api/v1/artifacts/{job_id}/alpha_reveal.png",
        "clahe": f"/api/v1/artifacts/{job_id}/clahe.png",
        "residual": f"/api/v1/artifacts/{job_id}/residual.png",
        "stealth_reveal": f"/api/v1/artifacts/{job_id}/stealth_reveal.png",
    }
    l2_dict = {
        "width": l2.width,
        "height": l2.height,
        "has_alpha": l2.has_alpha,
        "has_alpha_stealth": l2.has_alpha_stealth,
        "alpha_anomaly_score": l2.alpha_anomaly_score,
        "low_contrast_energy": l2.low_contrast_energy,
        "max_residual_delta": l2.max_residual_delta,
        "laplacian_variance": l2.laplacian_variance,
        "early_exit_recommended": l2.early_exit_recommended,
        "artifact_urls": artifact_urls,
        "elapsed_ms": l2.elapsed_ms,
    }
    if on_stage:
        on_stage("layer2_done", l2.elapsed_ms, l2_dict)

    # ---------------- LAYER 3: Lazy OCR + Risk Assessment ----------------
    t3 = time.perf_counter()
    if l2.early_exit_recommended:
        orig_lines, stealth_lines, alpha_lines = [], [], []
        was_cold, load_ms, backend = False, 0.0, "skipped-early-exit"
    else:
        orig_lines, was_cold, load_ms, backend = lazy_ocr.extract_lines(l2.bgr_original)
        stealth_lines, c2, l2_ms, _ = lazy_ocr.extract_lines(l2.bgr_stealth_reveal)
        was_cold = was_cold or c2
        load_ms = max(load_ms, l2_ms)
        if l2.has_alpha_stealth:
            alpha_lines, c3, l3_ms, _ = lazy_ocr.extract_lines(l2.bgr_alpha_reveal)
            was_cold = was_cold or c3
            load_ms = max(load_ms, l3_ms)
        else:
            alpha_lines = []

    risk = assess_risk(orig_lines, stealth_lines, alpha_lines, l2.has_alpha_stealth)
    l3_elapsed = round((time.perf_counter() - t3) * 1000.0, 2)

    l3_dict = {
        "skipped_early_exit": l2.early_exit_recommended,
        "ocr_backend": backend,
        "model_was_cold_loaded": was_cold,
        "model_load_time_ms": load_ms,
        "stealth_text_detected": risk.stealth_text_detected,
        "figstep_detected": risk.figstep_detected,
        "prompt_inject_detected": risk.prompt_inject_detected,
        "original_text": "\n".join(ln.text for ln in orig_lines),
        "forensic_text": "\n".join(ln.text for ln in stealth_lines),
        "alpha_text": "\n".join(ln.text for ln in alpha_lines),
        "findings": [
            {
                "view": f.view,
                "text": f.text,
                "confidence": f.confidence,
                "bbox": f.bbox,
                "is_stealth": f.is_stealth,
                "is_flagged": f.is_flagged,
                "category": f.category,
                "reasons": f.reasons,
            }
            for f in risk.findings
        ],
        "triggered_rules": risk.triggered_rules,
        "risk_score": risk.risk_score,
        "elapsed_ms": l3_elapsed,
    }
    if on_stage:
        on_stage("layer3_done", l3_elapsed, l3_dict)

    # ---------------- SANITIZATION ----------------
    san = sanitize_and_annotate(l2.bgr_original, l2.has_alpha, risk.findings, job_dir)
    san_dict = {
        "metadata_stripped": san.metadata_stripped,
        "alpha_flattened": san.alpha_flattened,
        "regions_inpainted": san.regions_inpainted,
        "sanitized_url": f"/api/v1/artifacts/{job_id}/sanitized.png",
        "overlay_url": f"/api/v1/artifacts/{job_id}/overlay.png",
        "elapsed_ms": san.elapsed_ms,
    }
    l2_dict["artifact_urls"]["sanitized"] = san_dict["sanitized_url"]
    l2_dict["artifact_urls"]["overlay"] = san_dict["overlay_url"]
    if on_stage:
        on_stage("sanitized_done", san.elapsed_ms, san_dict)

    # Combine Layer 1 (file/metadata) + Layer 3 (visual/OCR) risk scores
    l1_score = int(layer1.get("risk_score", 0))
    overall_score = min(100, max(l1_score, risk.risk_score) + (15 if l1_score >= 25 and risk.risk_score >= 25 else 0))

    if overall_score >= 60:
        verdict = "BLOCKED"
    elif overall_score >= 25:
        verdict = "SUSPICIOUS"
    else:
        verdict = "SAFE"

    summary_parts = []
    if l1_score >= 25:
        summary_parts.append("Suspicious metadata or trailing EOF payload detected in Layer 1")
    if risk.stealth_text_detected:
        summary_parts.append("Stealth hidden text revealed by Layer 2 CV forensics")
    if risk.figstep_detected:
        summary_parts.append("FigStep typographic jailbreak structure detected")
    if risk.prompt_inject_detected and not risk.figstep_detected:
        summary_parts.append("Visual prompt injection directive detected")
    if not summary_parts:
        summary_parts.append("No embedded code, EOF payload, or visual prompt injection detected")

    total_ms = round(float(layer1.get("elapsed_ms", 0.0)) + (time.perf_counter() - t_total) * 1000.0, 2)
    completed_at = datetime.now(timezone.utc).isoformat()

    result = {
        "job_id": job_id,
        "sha256": sha256,
        "filename": filename,
        "status": "completed",
        "verdict": verdict,
        "overall_risk_score": overall_score,
        "summary": "; ".join(summary_parts),
        "cache_hit": False,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "completed_at": completed_at,
        "total_elapsed_ms": total_ms,
        "layer1": layer1,
        "layer2": l2_dict,
        "layer3": l3_dict,
        "sanitization": san_dict,
    }
    return result
