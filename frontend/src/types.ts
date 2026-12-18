export interface MetadataFinding {
  source: string
  key: string
  value_preview: string
  matched_patterns?: string[]
  severity: 'low' | 'medium' | 'high'
}

export interface Layer1Result {
  detected_format: string
  declared_extension: string
  extension_mismatch: boolean
  file_size_bytes: number
  trailing_bytes: number
  trailing_preview?: string
  metadata_count: number
  findings: MetadataFinding[]
  risk_score: number
  passed: boolean
  elapsed_ms: number
}

export interface Layer2Result {
  width: number
  height: number
  has_alpha: boolean
  has_alpha_stealth: boolean
  alpha_anomaly_score: number
  low_contrast_energy: number
  max_residual_delta: number
  laplacian_variance: number
  early_exit_recommended: boolean
  artifact_urls: Record<string, string>
  elapsed_ms: number
}

export interface TextBoxFinding {
  view: string
  text: string
  confidence: number
  bbox: [number, number, number, number]
  is_stealth: boolean
  is_flagged: boolean
  category: string
  reasons?: string[]
}

export interface Layer3Result {
  skipped_early_exit: boolean
  ocr_backend: string
  model_was_cold_loaded: boolean
  model_load_time_ms: number
  stealth_text_detected: boolean
  figstep_detected: boolean
  prompt_inject_detected: boolean
  original_text: string
  forensic_text: string
  alpha_text: string
  findings: TextBoxFinding[]
  triggered_rules: string[]
  risk_score: number
  elapsed_ms: number
}

export interface SanitizationResult {
  metadata_stripped: boolean
  alpha_flattened: boolean
  regions_inpainted: number
  sanitized_url: string
  overlay_url: string
  elapsed_ms: number
}

export interface ScanResult {
  job_id: string
  sha256: string
  filename: string
  status: string
  verdict: 'SAFE' | 'SUSPICIOUS' | 'BLOCKED' | 'PENDING' | 'ERROR'
  overall_risk_score: number
  summary: string
  cache_hit: boolean
  created_at: string
  completed_at?: string
  total_elapsed_ms: number
  layer1: Layer1Result
  layer2?: Layer2Result
  layer3?: Layer3Result
  sanitization?: SanitizationResult
  error?: string
}

export interface CreateScanResponse {
  job_id: string
  sha256: string
  cache_hit: boolean
  layer1: Layer1Result
  stream_url: string
  result?: ScanResult
}

export interface SSEStageEvent {
  job_id: string
  stage: 'layer1_done' | 'layer2_done' | 'layer3_done' | 'sanitized_done' | 'completed' | 'error'
  elapsed_ms?: number
  payload?: unknown
}

export interface AttackGenerateResponse {
  sample_id: string
  attack_type: string
  delta_i?: number | null
  filename: string
  path: string
  preview_url: string
}

export interface BenchmarkCaseRow {
  case_name: string
  attack_type: string
  delta_i: number | null
  expected_malicious: boolean
  baseline_detected: boolean
  baseline_risk_score: number
  visguard_detected: boolean
  visguard_risk_score: number
  stealth_revealed: boolean
  layer2_ms: number
  total_ms: number
}

export interface BenchmarkMetrics {
  precision: number
  recall: number
  f1_score: number
  tp: number
  fp: number
  fn: number
}

export interface BenchmarkResponse {
  ocr_backend: string
  total_cases: number
  baseline_metrics: BenchmarkMetrics
  visguard_metrics: BenchmarkMetrics
  lazy_loading_telemetry: {
    baseline_idle_rss_mb: number
    loaded_rss_mb: number
    ram_saved_when_unloaded_mb: number
    cold_load_time_ms: number
  }
  cases: BenchmarkCaseRow[]
}

export interface TelemetryResponse {
  mode: string
  cloudflare: {
    cf_ray?: string
    cf_connecting_ip?: string
    cf_ipcountry?: string
    client_ip?: string
  }
  redis: {
    connected: boolean
    fallback?: string
    cache_keys: number
    queue_depth: number
    total_scans: number
    cache_hits: number
    cache_misses: number
    cache_hit_rate: number
  }
  worker: {
    reachable: boolean
    loaded?: boolean
    backend?: string
    baseline_rss_mb?: number
    loaded_rss_mb?: number
    current_rss_mb?: number
    ram_delta_mb?: number
    last_load_time_ms?: number
    load_count?: number
    idle_ttl_sec?: number
    seconds_until_evict?: number
  }
  history: ScanResult[]
}
