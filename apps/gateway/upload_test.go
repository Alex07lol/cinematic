package main

import (
	"os"
	"path/filepath"
	"net/http/httptest"
	"testing"
)

func TestLocalUploadNetworkPolicy(t *testing.T) {
	for _, tc := range []struct {
		remote string
		want   bool
	}{
		{"127.0.0.1:1234", true},
		{"192.168.1.8:1234", true},
		{"100.100.10.2:1234", false},
		{"[fd7a:115c:a1e0::2]:1234", false},
		{"8.8.8.8:1234", false},
	} {
		r := httptest.NewRequest("POST", "/api/upload", nil)
		r.RemoteAddr = tc.remote
		if got := isLocalRequest(r); got != tc.want {
			t.Errorf("isLocalRequest(%q) = %v, want %v", tc.remote, got, tc.want)
		}
	}
	r := httptest.NewRequest("POST", "/api/upload", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Tailscale-User-Login", "user@example.org")
	if isLocalRequest(r) { t.Fatal("Tailscale Serve requests must be rejected even when proxied locally") }
}

func TestSafeFolderName(t *testing.T) {
	if got := safeFolderName("../A: Movie? "); got != "A Movie" {
		t.Fatalf("safeFolderName returned %q", got)
	}
	if got := safeFolderName("../../"); got != "Unidentified Movie" {
		t.Fatalf("empty sanitized name returned %q", got)
	}
}

func TestProbeResolutionUsesStreamMetadata(t *testing.T) {
	var p videoProbe
	p.Streams = append(p.Streams, struct {
		CodecType string `json:"codec_type"`
		Height    int    `json:"height"`
	}{CodecType: "video", Height: 1080})
	if got := p.Resolution(); got != "1080p" {
		t.Fatalf("resolution = %q", got)
	}
}

func TestDuplicateResolutionUsesVideoMetadataNotFilename(t *testing.T) {
	dir := t.TempDir()
	name := filepath.Join(dir, "a-completely-unrelated-filename.mkv")
	if err := os.WriteFile(name, []byte("fixture"), 0600); err != nil { t.Fatal(err) }
	detect := func(path string) string { if filepath.Base(path) == filepath.Base(name) { return "1080p" }; return "" }
	if !duplicateResolution(dir, "1080p", detect) { t.Fatal("same stream resolution should be treated as a duplicate regardless of filename") }
	if duplicateResolution(dir, "720p", detect) { t.Fatal("a different resolution should be accepted") }
}
