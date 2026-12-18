package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"visguard-api/internal/config"
	"visguard-api/internal/inspector"
	"visguard-api/internal/models"
	"visguard-api/internal/store"
)

var safeSegmentRe = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)

// Handler encapsulates HTTP routing, Layer 1 inspection, Redis/Memory dispatch, and Cloudflare-safe SSE.
type Handler struct {
	cfg        config.Config
	store      store.Store
	httpClient *http.Client
}

// NewHandler creates an HTTP handler backed by the given config and store.
func NewHandler(cfg config.Config, st store.Store) *Handler {
	_ = os.MkdirAll(cfg.ArtifactDir, 0o755)
	return &Handler{
		cfg:   cfg,
		store: st,
		httpClient: &http.Client{
			Timeout: 300 * time.Second,
		},
	}
}

// Routes registers all API endpoints and wraps them with Cloudflare + CORS middleware.
func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/health", h.handleHealth)
	mux.HandleFunc("POST /api/v1/scans", h.handleCreateScan)
	mux.HandleFunc("GET /api/v1/scans", h.handleListScans)
	mux.HandleFunc("GET /api/v1/scans/{job_id}", h.handleGetScan)
	mux.HandleFunc("GET /api/v1/scans/{job_id}/events", h.handleScanEvents)
	mux.HandleFunc("GET /api/v1/artifacts/{job_id}/{filename}", h.handleGetArtifact)
	mux.HandleFunc("POST /api/v1/attack/generate", h.handleProxyWorker("/internal/attack/generate"))
	mux.HandleFunc("POST /api/v1/benchmark/run", h.handleProxyWorker("/internal/benchmark/run"))
	mux.HandleFunc("GET /api/v1/system/telemetry", h.handleTelemetry)
	mux.HandleFunc("POST /api/v1/system/evict-model", h.handleProxyWorker("/internal/model/evict"))
	mux.HandleFunc("POST /api/v1/system/clear-cache", h.handleClearCache)

	return h.withMiddleware(mux)
}

func (h *Handler) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		allowed := h.resolveAllowedOrigin(origin)
		if allowed != "" {
			w.Header().Set("Access-Control-Allow-Origin", allowed)
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With")
		w.Header().Set("Access-Control-Expose-Headers", "X-CF-Ray, Content-Disposition")

		if cfRay := r.Header.Get("CF-Ray"); cfRay != "" {
			w.Header().Set("X-CF-Ray", cfRay)
		}

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) resolveAllowedOrigin(origin string) string {
	for _, o := range h.cfg.CORSAllowedOrigins {
		if o == "*" {
			return "*"
		}
		if origin != "" && strings.EqualFold(o, origin) {
			return origin
		}
	}
	return ""
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	workerStatus := h.fetchWorkerJSON(r.Context(), "/internal/health")
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"status":         "ok",
		"service":        "visguard-api-go",
		"mode":           h.store.Mode(),
		"cloudflare_ray": r.Header.Get("CF-Ray"),
		"client_ip":      clientIP(r),
		"worker_status":  workerStatus,
	})
}

func (h *Handler) handleCreateScan(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, h.cfg.MaxUploadBytes+1024*1024)
	if err := r.ParseMultipartForm(h.cfg.MaxUploadBytes); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid multipart upload or file exceeds max size"})
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing 'file' form field"})
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, h.cfg.MaxUploadBytes+1))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "failed reading uploaded file"})
		return
	}
	if int64(len(data)) > h.cfg.MaxUploadBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "file exceeds size limit"})
		return
	}

	bypassCache := strings.EqualFold(r.FormValue("bypass_cache"), "true") || strings.EqualFold(r.URL.Query().Get("bypass_cache"), "true")
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])
	jobID := newJobID()

	// Layer 1 executes deterministically in native Go in <1 ms
	layer1 := inspector.InspectBytes(data, header.Filename)
	h.store.RecordMetric(r.Context(), "total_scans", 1)

	if !bypassCache {
		if cached, ok, err := h.store.GetCachedResult(r.Context(), shaHex); err == nil && ok {
			h.store.RecordMetric(r.Context(), "cache_hits", 1)
			now := time.Now().UTC()
			cloned := *cached
			cloned.JobID = jobID
			cloned.Filename = header.Filename
			cloned.CacheHit = true
			cloned.CreatedAt = now
			cloned.CompletedAt = &now
			_ = h.store.SaveResult(r.Context(), &cloned)

			writeJSON(w, http.StatusAccepted, map[string]interface{}{
				"job_id":     jobID,
				"sha256":     shaHex,
				"cache_hit":  true,
				"layer1":     cloned.Layer1,
				"stream_url": fmt.Sprintf("/api/v1/scans/%s/events", jobID),
				"result":     cloned,
			})
			return
		}
	}

	h.store.RecordMetric(r.Context(), "cache_misses", 1)

	ext := strings.ToLower(filepath.Ext(header.Filename))
	if ext == "" || len(ext) > 8 {
		ext = ".png"
	}
	jobDir := filepath.Join(h.cfg.ArtifactDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed creating artifact workspace"})
		return
	}
	inputPath := filepath.Join(jobDir, "original"+ext)
	if err := os.WriteFile(inputPath, data, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed writing uploaded artifact"})
		return
	}

	now := time.Now().UTC()
	initial := &models.ScanResult{
		JobID:     jobID,
		SHA256:    shaHex,
		Filename:  header.Filename,
		Status:    "processing",
		Verdict:   "PENDING",
		CreatedAt: now,
		Layer1:    layer1,
	}
	_ = h.store.SaveResult(r.Context(), initial)

	env := &models.JobEnvelope{
		JobID:     jobID,
		SHA256:    shaHex,
		Filename:  header.Filename,
		InputPath: inputPath,
		Layer1:    layer1,
		CreatedAt: now,
	}

	if h.store.Mode() == "redis" {
		if err := h.store.EnqueueJob(r.Context(), env); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed enqueueing scan job to Redis"})
			return
		}
		_ = h.store.PublishEvent(r.Context(), jobID, models.SSEMessage{
			JobID:     jobID,
			Stage:     "layer1_done",
			ElapsedMs: layer1.ElapsedMs,
			Payload:   layer1,
		})
	} else {
		go h.dispatchLocalWorker(env)
	}

	writeJSON(w, http.StatusAccepted, map[string]interface{}{
		"job_id":     jobID,
		"sha256":     shaHex,
		"cache_hit":  false,
		"layer1":     layer1,
		"stream_url": fmt.Sprintf("/api/v1/scans/%s/events", jobID),
	})
}

// dispatchLocalWorker bridges local MemoryStore mode directly to Python CV worker via HTTP.
func (h *Handler) dispatchLocalWorker(env *models.JobEnvelope) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
		JobID:     env.JobID,
		Stage:     "layer1_done",
		ElapsedMs: env.Layer1.ElapsedMs,
		Payload:   env.Layer1,
	})

	body, _ := json.Marshal(env)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.cfg.WorkerURL+"/internal/process", bytes.NewReader(body))
	if err != nil {
		h.publishFailure(ctx, env, err.Error())
		return
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := h.httpClient.Do(req)
	if err != nil {
		h.publishFailure(ctx, env, "CV worker unreachable: "+err.Error())
		return
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode >= 400 {
		msg := fmt.Sprintf("worker returned %d: %s", resp.StatusCode, string(respBytes))
		h.publishFailure(ctx, env, msg)
		return
	}

	var result models.ScanResult
	if err := json.Unmarshal(respBytes, &result); err != nil {
		h.publishFailure(ctx, env, "invalid worker response JSON: "+err.Error())
		return
	}

	if result.Layer2 != nil {
		_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
			JobID:     env.JobID,
			Stage:     "layer2_done",
			ElapsedMs: result.Layer2.ElapsedMs,
			Payload:   result.Layer2,
		})
	}
	if result.Layer3 != nil {
		_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
			JobID:     env.JobID,
			Stage:     "layer3_done",
			ElapsedMs: result.Layer3.ElapsedMs,
			Payload:   result.Layer3,
		})
	}
	if result.Sanitization != nil {
		_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
			JobID:     env.JobID,
			Stage:     "sanitized_done",
			ElapsedMs: result.Sanitization.ElapsedMs,
			Payload:   result.Sanitization,
		})
	}

	_ = h.store.SaveResult(ctx, &result)
	_ = h.store.SetCachedResult(ctx, env.SHA256, &result)
	_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
		JobID:     env.JobID,
		Stage:     "completed",
		ElapsedMs: result.TotalElapsedMs,
		Payload:   result,
	})
}

func (h *Handler) publishFailure(ctx context.Context, env *models.JobEnvelope, reason string) {
	now := time.Now().UTC()
	failed := &models.ScanResult{
		JobID:       env.JobID,
		SHA256:      env.SHA256,
		Filename:    env.Filename,
		Status:      "error",
		Verdict:     "ERROR",
		CreatedAt:   env.CreatedAt,
		CompletedAt: &now,
		Layer1:      env.Layer1,
		Error:       reason,
	}
	_ = h.store.SaveResult(ctx, failed)
	_ = h.store.PublishEvent(ctx, env.JobID, models.SSEMessage{
		JobID:   env.JobID,
		Stage:   "error",
		Payload: map[string]string{"error": reason},
	})
}

func (h *Handler) handleScanEvents(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("job_id")
	if !safeSegmentRe.MatchString(jobID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid job_id"})
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "streaming unsupported"})
		return
	}

	// Cloudflare-compatible SSE headers (prevents edge proxy compression/buffering)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	subCh, cancelSub, err := h.store.SubscribeEvents(r.Context(), jobID)
	if err != nil {
		writeSSE(w, flusher, "error", map[string]string{"error": err.Error()})
		return
	}
	defer cancelSub()

	// Replay completed or current Layer 1 state so late SSE subscribers never stall
	if existing, found, _ := h.store.GetResult(r.Context(), jobID); found {
		writeSSE(w, flusher, "stage", models.SSEMessage{
			JobID:     jobID,
			Stage:     "layer1_done",
			ElapsedMs: existing.Layer1.ElapsedMs,
			Payload:   existing.Layer1,
		})
		if existing.Status == "completed" {
			if existing.Layer2 != nil {
				writeSSE(w, flusher, "stage", models.SSEMessage{JobID: jobID, Stage: "layer2_done", ElapsedMs: existing.Layer2.ElapsedMs, Payload: existing.Layer2})
			}
			if existing.Layer3 != nil {
				writeSSE(w, flusher, "stage", models.SSEMessage{JobID: jobID, Stage: "layer3_done", ElapsedMs: existing.Layer3.ElapsedMs, Payload: existing.Layer3})
			}
			if existing.Sanitization != nil {
				writeSSE(w, flusher, "stage", models.SSEMessage{JobID: jobID, Stage: "sanitized_done", ElapsedMs: existing.Sanitization.ElapsedMs, Payload: existing.Sanitization})
			}
			writeSSE(w, flusher, "stage", models.SSEMessage{
				JobID:     jobID,
				Stage:     "completed",
				ElapsedMs: existing.TotalElapsedMs,
				Payload:   existing,
			})
			return
		}
		if existing.Status == "error" {
			writeSSE(w, flusher, "stage", models.SSEMessage{
				JobID:   jobID,
				Stage:   "error",
				Payload: map[string]string{"error": existing.Error},
			})
			return
		}
	}

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": heartbeat\n\n")
			flusher.Flush()
		case msg, ok := <-subCh:
			if !ok {
				return
			}
			writeSSE(w, flusher, "stage", msg)
			if msg.Stage == "completed" || msg.Stage == "error" {
				return
			}
		}
	}
}

func (h *Handler) handleGetScan(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("job_id")
	if !safeSegmentRe.MatchString(jobID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid job_id"})
		return
	}
	res, found, err := h.store.GetResult(r.Context(), jobID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "scan job not found"})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleListScans(w http.ResponseWriter, r *http.Request) {
	items, err := h.store.ListHistory(r.Context(), 25)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"items": items})
}

func (h *Handler) handleGetArtifact(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("job_id")
	filename := r.PathValue("filename")
	if !safeSegmentRe.MatchString(jobID) || !safeSegmentRe.MatchString(filename) || strings.Contains(jobID, "..") || strings.Contains(filename, "..") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid artifact path"})
		return
	}

	fullPath := filepath.Join(h.cfg.ArtifactDir, jobID, filename)
	if _, err := os.Stat(fullPath); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "artifact not found"})
		return
	}

	w.Header().Set("Cache-Control", "public, max-age=3600")
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", "visguard_"+filename))
	}
	http.ServeFile(w, r, fullPath)
}

func (h *Handler) handleTelemetry(w http.ResponseWriter, r *http.Request) {
	history, _ := h.store.ListHistory(r.Context(), 15)
	workerInfo := h.fetchWorkerJSON(r.Context(), "/internal/model/status")
	resp := models.TelemetryResponse{
		Mode: h.store.Mode(),
		Cloudflare: map[string]string{
			"cf_ray":           r.Header.Get("CF-Ray"),
			"cf_connecting_ip": r.Header.Get("CF-Connecting-IP"),
			"cf_ipcountry":     r.Header.Get("CF-IPCountry"),
			"client_ip":        clientIP(r),
		},
		Redis:   h.store.Stats(r.Context()),
		Worker:  workerInfo,
		History: history,
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleClearCache(w http.ResponseWriter, r *http.Request) {
	deleted, err := h.store.ClearCache(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"cleared_keys": deleted,
		"mode":         h.store.Mode(),
	})
}

func (h *Handler) handleProxyWorker(workerPath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, h.cfg.MaxUploadBytes))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "failed reading request body"})
			return
		}
		req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, h.cfg.WorkerURL+workerPath, bytes.NewReader(body))
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		if ct := r.Header.Get("Content-Type"); ct != "" {
			req.Header.Set("Content-Type", ct)
		} else {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := h.httpClient.Do(req)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "CV worker unavailable: " + err.Error()})
			return
		}
		defer resp.Body.Close()

		w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
		w.WriteHeader(resp.StatusCode)
		if _, copyErr := io.Copy(w, resp.Body); copyErr != nil {
			log.Printf("[proxy] error copying response: %v", copyErr)
		}
	}
}

func (h *Handler) fetchWorkerJSON(ctx context.Context, path string) map[string]interface{} {
	c, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(c, http.MethodGet, h.cfg.WorkerURL+path, nil)
	if err != nil {
		return map[string]interface{}{"reachable": false, "error": err.Error()}
	}
	resp, err := h.httpClient.Do(req)
	if err != nil {
		return map[string]interface{}{"reachable": false, "error": err.Error()}
	}
	defer resp.Body.Close()
	var out map[string]interface{}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return map[string]interface{}{"reachable": false, "error": err.Error()}
	}
	out["reachable"] = true
	return out
}

func writeSSE(w http.ResponseWriter, flusher http.Flusher, event string, data interface{}) {
	b, _ := json.Marshal(data)
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, string(b))
	flusher.Flush()
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func clientIP(r *http.Request) string {
	if ip := r.Header.Get("CF-Connecting-IP"); ip != "" {
		return ip
	}
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		return strings.TrimSpace(parts[0])
	}
	return r.RemoteAddr
}

func newJobID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("vg_%d_%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}
