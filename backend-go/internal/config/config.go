package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Config holds runtime configuration for the Go API Gateway and SSE broker.
type Config struct {
	Port               string
	RedisAddr          string
	WorkerURL          string
	ArtifactDir        string
	CORSAllowedOrigins []string
	CacheTTLSec        int
	MaxUploadBytes     int64
}

// Load reads environment variables with safe defaults for both Docker and local dev.
func Load() Config {
	artifactDir := getEnv("ARTIFACT_DIR", filepath.Join("..", "data", "artifacts"))
	absDir, err := filepath.Abs(artifactDir)
	if err == nil {
		artifactDir = absDir
	}

	originsRaw := getEnv("CORS_ALLOWED_ORIGINS", "*")
	var origins []string
	for _, item := range strings.Split(originsRaw, ",") {
		trimmed := strings.TrimSpace(item)
		if trimmed != "" {
			origins = append(origins, trimmed)
		}
	}
	if len(origins) == 0 {
		origins = []string{"*"}
	}

	return Config{
		Port:               getEnv("PORT", "8080"),
		RedisAddr:          strings.TrimSpace(os.Getenv("REDIS_ADDR")),
		WorkerURL:          strings.TrimRight(getEnv("WORKER_URL", "http://localhost:8001"), "/"),
		ArtifactDir:        artifactDir,
		CORSAllowedOrigins: origins,
		CacheTTLSec:        getEnvInt("CACHE_TTL_SEC", 3600),
		MaxUploadBytes:     int64(getEnvInt("MAX_UPLOAD_MB", 15)) * 1024 * 1024,
	}
}

func getEnv(key, fallback string) string {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		return fallback
	}
	return val
}

func getEnvInt(key string, fallback int) int {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(val)
	if err != nil || parsed <= 0 {
		return fallback
	}
	return parsed
}
