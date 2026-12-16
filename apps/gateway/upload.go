package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type aiConfig struct {
	Key         string `json:"key"`
	VisionModel string `json:"visionModel"`
	ImageModel  string `json:"imageModel"`
}

type videoProbe struct {
	Streams []struct {
		CodecType string `json:"codec_type"`
		Height    int    `json:"height"`
	} `json:"streams"`
	Format struct {
		Tags map[string]string `json:"tags"`
	} `json:"format"`
}

type movieMatch struct {
	Title        string  `json:"title"`
	Year         int     `json:"year"`
	Confidence   float64 `json:"confidence"`
	PosterPrompt string  `json:"poster_prompt"`
}

func handleUpload(w http.ResponseWriter, r *http.Request, target *url.URL, mediaDir, configDir string) {
	if !isLocalRequest(r) {
		http.Error(w, "uploads are available on the local network only", http.StatusForbidden)
		return
	}
	if !authorizeAdmin(r, target) {
		http.Error(w, "administrator access required", http.StatusForbidden)
		return
	}
	cfg, _ := readAIConfig(configDir)
	if cfg.Key == "" {
		http.Error(w, "add your OpenRouter key in Settings before uploading", http.StatusPreconditionRequired)
		return
	}
	limit, err := strconv.ParseInt(env("MAX_UPLOAD_BYTES", "107374182400"), 10, 64)
	if err != nil || limit < 1 {
		limit = 100 << 30
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, "upload is too large or invalid", http.StatusRequestEntityTooLarge)
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	file, header, err := r.FormFile("video")
	if err != nil {
		http.Error(w, "select a video file", http.StatusBadRequest)
		return
	}
	defer file.Close()
	ext := strings.ToLower(filepath.Ext(filepath.Base(header.Filename)))
	allowed := map[string]bool{".mkv": true, ".mp4": true, ".avi": true, ".mov": true, ".webm": true, ".m4v": true, ".mpeg": true, ".mpg": true, ".ts": true, ".flv": true}
	if !allowed[ext] {
		http.Error(w, "unsupported video container", http.StatusUnsupportedMediaType)
		return
	}
	tmp, err := os.CreateTemp(os.TempDir(), "cinematic-upload-*")
	if err != nil {
		http.Error(w, "cannot create temporary upload", http.StatusInternalServerError)
		return
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	n, err := io.Copy(tmp, file)
	if err == nil {
		err = tmp.Sync()
	}
	_ = tmp.Close()
	if err != nil || n == 0 {
		http.Error(w, "upload did not complete", http.StatusBadRequest)
		return
	}
	probe, err := probeVideo(r.Context(), tmpPath)
	if err != nil {
		http.Error(w, "could not inspect uploaded video; ffprobe must be installed", http.StatusUnprocessableEntity)
		return
	}
	match, err := identifyMovie(r.Context(), tmpPath, probe, cfg)
	if err != nil {
		http.Error(w, "OpenRouter could not identify this movie: "+err.Error(), http.StatusBadGateway)
		return
	}
	if match.Confidence < 0.65 || strings.TrimSpace(match.Title) == "" {
		http.Error(w, "movie identification was uncertain; no file was moved", http.StatusUnprocessableEntity)
		return
	}
	resolution := probe.Resolution()
	year := match.Year
	if year < 1888 || year > time.Now().Year()+3 {
		year = probe.Year()
	}
	title := safeFolderName(match.Title)
	folder := title
	if year > 0 {
		folder = fmt.Sprintf("%s (%d)", title, year)
	}
	destination := filepath.Join(mediaDir, "Movies", folder)
	if err := os.MkdirAll(destination, 0755); err != nil {
		http.Error(w, "cannot create movie library folder", http.StatusInternalServerError)
		return
	}
	if duplicateResolution(destination, resolution, func(path string) string {
		old, err := probeVideo(r.Context(), path)
		if err != nil { return "" }
		return old.Resolution()
	}) {
		http.Error(w, "this movie already has a "+resolution+" version", http.StatusConflict)
		return
	}
	filename := folder + " - " + resolution + ext
	outPath := filepath.Join(destination, filename)
	out, err := os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			http.Error(w, "this movie version already exists", http.StatusConflict)
		} else {
			http.Error(w, "cannot store uploaded movie", http.StatusInternalServerError)
		}
		return
	}
	in, _ := os.Open(tmpPath)
	_, copyErr := io.Copy(out, in)
	_ = in.Close()
	_ = out.Sync()
	_ = out.Close()
	if copyErr != nil {
		_ = os.Remove(outPath)
		http.Error(w, "could not finish storing uploaded movie", http.StatusInternalServerError)
		return
	}
	posterStatus := "not generated"
	if fileExists(filepath.Join(destination, "poster.png")) || fileExists(filepath.Join(destination, "poster.jpg")) || fileExists(filepath.Join(destination, "poster.webp")) {
		posterStatus = "existing"
	} else if match.PosterPrompt != "" {
		if poster, e := generatePoster(r.Context(), match, cfg); e == nil && isImage(poster) {
			if os.WriteFile(filepath.Join(destination, posterFilename(poster)), poster, 0644) == nil {
				posterStatus = "generated"
			}
		}
	}
	refreshLibrary(target, r.Header.Get("Authorization"))
	writeJSON(w, map[string]any{"title": folder, "resolution": resolution, "poster": posterStatus, "path": filepath.ToSlash(filepath.Join("Movies", folder, filename))})
}

func authorizeAdmin(r *http.Request, target *url.URL) bool {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "MediaBrowser ") {
		return false
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, strings.TrimSuffix(target.String(), "/")+"/Users/Me", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", auth)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var user struct {
		Policy struct {
			IsAdministrator bool `json:"IsAdministrator"`
		} `json:"Policy"`
	}
	return json.NewDecoder(resp.Body).Decode(&user) == nil && user.Policy.IsAdministrator
}

func isLocalRequest(r *http.Request) bool {
	if r.Header.Get("Tailscale-User-Login") != "" || r.Header.Get("Tailscale-User-Name") != "" {
		return false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	if ip.IsLoopback() {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return false
		}
		return ip.IsPrivate()
	}
	_, tailscale, _ := net.ParseCIDR("fd7a:115c:a1e0::/48")
	return ip.IsPrivate() && (tailscale == nil || !tailscale.Contains(ip))
}

func readAIConfig(dir string) (aiConfig, error) {
	b, err := os.ReadFile(filepath.Join(dir, "openrouter.json"))
	var c aiConfig
	if err == nil {
		err = json.Unmarshal(b, &c)
	}
	return c, err
}

func writeAIConfig(dir string, c aiConfig) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "openrouter.json"), b, 0600)
}

func safeModel(value, old, fallback string) string {
	if value == "" {
		if old != "" {
			return old
		}
		return fallback
	}
	if len(value) > 120 || strings.ContainsAny(value, " \r\n\"'") {
		return fallback
	}
	return value
}

func probeVideo(ctx context.Context, file string) (videoProbe, error) {
	var p videoProbe
	out, err := exec.CommandContext(ctx, env("FFPROBE_BIN", "ffprobe"), "-v", "error", "-show_entries", "format_tags=title,date,year:stream=codec_type,height", "-of", "json", file).Output()
	if err != nil {
		return p, err
	}
	err = json.Unmarshal(out, &p)
	return p, err
}

func (p videoProbe) Resolution() string {
	for _, s := range p.Streams {
		if s.CodecType == "video" && s.Height > 0 {
			return fmt.Sprintf("%dp", s.Height)
		}
	}
	return "Unknown"
}

func (p videoProbe) Year() int {
	for k, v := range p.Format.Tags {
		if strings.EqualFold(k, "date") || strings.EqualFold(k, "year") {
			if len(v) >= 4 {
				n, _ := strconv.Atoi(v[:4])
				return n
			}
		}
	}
	return 0
}

var unsafeFolder = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)

func safeFolderName(s string) string {
	s = unsafeFolder.ReplaceAllString(s, "")
	s = strings.TrimSpace(strings.Trim(s, "."))
	if len(s) > 120 {
		s = s[:120]
	}
	if s == "" {
		return "Unidentified Movie"
	}
	return s
}

func identifyMovie(ctx context.Context, file string, probe videoProbe, cfg aiConfig) (movieMatch, error) {
	var match movieMatch
	parts := []any{map[string]any{"type": "text", "text": fmt.Sprintf("Identify the exact released movie shown in these sampled frames. Metadata may be misleading. Return JSON only with title, year, confidence (0 to 1), and poster_prompt. The poster_prompt must describe original cinematic artwork, without copying actors, logos, protected poster layouts or text. Video resolution: %s. Embedded tags: %v", probe.Resolution(), probe.Format.Tags)}}
	for _, seconds := range []string{"20", "90"} {
		frame, err := exec.CommandContext(ctx, env("FFMPEG_BIN", "ffmpeg"), "-v", "error", "-ss", seconds, "-i", file, "-frames:v", "1", "-vf", "scale=640:-1", "-f", "image2pipe", "-vcodec", "mjpeg", "-").Output()
		if err == nil && len(frame) > 0 {
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(frame)}})
		}
	}
	if len(parts) == 1 {
		return match, errors.New("ffmpeg could not sample this video")
	}
	body, _ := json.Marshal(map[string]any{"model": safeModel(cfg.VisionModel, "", "openrouter/auto"), "messages": []any{map[string]any{"role": "user", "content": parts}}, "temperature": 0.1, "max_tokens": 400})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://openrouter.ai/api/v1/chat/completions", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+cfg.Key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return match, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return match, fmt.Errorf("vision model request returned HTTP %d", resp.StatusCode)
	}
	var response struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.NewDecoder(resp.Body).Decode(&response) != nil || len(response.Choices) == 0 {
		return match, errors.New("vision model returned no answer")
	}
	content := strings.TrimSpace(response.Choices[0].Message.Content)
	content = strings.TrimPrefix(content, "```json")
	content = strings.TrimPrefix(content, "```")
	content = strings.TrimSuffix(content, "```")
	if err := json.Unmarshal([]byte(strings.TrimSpace(content)), &match); err != nil {
		return match, errors.New("vision model did not return valid identification JSON")
	}
	if match.Year == 0 {
		match.Year = probe.Year()
	}
	return match, nil
}

func generatePoster(ctx context.Context, movie movieMatch, cfg aiConfig) ([]byte, error) {
	if movie.PosterPrompt == "" {
		return nil, errors.New("no poster description")
	}
	body, _ := json.Marshal(map[string]any{"model": safeModel(cfg.ImageModel, "", "bytedance-seed/seedream-4.5"), "prompt": movie.PosterPrompt + " Original portrait 2:3 theatrical poster artwork, with no text or typography.", "aspect_ratio": "2:3", "response_format": "b64_json"})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://openrouter.ai/api/v1/images", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+cfg.Key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var result struct {
		Data []struct {
			B64 string `json:"b64_json"`
			URL string `json:"url"`
		} `json:"data"`
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || json.NewDecoder(resp.Body).Decode(&result) != nil || len(result.Data) == 0 {
		return nil, errors.New("image model unavailable")
	}
	if result.Data[0].B64 != "" {
		return base64.StdEncoding.DecodeString(result.Data[0].B64)
	}
	if result.Data[0].URL != "" {
		image, err := http.Get(result.Data[0].URL)
		if err != nil {
			return nil, err
		}
		defer image.Body.Close()
		return io.ReadAll(io.LimitReader(image.Body, 20<<20))
	}
	return nil, errors.New("image response was empty")
}

func fileExists(path string) bool { _, err := os.Stat(path); return err == nil }

func duplicateResolution(directory, resolution string, detect func(string) string) bool {
	entries, err := os.ReadDir(directory)
	if err != nil { return false }
	allowed := map[string]bool{".mkv": true, ".mp4": true, ".avi": true, ".mov": true, ".webm": true, ".m4v": true, ".mpeg": true, ".mpg": true, ".ts": true, ".flv": true}
	for _, entry := range entries {
		if entry.IsDir() || !allowed[strings.ToLower(filepath.Ext(entry.Name()))] { continue }
		if detect(filepath.Join(directory, entry.Name())) == resolution { return true }
	}
	return false
}

func isImage(data []byte) bool {
	return len(data) > 8 && (string(data[:8]) == "\x89PNG\r\n\x1a\n" || (len(data) > 3 && string(data[:3]) == "\xff\xd8\xff") || (len(data) > 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP"))
}

func posterFilename(data []byte) string {
	if len(data) > 3 && string(data[:3]) == "\xff\xd8\xff" { return "poster.jpg" }
	if len(data) > 12 && string(data[8:12]) == "WEBP" { return "poster.webp" }
	return "poster.png"
}

func refreshLibrary(target *url.URL, auth string) {
	req, err := http.NewRequest(http.MethodPost, strings.TrimSuffix(target.String(), "/")+"/Library/Refresh", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", auth)
	resp, err := http.DefaultClient.Do(req)
	if err == nil {
		_ = resp.Body.Close()
	}
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}
