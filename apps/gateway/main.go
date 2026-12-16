package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"strings"
	"time"
)

func main() {
	addr := env("LISTEN_ADDR", ":8080")
	staticDir := env("STATIC_DIR", "/app/web")
	target, err := url.Parse(env("JELLYFIN_URL", "http://jellyfin:8096"))
	if err != nil || target.Scheme == "" || target.Host == "" {
		log.Fatal("JELLYFIN_URL must be an absolute HTTP URL")
	}

	proxy := httputil.NewSingleHostReverseProxy(target)
	baseDirector := proxy.Director
	proxy.Director = func(r *http.Request) {
		baseDirector(r)
		r.URL.Path = strings.TrimPrefix(r.URL.Path, "/jellyfin")
		if r.URL.Path == "" { r.URL.Path = "/" }
		// Jellyfin's image/video URL form accepts api_key. Keep that credential
		// out of the upstream URL, where it would otherwise appear in logs.
		if token := r.URL.Query().Get("api_key"); token != "" {
			r.Header.Set("X-Emby-Token", token)
			q := r.URL.Query(); q.Del("api_key"); r.URL.RawQuery = q.Encode()
		}
		r.Host = target.Host
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, e error) {
		log.Printf("Jellyfin proxy unavailable: %v", e)
		http.Error(w, "Jellyfin is unavailable. Check cinematic status and logs.", http.StatusBadGateway)
	}
	proxy.FlushInterval = -1

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second); defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(target.String(), "/")+"/health", nil)
		resp, err := http.DefaultClient.Do(req)
		status := "unavailable"
		if err == nil { resp.Body.Close(); if resp.StatusCode >= 200 && resp.StatusCode < 300 { status = "healthy" } }
		w.Header().Set("Content-Type", "application/json")
		if status != "healthy" { w.WriteHeader(http.StatusServiceUnavailable) }
		_ = json.NewEncoder(w).Encode(map[string]string{"gateway": "healthy", "jellyfin": status})
	})
	mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/jellyfin/web/", http.StatusTemporaryRedirect) })
	mux.Handle("/jellyfin/", http.StripPrefix("/jellyfin", proxy))
	files := http.FileServer(http.Dir(staticDir))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		clean := path.Clean("/" + r.URL.Path)
		if strings.Contains(clean, "..") { http.Error(w, "bad path", http.StatusBadRequest); return }
		candidate := staticDir + clean
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() { files.ServeHTTP(w, r); return }
		// Vite's client router uses /tv and other SPA routes.
		r.URL.Path = "/"
		files.ServeHTTP(w, r)
	})

	server := &http.Server{Addr: addr, Handler: securityHeaders(mux), ReadHeaderTimeout: 8*time.Second, IdleTimeout: 90*time.Second, MaxHeaderBytes: 1<<20}
	log.Printf("Cinematic gateway listening on %s; Jellyfin at %s", addr, target.Host)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) { log.Fatal(err) }
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

func env(key, fallback string) string { if v := os.Getenv(key); v != "" { return v }; return fallback }

// Kept here as a small helper for platform diagnostics without a shell dependency.
func localIPv4() []string {
	addrs, _ := net.InterfaceAddrs(); var out []string
	for _, a := range addrs { if ipnet, ok := a.(*net.IPNet); ok && !ipnet.IP.IsLoopback() { if ip := ipnet.IP.To4(); ip != nil { out = append(out, ip.String()) } } }
	return out
}
