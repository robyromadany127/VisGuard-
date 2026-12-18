# VisGuard — Defense-in-Depth Image Security & Visual Prompt Injection Guardrail

Aplikasi UAS **Advanced Computer Vision** (Magister Teknik Informatika, Universitas Pamulang) yang mengimplementasikan sistem pengamanan citra **3 lapisan** untuk mendeteksi penyusupan kode/metadata maupun serangan *Visual Prompt Injection* (*FigStep AAAI 2025*, *Stealth Low-Contrast* $\Delta I \ge 3$, dan *Alpha-Channel Stealth*) sebelum citra diproses oleh *Vision-Language Model* (VLM).

---

## Arsitektur Sistem

```text
[React + Vite + Tailwind FE (:8888 / Cloudflare Workers)]
                         │ HTTP REST & SSE (proxy_buffering off)
                         ▼
[Go API Gateway + Layer 1 Binary/EOF Audit (:8880)]
        │                                    ▲
        │ RPUSH / SHA-256 Cache              │ Pub/Sub -> SSE (no-transform, 15s heartbeat)
        ▼                                    │
[Redis 7 Alpine (Cache + Queue + Pub/Sub)]
        │ BLPOP
        ▼
[Python CV Worker: Layer 2 Forensics + Lazy RapidOCR ONNX + Telea Inpainting (:8001)]
```

### Komponen Utama
- **Frontend (`frontend/`):** React 18 + Vite + TypeScript + Tailwind CSS + Nginx. Menerapkan *route-level code splitting* (`React.lazy`), *viewport image lazy loading* (`IntersectionObserver`), *interactive Before/After slider*, serta dukungan **Cloudflare Workers Static Assets** (`wrangler.jsonc`).
- **API Gateway & Layer 1 (`backend-go/`):** Go 1.23 REST API & SSE Broker (`WriteTimeout: 0`, `Cache-Control: no-cache, no-transform`, heartbeat 15s untuk proxy Cloudflare), **Layer 1 Native Binary/PNG/JPEG/EOF Inspector** (<1 ms), dan SHA-256 cache lookup (otomatis *fallback* ke `MemoryStore` saat dijalankan lokal tanpa Redis).
- **CV Forensic & Lazy OCR Worker (`cv-worker/`):** Python FastAPI + OpenCV (**Alpha Reveal**, **CIELAB $L^*$ CLAHE**, **Rank-Order Median-Background Residual $k=21$**) + **Lazy-Loaded RapidOCR ONNX CPU** (`Global.use_cls=False`, *idle TTL eviction* otomatis, dan fallback Tesseract lokal) + **Telea Inpainting Auto-Sanitizer**.
- **Orkestrasi (`docker-compose.yml`):** 4 layanan inti (`redis`, `cv-worker`, `api-go`, `fe`) + profil opsional `cloudflared` untuk **Cloudflare Tunnel**.

---

## Struktur Repositori

```text
VisGuard-/
├── backend-go/                 # Go API Gateway, Layer 1 Binary Inspector & SSE Broker
│   ├── cmd/server/main.go
│   ├── internal/
│   │   ├── config/config.go
│   │   ├── inspector/          # layer1.go & inspector_test.go (4/4 unit tests)
│   │   ├── models/types.go
│   │   ├── server/handlers.go
│   │   └── store/store.go      # RedisStore + MemoryStore fallback
│   ├── Dockerfile
│   └── go.mod
├── cv-worker/                  # Python CV Forensics, Lazy ONNX OCR, Risk Engine & Sanitizer
│   ├── app/
│   │   ├── layer2_forensic.py  # Alpha Reveal, CIELAB CLAHE, Median-Residual (ΔI >= 3)
│   │   ├── layer3_ocr_lazy.py  # LazyOCREngine + Idle TTL Eviction
│   │   ├── risk_engine.py      # FigStep (AAAI 2025), Override, Stealth IoU Discrepancy
│   │   ├── sanitizer.py        # Metadata strip + Telea Inpainting
│   │   ├── simulator.py        # 4-mode Red-Team Attack Generator
│   │   ├── benchmark.py        # S2 10-case quantitative benchmark
│   │   ├── pipeline.py
│   │   ├── main.py
│   │   └── tests/test_pipeline.py
│   ├── Dockerfile
│   ├── requirements.txt
│   └── requirements-local.txt
├── frontend/                   # React + Vite + TS + Tailwind + Nginx + Cloudflare Workers
│   ├── src/
│   │   ├── components/         # LazyForensicImage, BeforeAfterSlider, SseStageTimeline
│   │   ├── pages/              # ScannerPage, AttackLabPage, BenchmarkPage, TelemetryPage
│   │   ├── api.ts
│   │   └── types.ts
│   ├── Dockerfile
│   ├── nginx.conf              # SSE proxy_buffering off + CF headers
│   └── wrangler.jsonc          # Cloudflare Workers Static Assets SPA
├── notebooks/                  # Jupyter Notebook eksperimen & visualisasi S2
├── docs/THEORY.md              # Formulasi matematis 3 lapisan & sitasi 2024–2025
├── scripts/run-local.ps1       # Mode pengembangan lokal Windows tanpa Docker/Redis
├── docker-compose.yml          # Stack lengkap + profil cloudflare
├── .env.example
└── .gitignore
```

---

## Cara Menjalankan

### 1. Clone Repositori
```bash
git clone https://github.com/robyromadany127/VisGuard-.git
cd VisGuard-
```

### 2. Opsi A — Docker Compose (Produksi / Demo Lengkap dengan Redis & SSE)
```bash
cp .env.example .env
docker compose up -d --build
```
Akses aplikasi di **`http://localhost:8888`** (Go API Gateway tersedia di `http://localhost:8880`).

### 3. Opsi B — Docker Compose + Cloudflare Tunnel (`cloudflared`)
1. Isi `CLOUDFLARE_TUNNEL_TOKEN` di file `.env` dan arahkan *Public Hostname* di Cloudflare Zero Trust Dashboard ke `http://fe:80`.
2. Jalankan profil Cloudflare:
```bash
docker compose --profile cloudflare up -d --build
```

### 4. Opsi C — Deploy Frontend ke Cloudflare Workers Static Assets
```bash
cd frontend
npm install
# Set VITE_API_BASE ke domain Tunnel backend jika FE di-host terpisah:
# VITE_API_BASE=https://visguard-api.yourdomain.com npm run build
npm run build
npx wrangler deploy
```

### 5. Opsi D — Pengembangan Lokal di Windows (Tanpa Docker / Redis)
```powershell
.\scripts\run-local.ps1
```
Mode ini menjalankan Python CV Worker (`:8801`), Go API dalam mode `MemoryStore` (`:8880`), dan Vite FE (`:8873`).

---

## Pengujian Otomatis

```bash
# Unit test Go Layer 1 Binary/EXIF/PNG/EOF Inspector (4/4 PASS)
cd backend-go && go test -v ./...

# Unit test Python CV Pipeline & Lazy OCR (5/5 PASS)
cd cv-worker && python -m unittest discover -s app/tests -v
```

---

## Ringkasan Evaluasi & Efisiensi Docker

| Komponen / Metrik | Hasil Terverifikasi |
| :--- | :--- |
| **Container Footprint** | `api-go` `15,8 MB` (~8,7 MiB RAM) • `fe` `48,5 MB` (~10,3 MiB RAM) • `redis:7-alpine` `39,1 MB` (~11,3 MiB RAM) • `cv-worker` `1,27 GB` (~91 MiB idle → ~265–278 MiB loaded, tanpa PyTorch) |
| **Benchmark S2 (`rapidocr-onnx-cpu`, 10 Uji)** | Baseline OCR: Recall `37,5%` / F1 `54,55%` → **VisGuard 3-Layer: Precision `100%` / Recall `100%` / F1 `100%`** (`0 FP`, `53,12s`) |

---

## Referensi Ilmiah Utama (2024–2025)
- **Gong, Y., Ran, D., Liu, J., Wang, C., Cong, T., Wang, A., Duan, S., & Wang, X. (2025).** FigStep: Jailbreaking Large Vision-Language Models via Typographic Visual Prompts. *AAAI-25*, 39(22), 23951–23959. https://doi.org/10.1609/aaai.v39i22.34568
- **Li, Y., Guo, H., Zhou, K., Zhao, W. X., & Wen, J.-R. (2024).** Images are Achilles' Heel of Alignment: Exploiting Visual Vulnerabilities for Jailbreaking Multimodal Large Language Models. *Computer Vision – ECCV 2024* (LNCS, Vol. 15131, pp. 174–189). https://doi.org/10.1007/978-3-031-73464-9_11
- Kajian Matematis Lengkap: [`docs/THEORY.md`](docs/THEORY.md) • Notebook Eksperimen: [`notebooks/visguard_s2_experiments.ipynb`](notebooks/visguard_s2_experiments.ipynb)
