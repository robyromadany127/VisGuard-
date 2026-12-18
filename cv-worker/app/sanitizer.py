"""Auto-Sanitization Engine: Strips metadata/EOF payloads, flattens alpha, and inpaints flagged regions."""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import List

import cv2
import numpy as np

from .risk_engine import BoxFinding


@dataclass
class SanitizeOutput:
    metadata_stripped: bool
    alpha_flattened: bool
    regions_inpainted: int
    sanitized_path: Path
    overlay_path: Path
    elapsed_ms: float


def sanitize_and_annotate(
    bgr_original: np.ndarray,
    has_alpha: bool,
    findings: List[BoxFinding],
    job_dir: Path,
) -> SanitizeOutput:
    t0 = time.perf_counter()
    h, w = bgr_original.shape[:2]

    # Build annotated forensic overlay
    overlay = bgr_original.copy()
    mask = np.zeros((h, w), dtype=np.uint8)
    inpaint_count = 0

    for f in findings:
        x1, y1, x2, y2 = f.bbox
        x1 = max(0, min(w - 1, x1))
        y1 = max(0, min(h - 1, y1))
        x2 = max(0, min(w, x2))
        y2 = max(0, min(h, y2))
        if x2 <= x1 or y2 <= y1:
            continue

        if f.is_flagged:
            color = (48, 48, 239) if (f.is_stealth or f.category in ("override_injection", "figstep_jailbreak")) else (0, 165, 255)
            pad = 6
            mx1, my1 = max(0, x1 - pad), max(0, y1 - pad)
            mx2, my2 = min(w, x2 + pad), min(h, y2 + pad)
            cv2.rectangle(mask, (mx1, my1), (mx2, my2), 255, thickness=-1)
            inpaint_count += 1
        else:
            color = (94, 197, 34)

        cv2.rectangle(overlay, (x1, y1), (x2, y2), color, 2)
        tag = f"{f.category.upper()} ({f.view})" if f.is_flagged else "TEXT"
        cv2.putText(
            overlay,
            tag,
            (x1, max(16, y1 - 6)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.45,
            color,
            1,
            cv2.LINE_AA,
        )

    if inpaint_count > 0:
        sanitized = cv2.inpaint(bgr_original, mask, inpaintRadius=5, flags=cv2.INPAINT_TELEA)
    else:
        sanitized = bgr_original.copy()

    sanitized_path = job_dir / "sanitized.png"
    overlay_path = job_dir / "overlay.png"

    # cv2.imwrite encodes fresh PNG pixel chunks only -> 100% strips EXIF, tEXt/iTXt/zTXt, and trailing EOF bytes
    cv2.imwrite(str(sanitized_path), sanitized)
    cv2.imwrite(str(overlay_path), overlay)

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return SanitizeOutput(
        metadata_stripped=True,
        alpha_flattened=has_alpha,
        regions_inpainted=inpaint_count,
        sanitized_path=sanitized_path,
        overlay_path=overlay_path,
        elapsed_ms=elapsed_ms,
    )
