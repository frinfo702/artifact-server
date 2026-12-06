package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
)

// fakeCF is just enough of the Cloudflare API, with state, to run setup twice.
type fakeCF struct {
	t        *testing.T
	mu       sync.Mutex
	created  []string
	org      string
	idps     []map[string]any
	dbs      []map[string]any
	applied  []string
	bucket   bool
	access   map[string][]map[string]any // "policies" | "apps"
	script   bool
	tag      string
	uploads  []map[string]any // script metadata per PUT
	uploaded map[string]bool  // asset hashes
	domains  []map[string]any
}

func (f *fakeCF) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ok := func(v any) {
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "errors": []any{}, "result": v})
	}
	fail := func(status, code int) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "errors": []any{map[string]any{"code": code, "message": "nope"}}})
	}
	body := func() map[string]any {
		var m map[string]any
		_ = json.NewDecoder(r.Body).Decode(&m)
		return m
	}
	p, m := r.URL.Path, r.Method
	if p == "/accounts/acc/workers/assets/upload" {
		if r.Header.Get("Authorization") != "Bearer upload-jwt" {
			fail(401, 10000)
			return
		}
		mr, _ := r.MultipartReader()
		for part, err := mr.NextPart(); err == nil; part, err = mr.NextPart() {
			f.uploaded[part.FormName()] = true
		}
		ok(map[string]string{"jwt": "done-jwt"})
		return
	}
	if r.Header.Get("Authorization") != "Bearer cf-tok" {
		fail(403, 9109)
		return
	}
	if r.URL.Query().Get("page") > "1" { // every fake list fits one page
		ok([]any{})
		return
	}
	acct := "/accounts/acc"
	switch {
	case m == "GET" && p == "/accounts":
		ok([]any{map[string]string{"id": "acc", "name": "Acme"}})
	case m == "GET" && p == "/zones":
		ok([]any{map[string]string{"id": "zone", "name": "example.com"}})
	case p == acct+"/access/organizations":
		if m == "POST" {
			f.org = "acme.cloudflareaccess.com"
			f.created = append(f.created, "org")
		}
		if f.org == "" {
			fail(404, 12130)
			return
		}
		ok(map[string]string{"auth_domain": f.org})
	case p == acct+"/access/identity_providers":
		if m == "POST" {
			f.idps = append(f.idps, body())
			f.created = append(f.created, "idp")
		}
		ok(f.idps)
	case strings.HasPrefix(p, acct+"/access/"):
		kind, id, _ := strings.Cut(strings.TrimPrefix(p, acct+"/access/"), "/")
		switch m {
		case "GET":
			ok(f.access[kind])
		case "POST":
			b := body()
			b["id"] = fmt.Sprintf("%s-%d", kind, len(f.access[kind]))
			b["aud"] = "aud-" + b["name"].(string)
			f.access[kind] = append(f.access[kind], b)
			f.created = append(f.created, kind+":"+b["name"].(string))
			ok(b)
		case "PUT":
			for i, o := range f.access[kind] {
				if o["id"] == id {
					b := body()
					b["id"], b["aud"] = id, o["aud"]
					f.access[kind][i] = b
					ok(b)
					return
				}
			}
			fail(404, 12130)
		}
	case p == acct+"/d1/database":
		if m == "POST" {
			f.dbs = append(f.dbs, map[string]any{"uuid": "db-1", "name": body()["name"]})
			f.created = append(f.created, "d1")
			ok(f.dbs[0])
			return
		}
		ok(f.dbs)
	case p == acct+"/d1/database/db-1/query":
		sql := body()["sql"].(string)
		var rows []any
		if strings.HasPrefix(sql, "SELECT name FROM") {
			for _, n := range f.applied {
				rows = append(rows, map[string]string{"name": n})
			}
		}
		if mm := regexp.MustCompile(`values \('([^']+)'\);$`).FindStringSubmatch(sql); mm != nil {
			f.applied = append(f.applied, mm[1])
		}
		ok([]any{map[string]any{"results": rows, "success": true}})
	case p == acct+"/r2/buckets/artifact-server-blobs":
		if !f.bucket {
			fail(404, 10006)
			return
		}
		ok(map[string]string{"name": "artifact-server-blobs"})
	case m == "POST" && p == acct+"/r2/buckets":
		f.bucket = true
		f.created = append(f.created, "r2")
		ok(map[string]string{"name": "artifact-server-blobs"})
	case m == "GET" && p == acct+"/workers/scripts":
		if !f.script {
			ok([]any{})
			return
		}
		ok([]any{map[string]string{"id": "artifact-server", "migration_tag": f.tag}})
	case p == acct+"/workers/scripts/artifact-server/assets-upload-session":
		var missing []string
		for _, e := range body()["manifest"].(map[string]any) {
			if h := e.(map[string]any)["hash"].(string); !f.uploaded[h] {
				missing = append(missing, h)
			}
		}
		if len(missing) == 0 {
			ok(map[string]any{"jwt": "done-jwt", "buckets": []any{}})
			return
		}
		ok(map[string]any{"jwt": "upload-jwt", "buckets": [][]string{missing}})
	case m == "PUT" && p == acct+"/workers/scripts/artifact-server":
		mr, _ := r.MultipartReader()
		var meta map[string]any
		module := false
		for part, err := mr.NextPart(); err == nil; part, err = mr.NextPart() {
			raw, _ := io.ReadAll(part)
			switch part.FormName() {
			case "metadata":
				_ = json.Unmarshal(raw, &meta)
			case "index.js":
				module = part.Header.Get("Content-Type") == "application/javascript+module"
			}
		}
		if !module || meta["assets"].(map[string]any)["jwt"] != "done-jwt" {
			fail(400, 10021)
			return
		}
		if mg, _ := meta["migrations"].(map[string]any); mg != nil {
			if (mg["old_tag"] != nil || f.tag != "") && mg["old_tag"] != f.tag {
				fail(400, 10079)
				return
			}
			f.tag = mg["new_tag"].(string)
		}
		f.script = true
		f.uploads = append(f.uploads, meta)
		ok(map[string]any{"id": "artifact-server"})
	case p == acct+"/workers/scripts/artifact-server/subdomain":
		ok(map[string]bool{"enabled": false})
	case p == acct+"/workers/domains":
		if m == "PUT" {
			b := body()
			f.domains = append(f.domains, b)
			f.created = append(f.created, "domain:"+b["hostname"].(string))
			ok(b)
			return
		}
		var out []any
		for _, d := range f.domains {
			if d["hostname"] == r.URL.Query().Get("hostname") {
				out = append(out, d)
			}
		}
		ok(out)
	default:
		f.t.Errorf("unexpected %s %s", m, r.URL)
		fail(404, 7003)
	}
}

func writeTestBundle(t *testing.T) string {
	t.Helper()
	files := map[string]string{
		"worker/index.js":          "export default {}",
		"worker/meta.json":         `{"compatibility_date":"2026-11-01","compatibility_flags":["nodejs_compat"],"assets":{"directory":"./web/dist","binding":"ASSETS","run_worker_first":true,"not_found_handling":"single-page-application"},"durable_objects":{"bindings":[{"name":"DOC_ROOMS","class_name":"DocRoom"}]},"migrations":[{"tag":"v1","new_sqlite_classes":["DocRoom"]}]}`,
		"assets/index.html":        "<!doctype html>",
		"assets/assets/app.js":     "console.log(1)",
		"migrations/0001_init.sql": "CREATE TABLE t (id TEXT);",
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		_ = tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	_ = gz.Close()
	p := filepath.Join(t.TempDir(), "server.tar.gz")
	if err := os.WriteFile(p, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSetupDeploysThenRerunOnlyUpdates(t *testing.T) {
	fake := &fakeCF{t: t, access: map[string][]map[string]any{}, uploaded: map[string]bool{}}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	oldAPI := cfAPI
	cfAPI = srv.URL
	defer func() { cfAPI = oldAPI }()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("CLOUDFLARE_API_TOKEN", "cf-tok")
	args := []string{"setup", "--yes", "--server", writeTestBundle(t), "--emails", "a@example.com, b@example.com"}

	var out bytes.Buffer
	if err := run(args, &out); err != nil {
		t.Fatalf("first setup: %v\n%s", err, out.String())
	}
	want := []string{"org", "idp", "policies:artifact-server owners", "policies:artifact-server bypass",
		"apps:artifact-server", "apps:artifact-server public paths", "apps:artifact-server mcp", "d1", "r2",
		"domain:docs.example.com", "domain:docs-content.example.com", "domain:docs-mcp.example.com"}
	if strings.Join(fake.created, ",") != strings.Join(want, ",") {
		t.Fatalf("created %v, want %v", fake.created, want)
	}
	if strings.Join(fake.applied, ",") != "0001_init.sql" || fake.tag != "v1" || len(fake.uploaded) != 2 {
		t.Fatalf("applied %v, tag %q, uploaded %d assets", fake.applied, fake.tag, len(fake.uploaded))
	}
	first := fake.uploads[0]
	byName := map[string]map[string]any{}
	for _, b := range first["bindings"].([]any) {
		bm := b.(map[string]any)
		byName[bm["name"].(string)] = bm
	}
	if byName["DB"]["database_id"] != "db-1" || byName["DOC_ROOMS"]["class_name"] != "DocRoom" ||
		byName["CF_ACCESS_MCP_AUD"]["text"] != "aud-artifact-server mcp" || byName["CF_ACCESS_TEAM_DOMAIN"]["text"] != "acme.cloudflareaccess.com" ||
		byName["APP_ORIGIN"]["text"] != "https://docs.example.com" {
		t.Fatalf("bindings: %v", byName)
	}
	secret, _ := byName["ARTIFACT_TOKEN"]["text"].(string)
	cfg, err := loadConfig()
	if err != nil || len(secret) != 64 || cfg.Token != secret || cfg.URL != "https://docs.example.com" ||
		cfg.Setup == nil || len(cfg.Setup.Emails) != 2 {
		t.Fatalf("config %+v (secret %q, err %v)", cfg, secret, err)
	}
	if owners := fake.access["policies"][0]["include"].([]any); len(owners) != 2 {
		t.Fatalf("owners policy include: %v", owners)
	}

	// A re-run (an upgrade) creates nothing, keeps the token, and skips applied migrations.
	fake.created = nil
	out.Reset()
	if err := run([]string{"setup", "--yes", "--server", args[3]}, &out); err != nil {
		t.Fatalf("second setup: %v\n%s", err, out.String())
	}
	second := fake.uploads[1]
	if len(fake.created) != 0 || len(fake.applied) != 1 || second["migrations"] != nil ||
		fmt.Sprint(second["keep_bindings"]) != "[secret_text]" || strings.Contains(string(mustJSON(second)), "ARTIFACT_TOKEN") {
		t.Fatalf("re-run: created %v, applied %v, metadata %v", fake.created, fake.applied, second)
	}
	if cfg2, _ := loadConfig(); cfg2.Token != secret {
		t.Fatalf("re-run changed the saved token")
	}
}

func TestPendingMigrations(t *testing.T) {
	all := []map[string]any{{"tag": "v1", "new_sqlite_classes": []any{"A"}}, {"tag": "v2", "new_sqlite_classes": []any{"B"}}}
	if m, _ := pendingMigrations(all, "v2"); m != nil {
		t.Fatalf("up to date: %v", m)
	}
	m, _ := pendingMigrations(all, "v1")
	if m["old_tag"] != "v1" || m["new_tag"] != "v2" || len(m["steps"].([]map[string]any)) != 1 || m["steps"].([]map[string]any)[0]["tag"] != nil {
		t.Fatalf("from v1: %v", m)
	}
	if _, err := pendingMigrations(all, "v9"); err == nil {
		t.Fatal("unknown live tag should fail")
	}
}
