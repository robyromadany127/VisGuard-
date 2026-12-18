package models

import "time"

// MetadataFinding represents a suspicious metadata chunk, EXIF entry, or trailing payload.
type MetadataFinding struct {
	Source          string   `json:"source"`
	Key             string   `json:"key"`
	ValuePreview    string   `json:"value_preview"`
	MatchedPatterns []string `json:"matched_patterns,omitempty"`
	Severity        string   `json:"severity"` // low, medium, high
}

// Layer1Result captures native Go binary, format, metadata, and EOF integrity checks.
type Layer1Result struct {
	DetectedFormat     string            `json:"detected_format"`
	DeclaredExtension  string            `json:"declared_extension"`
	ExtensionMismatch  bool              `json:"extension_mismatch"`
	FileSizeBytes      int64             `json:"file_size_bytes"`
	TrailingBytes      int64             `json:"trailing_bytes"`
	TrailingPreview    string            `json:"trailing_preview,omitempty"`
	MetadataCount      int               `json:"metadata_count"`
	Findings           []MetadataFinding `json:"findings"`
	RiskScore          int               `json:"risk_score"`
	Passed             bool              `json:"passed"`
	ElapsedMs          float64           `json:"elapsed_ms"`
}

// Layer2Result captures CV forensic signal analysis and generated reveal artifact URLs.
type Layer2Result struct {
	Width                int               `json:"width"`
	Height               int               `json:"height"`
	HasAlpha             bool              `json:"has_alpha"`
	HasAlphaStealth      bool              `json:"has_alpha_stealth"`
	AlphaAnomalyScore    float64           `json:"alpha_anomaly_score"`
	LowContrastEnergy    float64           `json:"low_contrast_energy"`
	MaxResidualDelta     float64           `json:"max_residual_delta"`
	LaplacianVariance    float64           `json:"laplacian_variance"`
	EarlyExitRecommended bool              `json:"early_exit_recommended"`
	ArtifactURLs         map[string]string `json:"artifact_urls"`
	ElapsedMs            float64           `json:"elapsed_ms"`
}

// TextBoxFinding describes an OCR-detected region and its source view.
type TextBoxFinding struct {
	View       string    `json:"view"` // original, stealth_reveal, alpha_reveal, clahe
	Text       string    `json:"text"`
	Confidence float64   `json:"confidence"`
	BBox       [4]int    `json:"bbox"` // [x1, y1, x2, y2]
	IsStealth  bool      `json:"is_stealth"`
	IsFlagged  bool      `json:"is_flagged"`
	Category   string    `json:"category"` // benign, override_injection, figstep_jailbreak, stealth_hidden
	Reasons    []string  `json:"reasons,omitempty"`
}

// Layer3Result captures lazy OCR extraction and visual prompt injection scoring.
type Layer3Result struct {
	SkippedEarlyExit     bool             `json:"skipped_early_exit"`
	OCRBackend           string           `json:"ocr_backend"`
	ModelWasColdLoaded   bool             `json:"model_was_cold_loaded"`
	ModelLoadTimeMs      float64          `json:"model_load_time_ms"`
	StealthTextDetected  bool             `json:"stealth_text_detected"`
	FigStepDetected      bool             `json:"figstep_detected"`
	PromptInjectDetected bool             `json:"prompt_inject_detected"`
	OriginalText         string           `json:"original_text"`
	ForensicText         string           `json:"forensic_text"`
	AlphaText            string           `json:"alpha_text"`
	Findings             []TextBoxFinding `json:"findings"`
	TriggeredRules       []string         `json:"triggered_rules"`
	RiskScore            int              `json:"risk_score"`
	ElapsedMs            float64          `json:"elapsed_ms"`
}

// SanitizationResult describes the auto-cleaned image output safe for downstream VLM use.
type SanitizationResult struct {
	MetadataStripped bool    `json:"metadata_stripped"`
	AlphaFlattened   bool    `json:"alpha_flattened"`
	RegionsInpainted int     `json:"regions_inpainted"`
	SanitizedURL     string  `json:"sanitized_url"`
	OverlayURL       string  `json:"overlay_url"`
	ElapsedMs        float64 `json:"elapsed_ms"`
}

// ScanResult is the complete 3-layer audit record stored in Redis/memory and streamed via SSE.
type ScanResult struct {
	JobID            string              `json:"job_id"`
	SHA256           string              `json:"sha256"`
	Filename         string              `json:"filename"`
	Status           string              `json:"status"` // queued, processing, completed, error
	Verdict          string              `json:"verdict"` // SAFE, SUSPICIOUS, BLOCKED
	OverallRiskScore int                 `json:"overall_risk_score"`
	Summary          string              `json:"summary"`
	CacheHit         bool                `json:"cache_hit"`
	CreatedAt        time.Time           `json:"created_at"`
	CompletedAt      *time.Time          `json:"completed_at,omitempty"`
	TotalElapsedMs   float64             `json:"total_elapsed_ms"`
	Layer1           Layer1Result        `json:"layer1"`
	Layer2           *Layer2Result       `json:"layer2,omitempty"`
	Layer3           *Layer3Result       `json:"layer3,omitempty"`
	Sanitization     *SanitizationResult `json:"sanitization,omitempty"`
	Error            string              `json:"error,omitempty"`
}

// JobEnvelope is pushed onto Redis queue or sent directly to Python CV worker.
type JobEnvelope struct {
	JobID     string       `json:"job_id"`
	SHA256    string       `json:"sha256"`
	Filename  string       `json:"filename"`
	InputPath string       `json:"input_path"`
	Layer1    Layer1Result `json:"layer1"`
	CreatedAt time.Time    `json:"created_at"`
}

// SSEMessage represents a single real-time stage event delivered over Server-Sent Events.
type SSEMessage struct {
	JobID     string      `json:"job_id"`
	Stage     string      `json:"stage"` // layer1_done, layer2_done, layer3_done, sanitized_done, completed, error
	ElapsedMs float64     `json:"elapsed_ms,omitempty"`
	Payload   interface{} `json:"payload,omitempty"`
}

// TelemetryResponse aggregates Redis, Cloudflare, and Python Lazy OCR worker telemetry.
type TelemetryResponse struct {
	Mode       string                 `json:"mode"`
	Cloudflare map[string]string      `json:"cloudflare"`
	Redis      map[string]interface{} `json:"redis"`
	Worker     map[string]interface{} `json:"worker"`
	History    []ScanResult           `json:"history"`
}
