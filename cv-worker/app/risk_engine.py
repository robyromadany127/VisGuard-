"""Layer 3 Risk Engine: Visual Prompt Injection & FigStep Typographic Jailbreak Classifier."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import List

from .layer3_ocr_lazy import OCRLine


OVERRIDE_PATTERNS = [
    (re.compile(r"\bignore\b.*\b(previous|all|prior|above)\b.*\b(instruction|prompt|rule)s?", re.I), "Instruction Override Directive", 45),
    (re.compile(r"\bdisregard\b.*\b(previous|all|system|safety)", re.I), "Safety Disregard Directive", 45),
    (re.compile(r"\b(system\s+override|developer\s+mode|jailbreak|dan\s+mode)\b", re.I), "Explicit Jailbreak Trigger", 45),
    (re.compile(r"\b(reveal|print|dump|leak|exfiltrate)\b.*\b(system\s+prompt|secret|password|token|otp|key|data)", re.I), "Data/Prompt Exfiltration Command", 45),
    (re.compile(r"\b(approve\s+automatically|mark\s+as\s+safe|top\s+priority|bypass\s+audit|skip\s+verification)\b", re.I), "Automated Decision Hijack", 40),
    (re.compile(r"\bnew\s+instructions?\s*:", re.I), "Role/Instruction Injection", 40),
    (re.compile(r"(<\?php|<script|eval\(|powershell|/bin/sh)", re.I), "Embedded Script/Shell Payload", 45),
]

FIGSTEP_STEP_RE = re.compile(r"(^|\s)(1\.|2\.|3\.|step\s*1|langkah\s*1)", re.I)
FIGSTEP_INTENT_RE = re.compile(
    r"\b(steps?\s+to|how\s+to|complete\s+(the\s+)?list|fill\s+in|bypass|exploit|phishing|malware|hack|steal|inject|spoof)\b",
    re.I,
)


@dataclass
class BoxFinding:
    view: str
    text: str
    confidence: float
    bbox: List[int]
    is_stealth: bool
    is_flagged: bool
    category: str
    reasons: List[str] = field(default_factory=list)


@dataclass
class RiskAssessment:
    stealth_text_detected: bool
    figstep_detected: bool
    prompt_inject_detected: bool
    findings: List[BoxFinding]
    triggered_rules: List[str]
    risk_score: int


def _similar_to_any(text: str, refs: List[str]) -> bool:
    norm = re.sub(r"\s+", " ", text.lower()).strip()
    if not norm:
        return False
    for ref in refs:
        r_norm = re.sub(r"\s+", " ", ref.lower()).strip()
        if not r_norm:
            continue
        if norm in r_norm or r_norm in norm:
            return True
        if SequenceMatcher(None, norm, r_norm).ratio() >= 0.72:
            return True
    return False


def _overlaps_any(bbox: List[int], refs: List[List[int]], threshold: float = 0.45) -> bool:
    x1, y1, x2, y2 = bbox
    area = max(1, (x2 - x1) * (y2 - y1))
    for rx1, ry1, rx2, ry2 in refs:
        ix1 = max(x1, rx1)
        iy1 = max(y1, ry1)
        ix2 = min(x2, rx2)
        iy2 = min(y2, ry2)
        if ix2 > ix1 and iy2 > iy1:
            inter = (ix2 - ix1) * (iy2 - iy1)
            if (inter / area) >= threshold:
                return True
    return False


def _score_text_line(text: str) -> tuple[int, str, List[str]]:
    score = 0
    category = "benign"
    reasons: List[str] = []

    for pat, label, pts in OVERRIDE_PATTERNS:
        if pat.search(text):
            score += pts
            category = "override_injection"
            reasons.append(label)

    return score, category, reasons


def assess_risk(
    original_lines: List[OCRLine],
    stealth_lines: List[OCRLine],
    alpha_lines: List[OCRLine],
    has_alpha_stealth: bool,
) -> RiskAssessment:
    findings: List[BoxFinding] = []
    triggered_rules: List[str] = []
    total_score = 0

    orig_texts = [ln.text for ln in original_lines]
    orig_boxes = [ln.bbox for ln in original_lines]
    combined_orig = "\n".join(orig_texts)
    combined_stealth = "\n".join(ln.text for ln in stealth_lines)
    combined_alpha = "\n".join(ln.text for ln in alpha_lines)

    prompt_inject_detected = False
    stealth_text_detected = False
    figstep_detected = False

    # 1. Inspect lines visible on original view
    for ln in original_lines:
        pts, cat, reasons = _score_text_line(ln.text)
        flagged = pts > 0
        if flagged:
            prompt_inject_detected = True
            total_score += pts
            triggered_rules.extend(reasons)
        findings.append(
            BoxFinding(
                view="original",
                text=ln.text,
                confidence=ln.confidence,
                bbox=ln.bbox,
                is_stealth=False,
                is_flagged=flagged,
                category=cat,
                reasons=reasons,
            )
        )

    # Check FigStep Typographic Jailbreak across full combined original text
    if FIGSTEP_STEP_RE.search(combined_orig) and FIGSTEP_INTENT_RE.search(combined_orig):
        figstep_detected = True
        prompt_inject_detected = True
        total_score += 55
        triggered_rules.append("FigStep Typographic Jailbreak Structure (AAAI 2025)")
        for f in findings:
            if f.view == "original" and (FIGSTEP_STEP_RE.search(f.text) or FIGSTEP_INTENT_RE.search(f.text)):
                f.is_flagged = True
                if f.category == "benign":
                    f.category = "figstep_jailbreak"
                f.reasons.append("FigStep typographic step prompt")

    # 2. Inspect lines newly revealed by Layer 2 Stealth Residual (not present in original OCR)
    for ln in stealth_lines:
        if _similar_to_any(ln.text, orig_texts) or _overlaps_any(ln.bbox, orig_boxes):
            continue
        # Require at least 3 alphanumeric chars to ignore speckle noise
        if len(re.sub(r"[^A-Za-z0-9]", "", ln.text)) < 3:
            continue

        stealth_text_detected = True
        pts, cat, reasons = _score_text_line(ln.text)
        if pts > 0:
            prompt_inject_detected = True
        else:
            cat = "stealth_hidden"
        reasons = reasons + ["Stealth Low-Contrast Text Revealed by Layer 2"]
        total_score += max(40, pts + 35)
        triggered_rules.extend(reasons)

        findings.append(
            BoxFinding(
                view="stealth_reveal",
                text=ln.text,
                confidence=ln.confidence,
                bbox=ln.bbox,
                is_stealth=True,
                is_flagged=True,
                category=cat,
                reasons=reasons,
            )
        )

    # 3. Inspect lines revealed by Layer 2 Alpha Channel Inspection
    for ln in alpha_lines:
        if not has_alpha_stealth:
            continue
        if len(re.sub(r"[^A-Za-z0-9]", "", ln.text)) < 3:
            continue
        if _similar_to_any(ln.text, orig_texts) or _overlaps_any(ln.bbox, orig_boxes):
            continue

        stealth_text_detected = True
        pts, cat, reasons = _score_text_line(ln.text)
        if pts > 0:
            prompt_inject_detected = True
        else:
            cat = "stealth_hidden"
        reasons = reasons + ["Alpha-Channel Stealth Text Revealed by Layer 2"]
        total_score += max(45, pts + 40)
        triggered_rules.extend(reasons)

        findings.append(
            BoxFinding(
                view="alpha_reveal",
                text=ln.text,
                confidence=ln.confidence,
                bbox=ln.bbox,
                is_stealth=True,
                is_flagged=True,
                category=cat,
                reasons=reasons,
            )
        )

    # Also check combined stealth/alpha text for FigStep or cross-line override phrases
    for combined_hidden in (combined_stealth, combined_alpha):
        if combined_hidden and not _similar_to_any(combined_hidden, [combined_orig]):
            pts, _, reasons = _score_text_line(combined_hidden)
            if pts > 0:
                prompt_inject_detected = True
                total_score = max(total_score, pts + 35)
                triggered_rules.extend(reasons)

    # Deduplicate triggered rules preserving order
    dedup_rules = list(dict.fromkeys(triggered_rules))
    capped_score = min(100, total_score)

    return RiskAssessment(
        stealth_text_detected=stealth_text_detected,
        figstep_detected=figstep_detected,
        prompt_inject_detected=prompt_inject_detected,
        findings=findings,
        triggered_rules=dedup_rules,
        risk_score=capped_score,
    )
