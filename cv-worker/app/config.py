"""Runtime configuration for VisGuard Python CV Forensic & Lazy OCR Worker."""

import os
from pathlib import Path


def _default_tesseract_cmd() -> str:
    env_cmd = os.getenv("TESSERACT_CMD", "").strip()
    if env_cmd:
        return env_cmd
    win_default = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")
    if win_default.exists():
        return str(win_default)
    return "tesseract"


class Settings:
    REDIS_URL: str = os.getenv("REDIS_URL", "").strip()
    ARTIFACT_DIR: Path = Path(
        os.getenv(
            "ARTIFACT_DIR",
            str(Path(__file__).resolve().parents[2] / "data" / "artifacts"),
        )
    ).resolve()
    OCR_BACKEND: str = os.getenv("OCR_BACKEND", "auto").strip().lower()
    LAZY_IDLE_TTL_SEC: int = int(os.getenv("LAZY_IDLE_TTL_SEC", "300"))
    WORKER_PORT: int = int(os.getenv("WORKER_PORT", "8001"))
    TESSERACT_CMD: str = _default_tesseract_cmd()
    CACHE_TTL_SEC: int = int(os.getenv("CACHE_TTL_SEC", "3600"))


settings = Settings()
settings.ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
