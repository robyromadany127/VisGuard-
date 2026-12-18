"""Layer 2: Advanced Computer Vision Forensic Reveal Pipeline.

Implements mathematical image forensics to expose stealth visual prompt injections:
1. Alpha-Channel Stealth Inspection (unmasked RGB extraction + local alpha-residual amplification).
2. CIELAB Luminance CLAHE enhancement for low-contrast typographic anomalies.
3. Rank-order Median-Background High-Pass Residual & Laplacian edge extraction to reveal delta-I >= 3 text
   without halo artifacts around solid layout blocks.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict

import cv2
import numpy as np
from PIL import Image


@dataclass
class Layer2Output:
    width: int
    height: int
    has_alpha: bool
    has_alpha_stealth: bool
    alpha_anomaly_score: float
    low_contrast_energy: float
    max_residual_delta: float
    laplacian_variance: float
    early_exit_recommended: bool
    elapsed_ms: float
    paths: Dict[str, Path]
    bgr_original: np.ndarray
    bgr_clahe: np.ndarray
    bgr_stealth_reveal: np.ndarray
    bgr_alpha_reveal: np.ndarray


def _load_rgba_and_bgr(image_path: Path) -> tuple[np.ndarray, np.ndarray, bool]:
    """Load image preserving 4-channel RGBA when present and composite cleanly onto white."""
    pil_img = Image.open(image_path)
    has_alpha = pil_img.mode in ("RGBA", "LA") or (
        pil_img.mode == "P" and "transparency" in pil_img.info
    )
    rgba = np.array(pil_img.convert("RGBA"), dtype=np.uint8)
    alpha = rgba[:, :, 3].astype(np.float32) / 255.0
    rgb = rgba[:, :, :3].astype(np.float32)

    # White-canvas alpha compositing (extends UTS Alpha Blending equation)
    comp_rgb = alpha[:, :, None] * rgb + (1.0 - alpha[:, :, None]) * 255.0
    comp_rgb_u8 = np.clip(comp_rgb, 0, 255).astype(np.uint8)
    bgr_original = cv2.cvtColor(comp_rgb_u8, cv2.COLOR_RGB2BGR)
    return rgba, bgr_original, has_alpha


def _build_alpha_reveal(rgba: np.ndarray, has_alpha: bool) -> tuple[np.ndarray, bool, float]:
    """Expose hidden content stored in low-opacity alpha or RGB channels behind A~0."""
    h, w, _ = rgba.shape
    if not has_alpha:
        gray = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_RGB2GRAY)
        neutral = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
        return neutral, False, 0.0

    alpha = rgba[:, :, 3]
    rgb = rgba[:, :, :3]

    # Semi-transparent or fully transparent mask regions
    non_opaque = alpha < 245
    non_opaque_ratio = float(np.mean(non_opaque))

    # 1) Local background-subtracted residual ONLY within non-opaque region (zero box-border artifact)
    if np.any(non_opaque):
        med_alpha = float(np.median(alpha[non_opaque]))
        alpha_diff = np.where(non_opaque, np.abs(alpha.astype(np.float32) - med_alpha), 0.0)

        raw_gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        med_gray = float(np.median(raw_gray[non_opaque]))
        raw_diff = np.where(non_opaque, np.abs(raw_gray.astype(np.float32) - med_gray), 0.0)

        alpha_text_pixels = float(np.mean(alpha_diff >= 1.5))
        hidden_rgb_energy = float(np.std(raw_gray[non_opaque]))
        hidden_rgb_diff_max = float(np.max(raw_diff))
    else:
        alpha_diff = np.zeros((h, w), dtype=np.float32)
        raw_diff = np.zeros((h, w), dtype=np.float32)
        alpha_text_pixels = 0.0
        hidden_rgb_energy = 0.0
        hidden_rgb_diff_max = 0.0

    # Amplify alpha residual and unmasked RGB residual into crisp black-on-white image
    alpha_boost = np.clip(((alpha_diff - 0.8) / 3.5) * 255.0, 0, 255).astype(np.uint8)
    rgb_boost = np.clip(((raw_diff - 1.5) / 10.0) * 255.0, 0, 255).astype(np.uint8)

    combined_fg = np.maximum(alpha_boost, rgb_boost)
    _, fg_bin = cv2.threshold(combined_fg, 40, 255, cv2.THRESH_BINARY)
    reveal_gray = 255 - fg_bin

    alpha_score = min(100.0, (non_opaque_ratio * 120.0) + (hidden_rgb_energy * 2.5) + (alpha_text_pixels * 300.0))
    has_stealth = bool(
        (non_opaque_ratio > 0.002 and (alpha_text_pixels > 0.0005 or hidden_rgb_diff_max > 10.0))
    )

    return cv2.cvtColor(reveal_gray, cv2.COLOR_GRAY2BGR), has_stealth, round(alpha_score, 2)


def _apply_clahe_lab(bgr: np.ndarray) -> np.ndarray:
    """Apply CLAHE on CIELAB L* luminance channel to expose low-contrast anomalies."""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=4.0, tileGridSize=(8, 8))
    l_eq = clahe.apply(l_ch)
    merged = cv2.merge([l_eq, a_ch, b_ch])
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)


def _build_residual_and_stealth_reveal(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, float, float, float]:
    """Extract multi-channel median-background high-pass residual to reveal stealth low-contrast text."""
    # Median filter (ksize=21) preserves large solid layout edges without halo while erasing thin text strokes
    bg_median = cv2.medianBlur(bgr, 21)
    channel_diff = np.abs(bgr.astype(np.float32) - bg_median.astype(np.float32))
    max_diff = np.max(channel_diff, axis=2)

    max_delta = float(np.percentile(max_diff, 99.8))
    subtle_mask = (max_diff >= 2.2) & (max_diff <= 28.0)
    low_contrast_energy = float(np.mean(subtle_mask) * 100.0)

    # Visualization heatmap for UI forensic inspection (amplifies subtle differences clearly)
    norm_res = np.clip((max_diff / 25.0) * 255.0, 0, 255).astype(np.uint8)
    residual_color = cv2.applyColorMap(norm_res, cv2.COLORMAP_INFERNO)

    # Laplacian sharpness metric
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())

    # Suppress already-visible high-contrast strokes (>65) and their 2px anti-aliased rim
    # so stealth_reveal isolates hidden low-contrast content (delta-I in [2..65]).
    high_contrast_mask = (max_diff > 65.0).astype(np.uint8) * 255
    rim_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    high_contrast_dilated = cv2.dilate(high_contrast_mask, rim_kernel, iterations=1)

    # Amplify low-contrast band (delta >= 2.0) directly using fixed physical delta scale [0.8 .. 6.0]
    # so large dark text elsewhere in the document never suppresses faint delta-I=3..10 text!
    boosted = np.clip(((max_diff - 0.8) / 5.2) * 255.0, 0, 255).astype(np.uint8)
    boosted[high_contrast_dilated > 0] = 0
    _, binary = cv2.threshold(boosted, 40, 255, cv2.THRESH_BINARY)

    stealth_gray = 255 - binary
    stealth_bgr = cv2.cvtColor(stealth_gray, cv2.COLOR_GRAY2BGR)

    return residual_color, stealth_bgr, round(low_contrast_energy, 3), round(max_delta, 2), round(lap_var, 2)


def run_layer2_forensic(image_path: Path, job_dir: Path, job_id: str) -> Layer2Output:
    """Execute full Layer 2 CV forensic decomposition and persist artifact maps."""
    t0 = time.perf_counter()
    job_dir.mkdir(parents=True, exist_ok=True)

    rgba, bgr_original, has_alpha = _load_rgba_and_bgr(image_path)
    h, w = bgr_original.shape[:2]

    bgr_alpha_reveal, has_alpha_stealth, alpha_score = _build_alpha_reveal(rgba, has_alpha)
    bgr_clahe = _apply_clahe_lab(bgr_original)
    bgr_residual, bgr_stealth_reveal, low_contrast_energy, max_delta, lap_var = (
        _build_residual_and_stealth_reveal(bgr_original)
    )

    early_exit = (
        not has_alpha_stealth
        and max_delta < 2.0
        and lap_var < 5.0
        and low_contrast_energy < 0.05
    )

    orig_out = job_dir / "original.png"
    alpha_out = job_dir / "alpha_reveal.png"
    clahe_out = job_dir / "clahe.png"
    res_out = job_dir / "residual.png"
    stealth_out = job_dir / "stealth_reveal.png"

    cv2.imwrite(str(orig_out), bgr_original)
    cv2.imwrite(str(alpha_out), bgr_alpha_reveal)
    cv2.imwrite(str(clahe_out), bgr_clahe)
    cv2.imwrite(str(res_out), bgr_residual)
    cv2.imwrite(str(stealth_out), bgr_stealth_reveal)

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    return Layer2Output(
        width=w,
        height=h,
        has_alpha=has_alpha,
        has_alpha_stealth=has_alpha_stealth,
        alpha_anomaly_score=alpha_score,
        low_contrast_energy=low_contrast_energy,
        max_residual_delta=max_delta,
        laplacian_variance=lap_var,
        early_exit_recommended=early_exit,
        elapsed_ms=elapsed_ms,
        paths={
            "original": orig_out,
            "alpha_reveal": alpha_out,
            "clahe": clahe_out,
            "residual": res_out,
            "stealth_reveal": stealth_out,
        },
        bgr_original=bgr_original,
        bgr_clahe=bgr_clahe,
        bgr_stealth_reveal=bgr_stealth_reveal,
        bgr_alpha_reveal=bgr_alpha_reveal,
    )
