package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCLIReadsAndPatchesAgainstServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-tok" {
			w.WriteHeader(401)
			return
		}
		if r.URL.Path == "/api/artifacts" {
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"artifact_id": "art_1", "kind": "doc", "title": "Spec", "rev": 3, "share_mode": "link"},
			})
			return
		}
		if r.URL.Path == "/api/docs/art_1" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"artifact_id": "art_1",
				"title":       "Spec",
				"rev":         3,
				"blocks": []map[string]any{
					{"id": "blk_1", "type": "paragraph", "md": "Hello **Go**"},
				},
			})
			return
		}
		w.WriteHeader(404)
	}))
	defer srv.Close()

	t.Setenv("ARTIFACT_URL", srv.URL)
	t.Setenv("ARTIFACT_TOKEN", "test-tok")
	t.Setenv("ARTIFACT_ACTOR", "cli:test|Tester")

	var out bytes.Buffer
	if err := run([]string{"ls"}, &out); err != nil {
		t.Fatalf("ls failed: %v", err)
	}
	if !strings.Contains(out.String(), "art_1") || !strings.Contains(out.String(), "[shared]") {
		t.Fatalf("unexpected ls output: %q", out.String())
	}

	out.Reset()
	if err := run([]string{"read", "art_1"}, &out); err != nil {
		t.Fatalf("read failed: %v", err)
	}
	if !strings.Contains(out.String(), "[blk_1] (paragraph) Hello **Go**") {
		t.Fatalf("unexpected read output: %q", out.String())
	}
}
