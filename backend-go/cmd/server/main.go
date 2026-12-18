package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"visguard-api/internal/config"
	"visguard-api/internal/server"
	"visguard-api/internal/store"
)

func main() {
	cfg := config.Load()
	st := store.New(cfg.RedisAddr, cfg.CacheTTLSec)
	defer st.Close()

	h := server.NewHandler(cfg, st)
	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           h.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		// WriteTimeout MUST stay 0 so long-lived SSE streams are not terminated.
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}

	go func() {
		log.Printf("[visguard-api] listening on :%s (mode=%s, worker=%s)", cfg.Port, st.Mode(), cfg.WorkerURL)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[visguard-api] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	log.Printf("[visguard-api] shutdown complete")
}
