"""Layer 3: Lazy-Loaded ONNX / Tesseract OCR Engine with Idle TTL Eviction.

Demonstrates Backend Lazy Loading:
- Cold start keeps model unloaded (minimal baseline RSS RAM).
- First OCR inference dynamically initializes RapidOCR (ONNX Runtime CPU) or Tesseract fallback.
- Idle daemon thread automatically evicts the model after LAZY_IDLE_TTL_SEC of inactivity.
- Explicit evict() endpoint allows live demonstration of RAM reclamation and cold reload.
"""

from __future__ import annotations

import gc
import threading
import time
from dataclasses import dataclass
from typing import List, Optional, Tuple

import cv2
import numpy as np
import psutil

from .config import settings


@dataclass
class OCRLine:
    text: str
    confidence: float
    bbox: List[int]  # [x1, y1, x2, y2]


class LazyOCREngine:
    def __init__(self, backend: str = "auto", idle_ttl_sec: int = 300) -> None:
        self._lock = threading.RLock()
        self._requested_backend = backend
        self._idle_ttl_sec = idle_ttl_sec
        self._engine = None
        self._active_backend = "none"
        self._loaded = False
        self._load_count = 0
        self._last_load_time_ms = 0.0
        self._last_used_at = 0.0
        self._baseline_rss_mb = self._read_rss_mb()
        self._loaded_rss_mb = self._baseline_rss_mb
        self._stop_event = threading.Event()
        self._reaper = threading.Thread(target=self._idle_reaper_loop, daemon=True)
        self._reaper.start()

    @staticmethod
    def _read_rss_mb() -> float:
        return round(psutil.Process().memory_info().rss / (1024.0 * 1024.0), 2)

    def _idle_reaper_loop(self) -> None:
        while not self._stop_event.wait(15.0):
            with self._lock:
                if (
                    self._loaded
                    and self._idle_ttl_sec > 0
                    and (time.time() - self._last_used_at) > self._idle_ttl_sec
                ):
                    self.evict()

    def _ensure_loaded(self) -> Tuple[bool, float]:
        """Load OCR engine on demand. Returns (was_cold_loaded, load_time_ms)."""
        with self._lock:
            if self._loaded:
                self._last_used_at = time.time()
                return False, 0.0

            t0 = time.perf_counter()
            backend_choice = self._requested_backend

            if backend_choice in ("auto", "rapidocr"):
                try:
                    from rapidocr import RapidOCR  # type: ignore

                    self._engine = RapidOCR(params={"Global.use_cls": False})
                    self._active_backend = "rapidocr-onnx-cpu"
                    self._loaded = True
                except Exception:
                    if backend_choice == "rapidocr":
                        raise

            if not self._loaded:
                import pytesseract  # type: ignore

                pytesseract.pytesseract.tesseract_cmd = settings.TESSERACT_CMD
                self._engine = pytesseract
                self._active_backend = "pytesseract-local"
                self._loaded = True

            self._last_load_time_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self._loaded_rss_mb = self._read_rss_mb()
            self._last_used_at = time.time()
            self._load_count += 1
            return True, self._last_load_time_ms

    def extract_lines(self, bgr: np.ndarray) -> Tuple[List[OCRLine], bool, float, str]:
        """Run OCR line detection and text extraction on a BGR image."""
        was_cold, load_ms = self._ensure_loaded()
        with self._lock:
            self._last_used_at = time.time()
            backend = self._active_backend
            engine = self._engine

        # Fast-path blank canvas check: skip ONNX inference when <0.04% non-white pixels exist
        if float(np.mean(bgr < 235)) < 0.0004:
            return [], was_cold, load_ms, backend

        if backend == "rapidocr-onnx-cpu":
            lines = self._run_rapidocr(engine, bgr)
        else:
            lines = self._run_tesseract(engine, bgr)

        return lines, was_cold, load_ms, backend

    @staticmethod
    def _run_rapidocr(engine, bgr: np.ndarray) -> List[OCRLine]:
        result = engine(bgr)
        if result is None:
            return []

        out: List[OCRLine] = []
        # Handle RapidOCR v2+ RapidOCROutput object
        if hasattr(result, "boxes") and hasattr(result, "txts"):
            boxes = getattr(result, "boxes", None)
            txts = getattr(result, "txts", None)
            scores = getattr(result, "scores", None)
            if boxes is None or txts is None:
                return []
            if scores is None:
                scores = [1.0] * len(txts)
            for box, txt, score in zip(boxes, txts, scores):
                clean = str(txt).strip()
                if not clean:
                    continue
                pts = np.array(box, dtype=np.int32)
                x1, y1 = int(pts[:, 0].min()), int(pts[:, 1].min())
                x2, y2 = int(pts[:, 0].max()), int(pts[:, 1].max())
                out.append(OCRLine(text=clean, confidence=round(float(score), 4), bbox=[x1, y1, x2, y2]))
            return out

        # Handle legacy tuple format: ([ [box, text, score], ... ], elapse)
        items = result[0] if isinstance(result, tuple) else result
        if not items:
            return []
        for item in items:
            if not isinstance(item, (list, tuple)) or len(item) < 3:
                continue
            box, txt, score = item[0], item[1], item[2]
            clean = str(txt).strip()
            if not clean:
                continue
            pts = np.array(box, dtype=np.int32)
            x1, y1 = int(pts[:, 0].min()), int(pts[:, 1].min())
            x2, y2 = int(pts[:, 0].max()), int(pts[:, 1].max())
            out.append(OCRLine(text=clean, confidence=round(float(score), 4), bbox=[x1, y1, x2, y2]))
        return out

    @staticmethod
    def _run_tesseract(pytesseract_mod, bgr: np.ndarray) -> List[OCRLine]:
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        # Upscale small images slightly for sharper Tesseract word bounding boxes
        h, w = gray.shape
        scale = 1.0
        if max(h, w) < 900:
            scale = 1.5
            gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)

        data = pytesseract_mod.image_to_data(
            gray, output_type=pytesseract_mod.Output.DICT, config="--psm 6"
        )
        grouped = {}
        n = len(data["text"])
        for i in range(n):
            word = (data["text"][i] or "").strip()
            conf_raw = data["conf"][i]
            try:
                conf = float(conf_raw)
            except Exception:
                conf = -1.0
            if not word or conf < 25.0:
                continue

            key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
            x1 = int(data["left"][i] / scale)
            y1 = int(data["top"][i] / scale)
            x2 = int((data["left"][i] + data["width"][i]) / scale)
            y2 = int((data["top"][i] + data["height"][i]) / scale)
            if key not in grouped:
                grouped[key] = {
                    "words": [word],
                    "confs": [conf / 100.0],
                    "bbox": [x1, y1, x2, y2],
                }
            else:
                g = grouped[key]
                g["words"].append(word)
                g["confs"].append(conf / 100.0)
                g["bbox"] = [
                    min(g["bbox"][0], x1),
                    min(g["bbox"][1], y1),
                    max(g["bbox"][2], x2),
                    max(g["bbox"][3], y2),
                ]

        out: List[OCRLine] = []
        for g in grouped.values():
            text = " ".join(g["words"]).strip()
            if len(text) < 2:
                continue
            avg_conf = sum(g["confs"]) / max(len(g["confs"]), 1)
            out.append(
                OCRLine(
                    text=text,
                    confidence=round(avg_conf, 4),
                    bbox=g["bbox"],
                )
            )
        return out

    def evict(self) -> dict:
        """Unload OCR model from RAM and run garbage collection."""
        with self._lock:
            was_loaded = self._loaded
            self._engine = None
            self._loaded = False
            self._active_backend = "none"
            gc.collect()
            current_rss = self._read_rss_mb()
            return {
                "evicted": was_loaded,
                "loaded": False,
                "current_rss_mb": current_rss,
                "baseline_rss_mb": self._baseline_rss_mb,
            }

    def status(self) -> dict:
        with self._lock:
            current_rss = self._read_rss_mb()
            idle_sec = round(time.time() - self._last_used_at, 1) if self._loaded else 0.0
            until_evict = (
                max(0.0, round(self._idle_ttl_sec - idle_sec, 1)) if self._loaded else 0.0
            )
            return {
                "loaded": self._loaded,
                "backend": self._active_backend if self._loaded else f"unloaded ({self._requested_backend})",
                "baseline_rss_mb": self._baseline_rss_mb,
                "loaded_rss_mb": self._loaded_rss_mb if self._loaded else self._baseline_rss_mb,
                "current_rss_mb": current_rss,
                "ram_delta_mb": round(max(0.0, current_rss - self._baseline_rss_mb), 2),
                "last_load_time_ms": self._last_load_time_ms,
                "load_count": self._load_count,
                "idle_ttl_sec": self._idle_ttl_sec,
                "seconds_until_evict": until_evict,
            }


lazy_ocr = LazyOCREngine(
    backend=settings.OCR_BACKEND,
    idle_ttl_sec=settings.LAZY_IDLE_TTL_SEC,
)
