package store

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"

	"visguard-api/internal/models"
)

const (
	keyCachePrefix  = "visguard:cache:"
	keyResultPrefix = "visguard:result:"
	keyHistory      = "visguard:history"
	keyJobs         = "visguard:jobs"
	keyEventPrefix  = "visguard:events:"
	keyStats        = "visguard:stats"
)

// Store abstracts Redis vs in-memory local fallback so the app runs cleanly with or without Redis.
type Store interface {
	Mode() string
	GetCachedResult(ctx context.Context, sha256 string) (*models.ScanResult, bool, error)
	SetCachedResult(ctx context.Context, sha256 string, res *models.ScanResult) error
	ClearCache(ctx context.Context) (int64, error)
	SaveResult(ctx context.Context, res *models.ScanResult) error
	GetResult(ctx context.Context, jobID string) (*models.ScanResult, bool, error)
	ListHistory(ctx context.Context, limit int64) ([]models.ScanResult, error)
	EnqueueJob(ctx context.Context, job *models.JobEnvelope) error
	PublishEvent(ctx context.Context, jobID string, msg models.SSEMessage) error
	SubscribeEvents(ctx context.Context, jobID string) (<-chan models.SSEMessage, func(), error)
	RecordMetric(ctx context.Context, field string, delta int64)
	Stats(ctx context.Context) map[string]interface{}
	Close() error
}

// New creates a RedisStore when REDIS_ADDR is reachable, otherwise transparently falls back to MemoryStore.
func New(redisAddr string, cacheTTLSec int) Store {
	if redisAddr != "" {
		client := redis.NewClient(&redis.Options{
			Addr:         redisAddr,
			DialTimeout:  2 * time.Second,
			ReadTimeout:  3 * time.Second,
			WriteTimeout: 3 * time.Second,
		})
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := client.Ping(ctx).Err(); err == nil {
			log.Printf("[store] Connected to Redis at %s", redisAddr)
			return &RedisStore{
				client:   client,
				cacheTTL: time.Duration(cacheTTLSec) * time.Second,
			}
		} else {
			log.Printf("[store] Redis unreachable at %s (%v); falling back to MemoryStore", redisAddr, err)
			_ = client.Close()
		}
	} else {
		log.Printf("[store] REDIS_ADDR empty; running in standalone MemoryStore mode")
	}
	return newMemoryStore(time.Duration(cacheTTLSec) * time.Second)
}

// ---------------- RedisStore ----------------

type RedisStore struct {
	client   *redis.Client
	cacheTTL time.Duration
}

func (r *RedisStore) Mode() string { return "redis" }

func (r *RedisStore) GetCachedResult(ctx context.Context, sha256 string) (*models.ScanResult, bool, error) {
	raw, err := r.client.Get(ctx, keyCachePrefix+sha256).Result()
	if errors.Is(err, redis.Nil) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var res models.ScanResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return nil, false, err
	}
	return &res, true, nil
}

func (r *RedisStore) SetCachedResult(ctx context.Context, sha256 string, res *models.ScanResult) error {
	b, err := json.Marshal(res)
	if err != nil {
		return err
	}
	return r.client.Set(ctx, keyCachePrefix+sha256, b, r.cacheTTL).Err()
}

func (r *RedisStore) ClearCache(ctx context.Context) (int64, error) {
	var deleted int64
	iter := r.client.Scan(ctx, 0, keyCachePrefix+"*", 100).Iterator()
	for iter.Next(ctx) {
		if err := r.client.Del(ctx, iter.Val()).Err(); err == nil {
			deleted++
		}
	}
	return deleted, iter.Err()
}

func (r *RedisStore) SaveResult(ctx context.Context, res *models.ScanResult) error {
	b, err := json.Marshal(res)
	if err != nil {
		return err
	}
	pipe := r.client.Pipeline()
	pipe.Set(ctx, keyResultPrefix+res.JobID, b, 24*time.Hour)
	if res.Status == "completed" {
		pipe.LPush(ctx, keyHistory, b)
		pipe.LTrim(ctx, keyHistory, 0, 49)
	}
	_, err = pipe.Exec(ctx)
	return err
}

func (r *RedisStore) GetResult(ctx context.Context, jobID string) (*models.ScanResult, bool, error) {
	raw, err := r.client.Get(ctx, keyResultPrefix+jobID).Result()
	if errors.Is(err, redis.Nil) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var res models.ScanResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return nil, false, err
	}
	return &res, true, nil
}

func (r *RedisStore) ListHistory(ctx context.Context, limit int64) ([]models.ScanResult, error) {
	items, err := r.client.LRange(ctx, keyHistory, 0, limit-1).Result()
	if err != nil {
		return nil, err
	}
	out := make([]models.ScanResult, 0, len(items))
	for _, raw := range items {
		var item models.ScanResult
		if err := json.Unmarshal([]byte(raw), &item); err == nil {
			out = append(out, item)
		}
	}
	return out, nil
}

func (r *RedisStore) EnqueueJob(ctx context.Context, job *models.JobEnvelope) error {
	b, err := json.Marshal(job)
	if err != nil {
		return err
	}
	return r.client.RPush(ctx, keyJobs, b).Err()
}

func (r *RedisStore) PublishEvent(ctx context.Context, jobID string, msg models.SSEMessage) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	return r.client.Publish(ctx, keyEventPrefix+jobID, b).Err()
}

func (r *RedisStore) SubscribeEvents(ctx context.Context, jobID string) (<-chan models.SSEMessage, func(), error) {
	pubsub := r.client.Subscribe(ctx, keyEventPrefix+jobID)
	if _, err := pubsub.Receive(ctx); err != nil {
		_ = pubsub.Close()
		return nil, nil, err
	}
	out := make(chan models.SSEMessage, 16)
	ch := pubsub.Channel()
	go func() {
		defer close(out)
		for m := range ch {
			var parsed models.SSEMessage
			if err := json.Unmarshal([]byte(m.Payload), &parsed); err == nil {
				select {
				case out <- parsed:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	cancel := func() { _ = pubsub.Close() }
	return out, cancel, nil
}

func (r *RedisStore) RecordMetric(ctx context.Context, field string, delta int64) {
	_ = r.client.HIncrBy(ctx, keyStats, field, delta).Err()
}

func (r *RedisStore) Stats(ctx context.Context) map[string]interface{} {
	statsMap, _ := r.client.HGetAll(ctx, keyStats).Result()
	qLen, _ := r.client.LLen(ctx, keyJobs).Result()

	var cacheKeys int64
	iter := r.client.Scan(ctx, 0, keyCachePrefix+"*", 100).Iterator()
	for iter.Next(ctx) {
		cacheKeys++
	}

	hits := parseInt64(statsMap["cache_hits"])
	misses := parseInt64(statsMap["cache_misses"])
	total := hits + misses
	hitRate := 0.0
	if total > 0 {
		hitRate = float64(hits) / float64(total) * 100.0
	}

	return map[string]interface{}{
		"connected":      true,
		"cache_keys":     cacheKeys,
		"queue_depth":    qLen,
		"total_scans":    parseInt64(statsMap["total_scans"]),
		"cache_hits":     hits,
		"cache_misses":   misses,
		"cache_hit_rate": hitRate,
	}
}

func (r *RedisStore) Close() error { return r.client.Close() }

// ---------------- MemoryStore (Local Dev Fallback) ----------------

type cacheEntry struct {
	result    models.ScanResult
	expiresAt time.Time
}

type MemoryStore struct {
	mu       sync.RWMutex
	cache    map[string]cacheEntry
	results  map[string]models.ScanResult
	history  []models.ScanResult
	subs     map[string][]chan models.SSEMessage
	metrics  map[string]int64
	cacheTTL time.Duration
}

func newMemoryStore(ttl time.Duration) *MemoryStore {
	return &MemoryStore{
		cache:    make(map[string]cacheEntry),
		results:  make(map[string]models.ScanResult),
		history:  make([]models.ScanResult, 0, 50),
		subs:     make(map[string][]chan models.SSEMessage),
		metrics:  make(map[string]int64),
		cacheTTL: ttl,
	}
}

func (m *MemoryStore) Mode() string { return "memory" }

func (m *MemoryStore) GetCachedResult(_ context.Context, sha256 string) (*models.ScanResult, bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	entry, ok := m.cache[sha256]
	if !ok || time.Now().After(entry.expiresAt) {
		return nil, false, nil
	}
	copyRes := entry.result
	return &copyRes, true, nil
}

func (m *MemoryStore) SetCachedResult(_ context.Context, sha256 string, res *models.ScanResult) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cache[sha256] = cacheEntry{
		result:    *res,
		expiresAt: time.Now().Add(m.cacheTTL),
	}
	return nil
}

func (m *MemoryStore) ClearCache(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := int64(len(m.cache))
	m.cache = make(map[string]cacheEntry)
	return n, nil
}

func (m *MemoryStore) SaveResult(_ context.Context, res *models.ScanResult) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.results[res.JobID] = *res
	if res.Status == "completed" {
		m.history = append([]models.ScanResult{*res}, m.history...)
		if len(m.history) > 50 {
			m.history = m.history[:50]
		}
	}
	return nil
}

func (m *MemoryStore) GetResult(_ context.Context, jobID string) (*models.ScanResult, bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	res, ok := m.results[jobID]
	if !ok {
		return nil, false, nil
	}
	copyRes := res
	return &copyRes, true, nil
}

func (m *MemoryStore) ListHistory(_ context.Context, limit int64) ([]models.ScanResult, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if int64(len(m.history)) <= limit {
		out := make([]models.ScanResult, len(m.history))
		copy(out, m.history)
		return out, nil
	}
	out := make([]models.ScanResult, limit)
	copy(out, m.history[:limit])
	return out, nil
}

func (m *MemoryStore) EnqueueJob(_ context.Context, _ *models.JobEnvelope) error {
	return nil
}

func (m *MemoryStore) PublishEvent(_ context.Context, jobID string, msg models.SSEMessage) error {
	m.mu.RLock()
	listeners := append([]chan models.SSEMessage(nil), m.subs[jobID]...)
	m.mu.RUnlock()
	for _, ch := range listeners {
		select {
		case ch <- msg:
		default:
		}
	}
	return nil
}

func (m *MemoryStore) SubscribeEvents(_ context.Context, jobID string) (<-chan models.SSEMessage, func(), error) {
	ch := make(chan models.SSEMessage, 16)
	m.mu.Lock()
	m.subs[jobID] = append(m.subs[jobID], ch)
	m.mu.Unlock()

	cancel := func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		list := m.subs[jobID]
		for i, c := range list {
			if c == ch {
				m.subs[jobID] = append(list[:i], list[i+1:]...)
				close(c)
				break
			}
		}
	}
	return ch, cancel, nil
}

func (m *MemoryStore) RecordMetric(_ context.Context, field string, delta int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.metrics[field] += delta
}

func (m *MemoryStore) Stats(_ context.Context) map[string]interface{} {
	m.mu.RLock()
	defer m.mu.RUnlock()
	hits := m.metrics["cache_hits"]
	misses := m.metrics["cache_misses"]
	total := hits + misses
	hitRate := 0.0
	if total > 0 {
		hitRate = float64(hits) / float64(total) * 100.0
	}
	return map[string]interface{}{
		"connected":      false,
		"fallback":       "in-memory",
		"cache_keys":     len(m.cache),
		"queue_depth":    0,
		"total_scans":    m.metrics["total_scans"],
		"cache_hits":     hits,
		"cache_misses":   misses,
		"cache_hit_rate": hitRate,
	}
}

func (m *MemoryStore) Close() error { return nil }

func parseInt64(s string) int64 {
	var v int64
	for _, ch := range s {
		if ch >= '0' && ch <= '9' {
			v = v*10 + int64(ch-'0')
		}
	}
	return v
}
