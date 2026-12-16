package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
		if r.URL.Path == "" {
			r.URL.Path = "/"
		}
		r.Host = target.Host
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, e error) {
		log.Printf("Jellyfin proxy unavailable: %v", e)
		http.Error(w, "Jellyfin is unavailable. Check cinematic status and logs.", http.StatusBadGateway)
	}
	proxy.FlushInterval = -1
	mediaDir := env("MEDIA_DIR", "./Media")
	configDir := env("CINEMATIC_CONFIG_DIR", "./data/cinematic")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/access", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]bool{"localUploadAllowed": isLocalRequest(r)})
	})
	mediaProxy := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Media elements cannot attach Authorization headers. Convert the
		// short-lived browser URL token to Jellyfin's supported auth header,
		// then remove it before proxying so upstream logs never record it.
		if token := r.URL.Query().Get("cinematic_token"); token != "" {
			if strings.Trim(token, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-") != "" {
				http.Error(w, "invalid playback token", http.StatusBadRequest)
				return
			}
			r.Header.Set("Authorization", fmt.Sprintf(`MediaBrowser Client="Cinematic", Device="Cinematic Web", DeviceId="cinematic-web", Version="0.1.0", Token="%s"`, token))
			q := r.URL.Query()
			q.Del("cinematic_token")
			r.URL.RawQuery = q.Encode()
		}
		// Jellyfin accepts startTimeTicks on the top-level HLS playlist, then
		// rejects it on generated media segments. hls.js can propagate parent
		// query parameters to relative segment URLs, so remove it there.
		if strings.Contains(r.URL.Path, "/hls") && !strings.HasSuffix(strings.ToLower(r.URL.Path), ".m3u8") {
			q := r.URL.Query()
			q.Del("startTimeTicks")
			q.Del("StartTimeTicks")
			r.URL.RawQuery = q.Encode()
		}
		proxy.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /api/settings/openrouter", func(w http.ResponseWriter, r *http.Request) {
		if !authorizeAdmin(r, target) {
			http.Error(w, "administrator access required", http.StatusForbidden)
			return
		}
		cfg, _ := readAIConfig(configDir)
		writeJSON(w, map[string]any{"configured": cfg.Key != "", "visionModel": cfg.VisionModel, "imageModel": cfg.ImageModel})
	})
	mux.HandleFunc("POST /api/settings/openrouter", func(w http.ResponseWriter, r *http.Request) {
		if !isLocalRequest(r) {
			http.Error(w, "settings are available on the local network only", http.StatusForbidden)
			return
		}
		if !authorizeAdmin(r, target) {
			http.Error(w, "administrator access required", http.StatusForbidden)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		var input struct {
			Key         string `json:"key"`
			VisionModel string `json:"visionModel"`
			ImageModel  string `json:"imageModel"`
		}
		if json.NewDecoder(r.Body).Decode(&input) != nil || !strings.HasPrefix(input.Key, "sk-or-") {
			http.Error(w, "enter a valid OpenRouter key", http.StatusBadRequest)
			return
		}
		cfg, _ := readAIConfig(configDir)
		cfg.Key = input.Key
		cfg.VisionModel = safeModel(input.VisionModel, cfg.VisionModel, "openrouter/auto")
		cfg.ImageModel = safeModel(input.ImageModel, cfg.ImageModel, "bytedance-seed/seedream-4.5")
		if err := writeAIConfig(configDir, cfg); err != nil {
			http.Error(w, "could not save private AI settings", http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]bool{"configured": true})
	})
	mux.HandleFunc("POST /api/upload", func(w http.ResponseWriter, r *http.Request) { handleUpload(w, r, target, mediaDir, configDir) })

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(target.String(), "/")+"/health", nil)
		resp, err := http.DefaultClient.Do(req)
		status := "unavailable"
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				status = "healthy"
			}
		}
		w.Header().Set("Content-Type", "application/json")
		if status != "healthy" {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"gateway": "healthy", "jellyfin": status})
	})
	mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/jellyfin/web/", http.StatusTemporaryRedirect)
	})
	mux.Handle("/jellyfin/", http.StripPrefix("/jellyfin", mediaProxy))
	files := http.FileServer(http.Dir(staticDir))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		clean := path.Clean("/" + r.URL.Path)
		if strings.Contains(clean, "..") {
			http.Error(w, "bad path", http.StatusBadRequest)
			return
		}
		candidate := staticDir + clean
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		}
		// Vite's client router uses /tv and other SPA routes.
		r.URL.Path = "/"
		files.ServeHTTP(w, r)
	})

	server := &http.Server{Addr: addr, Handler: securityHeaders(mux), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 1 << 20}
	log.Printf("Cinematic gateway listening on %s; Jellyfin at %s", addr, target.Host)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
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

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// Kept here as a small helper for platform diagnostics without a shell dependency.
func localIPv4() []string {
	addrs, _ := net.InterfaceAddrs()
	var out []string
	for _, a := range addrs {
		if ipnet, ok := a.(*net.IPNet); ok && !ipnet.IP.IsLoopback() {
			if ip := ipnet.IP.To4(); ip != nil {
				out = append(out, ip.String())
			}
		}
	}
	return out
}
