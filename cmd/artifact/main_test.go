package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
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

func TestCLIEditsAndFocusUseREST(t *testing.T) {
	var got []map[string]any
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path+"?"+r.URL.RawQuery)
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"artifact_id": "art_1", "title": "Spec", "rev": 7,
				"outline": []map[string]any{{"id": "h2", "level": 2, "md": "Plan", "block_count": 3}},
			})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		got = append(got, body)
		if body["base_rev"] == float64(1) {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "changed by someone else"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"rev": 8, "changed": []map[string]any{{"id": "b1"}}, "deleted": []string{},
			"concurrent": []map[string]any{{"block_id": "b1", "actor": "Ann"}},
			"focus":      map[string]any{"block_ids": []string{"b1", "b2"}},
		})
	}))
	defer srv.Close()
	t.Setenv("ARTIFACT_URL", srv.URL)
	t.Setenv("ARTIFACT_TOKEN", "tok")

	var out bytes.Buffer
	// Flags after the positional id must still apply.
	if err := run([]string{"read", "art_1", "--outline", "--format", "blocks"}, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(paths[0], "outline=true") || !strings.Contains(out.String(), "  [h2] Plan (3 blocks)") {
		t.Fatalf("read --outline: %s %q", paths[0], out.String())
	}

	out.Reset()
	if err := run([]string{"edit", "art_1", "--block", "b1", "--old", "a", "--new", "b", "--base-rev", "7"}, &out); err != nil {
		t.Fatal(err)
	}
	e := got[0]["edits"].([]any)[0].(map[string]any)
	if paths[1] != "/api/docs/art_1/edits?" || e["action"] != "str_replace" || e["old"] != "a" || got[0]["base_rev"] != float64(7) {
		t.Fatalf("edit sent %s %v", paths[1], got[0])
	}
	if !strings.Contains(out.String(), "rev=8 changed=b1") || !strings.Contains(out.String(), "also changed by Ann: b1") {
		t.Fatalf("edit output %q", out.String())
	}

	if err := run([]string{"delete", "art_1", "b1", "--to", "b3"}, &out); err != nil {
		t.Fatal(err)
	}
	if e := got[1]["edits"].([]any)[0].(map[string]any); e["block_id"] != "b1" || e["to_block_id"] != "b3" {
		t.Fatalf("delete sent %v", got[1])
	}

	// apply reads edits JSON from stdin.
	r, w, _ := os.Pipe()
	_, _ = w.WriteString(`[{"action":"move","block_id":"b2"}]`)
	w.Close()
	stdin := os.Stdin
	os.Stdin = r
	err := run([]string{"apply", "art_1"}, &out)
	os.Stdin = stdin
	if err != nil || got[2]["edits"].([]any)[0].(map[string]any)["action"] != "move" {
		t.Fatalf("apply: %v %v", err, got[2])
	}

	out.Reset()
	if err := run([]string{"focus", "art_1", "--from", "b1", "--ttl", "30"}, &out); err != nil {
		t.Fatal(err)
	}
	if got[3]["to_block_id"] != "b1" || got[3]["ttl_seconds"] != float64(30) || !strings.Contains(out.String(), "focus b1,b2 for 30s") {
		t.Fatalf("focus sent %v, printed %q", got[3], out.String())
	}
	if err := run([]string{"focus", "art_1", "--clear"}, &out); err != nil || len(got[4]["block_ids"].([]any)) != 0 {
		t.Fatalf("focus --clear: %v %v", err, got[4])
	}

	err = run([]string{"delete", "art_1", "b1", "--base-rev", "1"}, &out)
	var he *HTTPError
	if !errors.As(err, &he) || he.Status != http.StatusConflict {
		t.Fatalf("want a 409 HTTPError, got %v", err)
	}
}

func TestCLIReadFormat(t *testing.T) {
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.RawQuery
		_, _ = w.Write([]byte(`{"rev":1,"blocks":[]}`))
	}))
	defer srv.Close()
	t.Setenv("ARTIFACT_URL", srv.URL)
	t.Setenv("ARTIFACT_TOKEN", "tok")

	var out bytes.Buffer
	if err := run([]string{"read", "art_1", "--format", "json", "--since-rev", "0"}, &out); err != nil || !strings.Contains(query, "format=json") {
		t.Fatalf("--since-rev must keep canonical json: %v %s", err, query)
	}
	if err := run([]string{"read", "art_1", "--format", "json", "--section", "h1"}, &out); err != nil || !strings.Contains(query, "format=compact") {
		t.Fatalf("narrowing needs compact: %v %s", err, query)
	}
	if err := run([]string{"read", "art_1", "--format", "text"}, &out); err == nil {
		t.Fatal("unknown --format must fail")
	}
}

func TestSkillsInstallConfirmsThenWritesEmbeddedSkill(t *testing.T) {
	t.Setenv("ARTIFACT_URL", "https://unreachable.invalid") // no token: proves no client is built
	home := t.TempDir()
	t.Setenv("HOME", home)
	defer func(r io.Reader) { confirmIn = r }(confirmIn)
	var out bytes.Buffer

	confirmIn = strings.NewReader("") // EOF, e.g. cron with no terminal: refuse, never hang
	if err := run([]string{"skills", "install"}, &out); err == nil {
		t.Fatal("installed without confirmation")
	}
	if _, err := os.Stat(home + "/.claude"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("wrote files before confirmation")
	}

	stale := home + "/.agents/skills/artifact-server/old.md"
	_ = os.MkdirAll(home+"/.agents/skills/artifact-server", 0o755)
	_ = os.WriteFile(stale, []byte("x"), 0o644)
	confirmIn = strings.NewReader("y\n")
	if err := run([]string{"skills", "install"}, &out); err != nil {
		t.Fatalf("install: %v", err)
	}
	for _, d := range []string{"/.claude/skills", "/.agents/skills"} {
		for _, f := range []string{"SKILL.md", "references/cli.md"} {
			if _, err := os.Stat(home + d + "/artifact-server/" + f); err != nil {
				t.Fatalf("missing %s%s: %v", d, f, err)
			}
		}
	}
	if _, err := os.Stat(stale); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale file kept: %v", err)
	}

	dir := t.TempDir()
	if err := run([]string{"skills", "install", "--dir", dir, "--yes"}, &out); err != nil {
		t.Fatalf("--dir --yes: %v", err)
	}
	if _, err := os.Stat(dir + "/artifact-server/SKILL.md"); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"skills"}, &out); err == nil {
		t.Fatal("bare `skills` should print usage error")
	}
}

func TestClientUsesSavedConfigOnlyForItsURL(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("ARTIFACT_URL", "")
	t.Setenv("ARTIFACT_TOKEN", "")
	if err := os.MkdirAll(dir+"/artifact", 0o700); err != nil {
		t.Fatal(err)
	}
	cfg := `{"url":"https://docs.example.com/","token":"saved-tok"}`
	if err := os.WriteFile(dir+"/artifact/config.json", []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}

	c, err := NewClientFromEnv()
	if err != nil || c.BaseURL != "https://docs.example.com" || c.Token != "saved-tok" {
		t.Fatalf("saved config: %+v, %v", c, err)
	}

	t.Setenv("ARTIFACT_TOKEN", "env-tok")
	if c, _ := NewClientFromEnv(); c.Token != "env-tok" {
		t.Fatalf("env token should win, got %q", c.Token)
	}

	// Another server must not receive the saved token.
	t.Setenv("ARTIFACT_TOKEN", "")
	t.Setenv("ARTIFACT_URL", "https://other.example.com")
	if _, err := NewClientFromEnv(); err == nil {
		t.Fatal("expected an error instead of sending the saved token to another URL")
	}
}
