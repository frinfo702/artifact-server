package main

// artifact setup deploys artifact-server into the user's own Cloudflare account through the
// Cloudflare API: the same resources infra/main.tf and infra/deploy.sh create, without Terraform,
// wrangler or a clone. The server code comes from the GitHub release matching this CLI. Every step
// looks resources up by name first, so running it again updates the server instead of duplicating it.

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"os/exec"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	workerName  = "artifact-server"
	d1Name      = "artifact-server"
	bucketName  = "artifact-server-blobs"
	releaseBase = "https://github.com/frinfo702/artifact-server/releases"
)

// cfAPI is the Cloudflare API base; tests point it at a fake.
var cfAPI = "https://api.cloudflare.com/client/v4"

// SetupConfig is what `artifact setup` asked, saved so a re-run (an upgrade) asks nothing.
type SetupConfig struct {
	AccountID   string   `json:"account_id"`
	ZoneID      string   `json:"zone_id"`
	AppHost     string   `json:"app_host"`
	ContentHost string   `json:"content_host"`
	MCPHost     string   `json:"mcp_host"`
	Emails      []string `json:"emails"`
}

// tokenTemplateURL opens the dashboard's "Create API token" page with every permission setup needs.
// Keys: https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/
func tokenTemplateURL() string {
	type perm struct {
		Key  string `json:"key"`
		Type string `json:"type"`
	}
	keys, _ := json.Marshal([]perm{
		{"account_settings", "read"}, {"d1", "edit"}, {"workers_r2", "edit"}, {"workers_scripts", "edit"},
		{"access", "edit"}, {"access_acct", "edit"},
		{"zone", "read"}, {"dns", "edit"}, {"workers_routes", "edit"},
	})
	return "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=" + url.QueryEscape(string(keys)) +
		"&accountId=%2A&zoneId=all&name=artifact-server"
}

func cmdSetup(args []string, stdout io.Writer) error {
	fl := flag.NewFlagSet("setup", flag.ContinueOnError)
	accountID := fl.String("account-id", "", "Cloudflare account id")
	appHost := fl.String("app-host", "", "host for the web app, e.g. docs.example.com")
	contentHost := fl.String("content-host", "", "host for untrusted HTML, e.g. docs-content.example.com")
	mcpHost := fl.String("mcp-host", "", "host for remote MCP, e.g. docs-mcp.example.com")
	emails := fl.String("emails", "", "emails allowed to sign in, comma separated")
	server := fl.String("server", "", "deploy this server bundle (server.tar.gz) instead of downloading it")
	rotate := fl.Bool("rotate-token", false, "issue a new CLI token (other machines using the old one stop working)")
	yes := fl.Bool("yes", false, "accept defaults and do not ask for confirmation")
	if err := parseFlags(fl, args); err != nil {
		return err
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	saved := SetupConfig{}
	if cfg.Setup != nil {
		saved = *cfg.Setup
	}
	p := &prompter{r: bufio.NewReader(confirmIn), w: os.Stderr, yes: *yes}

	token := os.Getenv("CLOUDFLARE_API_TOKEN")
	if token == "" {
		fmt.Fprintf(p.w, "Create a Cloudflare API token (this link fills in the permissions):\n  %s\n", tokenTemplateURL())
		if token, err = p.secret("Cloudflare API token"); err != nil {
			return err
		}
	}
	cf := &cfClient{token: token, http: &http.Client{Timeout: 2 * time.Minute}}

	type named struct{ ID, Name string }
	accounts, err := cfList[named](cf, "/accounts")
	if err != nil {
		return fmt.Errorf("artifact: the token cannot list accounts: %w", err)
	}
	var account named
	if *accountID != "" {
		account = named{ID: *accountID, Name: *accountID}
	} else {
		if len(accounts) == 0 {
			return errors.New("artifact: the token has access to no account")
		}
		i, err := choose(p, "Account", accounts, func(a named) string { return a.Name }, func(a named) bool { return a.ID == saved.AccountID })
		if err != nil {
			return err
		}
		account = accounts[i]
	}
	zones, err := cfList[named](cf, "/zones?account.id="+url.QueryEscape(account.ID))
	if err != nil {
		return err
	}
	if len(zones) == 0 {
		return errors.New("artifact: this account has no domain; add one at https://dash.cloudflare.com first")
	}
	zi, err := choose(p, "Domain", zones, func(z named) string { return z.Name }, func(z named) bool { return z.ID == saved.ZoneID })
	if err != nil {
		return err
	}
	zone := zones[zi]

	s := SetupConfig{AccountID: account.ID, ZoneID: zone.ID}
	hostDefault := func(flagVal, savedVal, prefix string) string {
		if flagVal != "" {
			return flagVal
		}
		if strings.HasSuffix(savedVal, "."+zone.Name) {
			return savedVal
		}
		return prefix + "." + zone.Name
	}
	for _, h := range []struct {
		dst                           *string
		label, flagVal, saved, prefix string
	}{
		{&s.AppHost, "Web app host", *appHost, saved.AppHost, "docs"},
		{&s.ContentHost, "Content host (untrusted HTML)", *contentHost, saved.ContentHost, "docs-content"},
		{&s.MCPHost, "Remote MCP host", *mcpHost, saved.MCPHost, "docs-mcp"},
	} {
		v := hostDefault(h.flagVal, h.saved, h.prefix)
		if h.flagVal == "" {
			if v, err = p.ask(h.label, v); err != nil {
				return err
			}
		}
		if v = strings.ToLower(strings.TrimSpace(v)); !strings.HasSuffix(v, "."+zone.Name) {
			return fmt.Errorf("artifact: %s must be a subdomain of %s", v, zone.Name)
		}
		*h.dst = v
	}
	if s.AppHost == s.ContentHost || s.AppHost == s.MCPHost || s.ContentHost == s.MCPHost {
		return errors.New("artifact: the three hosts must differ")
	}
	emailList := *emails
	if emailList == "" {
		if emailList, err = p.ask("Emails allowed to sign in (comma separated)", strings.Join(saved.Emails, ",")); err != nil {
			return err
		}
	}
	for _, e := range strings.Split(emailList, ",") {
		if e = strings.TrimSpace(e); e != "" {
			if !strings.Contains(e, "@") {
				return fmt.Errorf("artifact: %q is not an email", e)
			}
			s.Emails = append(s.Emails, e)
		}
	}
	if len(s.Emails) == 0 {
		return errors.New("artifact: at least one email is required")
	}

	// Fetch the server before changing anything in the account.
	bundle, err := loadServerBundle(*server)
	if err != nil {
		return err
	}
	if !*yes {
		ok, err := p.confirm(fmt.Sprintf("Deploy artifact-server to %s (account %s) at %s, %s and %s?",
			zone.Name, account.Name, s.AppHost, s.ContentHost, s.MCPHost))
		if err != nil || !ok {
			return errors.New("artifact: setup cancelled")
		}
	}

	newToken, err := deploy(cf, s, bundle, *rotate, stdout)
	if err != nil {
		return err
	}

	appURL := "https://" + s.AppHost
	switch {
	case newToken != "":
		cfg.Token = newToken
	case cfg.URL != appURL:
		cfg.Token = "" // the server keeps its token, but this machine never had it
	}
	cfg.URL, cfg.Setup = appURL, &s
	cfgPath, err := saveConfig(cfg)
	if err != nil {
		return err
	}

	fmt.Fprintf(stdout, "\nDone. Open %s and sign in with %s.\n", appURL, strings.Join(s.Emails, " or "))
	fmt.Fprintln(stdout, "New hosts can take a few minutes to get their certificates.")
	if cfg.Token != "" {
		fmt.Fprintf(stdout, "The CLI is ready (settings in %s).\n", cfgPath)
	} else {
		fmt.Fprintln(stdout, "This machine has no CLI token yet: run `artifact setup --rotate-token` to issue one.")
	}
	fmt.Fprintf(stdout, "Add the MCP server to your agent, for example:\n  claude mcp add --transport http artifacts https://%s/mcp\n", s.MCPHost)
	return nil
}

// deploy creates or updates every resource and uploads the Worker. It returns the new CLI token, or
// "" when the Worker keeps the one it has.
func deploy(cf *cfClient, s SetupConfig, b *serverBundle, rotate bool, out io.Writer) (string, error) {
	acct := "/accounts/" + s.AccountID
	step := func(what, result string) { fmt.Fprintf(out, "  %-42s %s\n", what, result) }

	// Access: the Zero Trust organization, a login method anyone on the allow list can use, two
	// policies and three apps, as in infra/main.tf.
	var org struct {
		AuthDomain string `json:"auth_domain"`
	}
	if err := cf.call("GET", acct+"/access/organizations", nil, &org); err != nil || org.AuthDomain == "" {
		if err := cf.call("POST", acct+"/access/organizations", map[string]any{}, &org); err != nil || org.AuthDomain == "" {
			return "", fmt.Errorf("artifact: Zero Trust is not set up on this account. Open https://one.dash.cloudflare.com, "+
				"pick a team name and the Free plan, then run `artifact setup` again (%v)", err)
		}
		step("Zero Trust organization", "created "+org.AuthDomain)
	}
	// New organizations sign in only Cloudflare account members by default; a one-time PIN by email
	// lets the allowed emails in.
	var idps []struct{ Type string }
	if err := cf.call("GET", acct+"/access/identity_providers", nil, &idps); err != nil {
		return "", err
	}
	if !slices.ContainsFunc(idps, func(i struct{ Type string }) bool { return i.Type == "onetimepin" }) {
		if err := cf.call("POST", acct+"/access/identity_providers",
			map[string]any{"name": "One-time PIN", "type": "onetimepin", "config": map[string]any{}}, nil); err != nil {
			return "", err
		}
		step("Login by one-time PIN", "enabled")
	}

	var include []map[string]any
	for _, e := range s.Emails {
		include = append(include, map[string]any{"email": map[string]string{"email": e}})
	}
	owners, err := upsertByName(cf, acct+"/access/policies", map[string]any{
		"name": "artifact-server owners", "decision": "allow", "include": include,
	}, step)
	if err != nil {
		return "", err
	}
	bypass, err := upsertByName(cf, acct+"/access/policies", map[string]any{
		"name": "artifact-server bypass", "decision": "bypass", "include": []any{map[string]any{"everyone": map[string]any{}}},
	}, step)
	if err != nil {
		return "", err
	}
	policy := func(id string) []any { return []any{map[string]any{"id": id, "precedence": 1}} }
	dest := func(uris ...string) []any {
		var d []any
		for _, u := range uris {
			d = append(d, map[string]string{"type": "public", "uri": u})
		}
		return d
	}
	app, err := upsertByName(cf, acct+"/access/apps", map[string]any{
		"name": "artifact-server", "type": "self_hosted", "session_duration": "720h",
		"destinations": dest(s.AppHost), "policies": policy(owners.ID),
	}, step)
	if err != nil {
		return "", err
	}
	// Paths the Worker authenticates itself (bearer token, share links, the SPA shell they load).
	if _, err := upsertByName(cf, acct+"/access/apps", map[string]any{
		"name": "artifact-server public paths", "type": "self_hosted",
		"destinations": dest(s.AppHost+"/mcp", s.AppHost+"/s/*", s.AppHost+"/api/share/*", s.AppHost+"/assets/*"),
		"policies":     policy(bypass.ID),
	}, step); err != nil {
		return "", err
	}
	// Remote MCP: Access is the OAuth server (Managed OAuth), so agents sign in like the web UI.
	mcpApp, err := upsertByName(cf, acct+"/access/apps", map[string]any{
		"name": "artifact-server mcp", "type": "self_hosted", "session_duration": "720h",
		"destinations": dest(s.MCPHost), "policies": policy(owners.ID),
		"oauth_configuration": map[string]any{
			"enabled": true,
			"dynamic_client_registration": map[string]any{
				"enabled": true, "allow_any_on_localhost": true, "allow_any_on_loopback": true,
				"allowed_uris": []string{"https://claude.ai/api/mcp/auth_callback", "https://antigravity.google/oauth-callback"},
			},
			"grant": map[string]any{"access_token_lifetime": "15m", "session_duration": "336h"},
		},
	}, step)
	if err != nil {
		return "", err
	}

	dbID, err := ensureD1(cf, acct, step)
	if err != nil {
		return "", err
	}
	if err := applyMigrations(cf, acct+"/d1/database/"+dbID, b.migrations, step); err != nil {
		return "", err
	}
	if err := ensureBucket(cf, acct, step); err != nil {
		return "", err
	}

	// The Worker.
	var scripts []struct {
		ID           string `json:"id"`
		MigrationTag string `json:"migration_tag"`
	}
	if err := cf.call("GET", acct+"/workers/scripts", nil, &scripts); err != nil {
		return "", err
	}
	exists, liveTag := false, ""
	for _, sc := range scripts {
		if sc.ID == workerName {
			exists, liveTag = true, sc.MigrationTag
		}
	}
	migrations, err := pendingMigrations(b.meta.Migrations, liveTag)
	if err != nil {
		return "", err
	}
	assetsJWT, err := uploadAssets(cf, acct, b.assets)
	if err != nil {
		return "", err
	}
	bindings := []map[string]any{
		{"type": "d1", "name": "DB", "database_id": dbID},
		{"type": "r2_bucket", "name": "BLOBS", "bucket_name": bucketName},
		{"type": "assets", "name": b.meta.Assets["binding"]},
	}
	for _, do := range b.meta.DurableObjects.Bindings {
		bindings = append(bindings, map[string]any{"type": "durable_object_namespace", "name": do.Name, "class_name": do.ClassName})
	}
	for name, text := range map[string]string{
		"APP_ORIGIN":            "https://" + s.AppHost,
		"CONTENT_ORIGIN":        "https://" + s.ContentHost,
		"MCP_ORIGIN":            "https://" + s.MCPHost,
		"CF_ACCESS_TEAM_DOMAIN": org.AuthDomain,
		"CF_ACCESS_AUD":         app.AUD,
		"CF_ACCESS_MCP_AUD":     mcpApp.AUD,
	} {
		bindings = append(bindings, map[string]any{"type": "plain_text", "name": name, "text": text})
	}
	assetConfig := map[string]any{}
	for k, v := range b.meta.Assets {
		if k != "directory" && k != "binding" {
			assetConfig[k] = v
		}
	}
	meta := map[string]any{
		"main_module":         "index.js",
		"compatibility_date":  b.meta.CompatibilityDate,
		"compatibility_flags": b.meta.CompatibilityFlags,
		"assets":              map[string]any{"jwt": assetsJWT, "config": assetConfig},
	}
	newToken := ""
	if !exists || rotate {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		newToken = hex.EncodeToString(buf)
		bindings = append(bindings, map[string]any{"type": "secret_text", "name": "ARTIFACT_TOKEN", "text": newToken})
	} else {
		meta["keep_bindings"] = []string{"secret_text"} // keep the ARTIFACT_TOKEN the Worker has
	}
	meta["bindings"] = bindings
	if migrations != nil {
		meta["migrations"] = migrations
	}
	form := newForm()
	form.part("metadata", "", "application/json", mustJSON(meta))
	form.part("index.js", "index.js", "application/javascript+module", b.worker)
	if err := cf.call("PUT", acct+"/workers/scripts/"+workerName, form, nil); err != nil {
		return "", err
	}
	step("Worker "+workerName, map[bool]string{true: "updated", false: "created"}[exists])
	// Only the custom domains serve it: a workers.dev URL would skip Access.
	if err := cf.call("POST", acct+"/workers/scripts/"+workerName+"/subdomain",
		map[string]bool{"enabled": false, "previews_enabled": false}, nil); err != nil {
		return "", err
	}

	for _, host := range []string{s.AppHost, s.ContentHost, s.MCPHost} {
		var domains []struct{ Hostname, Service string }
		if err := cf.call("GET", acct+"/workers/domains?hostname="+url.QueryEscape(host), nil, &domains); err != nil {
			return "", err
		}
		i := slices.IndexFunc(domains, func(d struct{ Hostname, Service string }) bool { return d.Hostname == host })
		if i >= 0 && domains[i].Service == workerName {
			continue
		}
		if i >= 0 {
			return "", fmt.Errorf("artifact: %s already serves the Worker %q", host, domains[i].Service)
		}
		if err := cf.call("PUT", acct+"/workers/domains",
			map[string]string{"hostname": host, "service": workerName, "zone_id": s.ZoneID}, nil); err != nil {
			return "", err
		}
		step("Domain "+host, "added")
	}
	return newToken, nil
}

type accessObject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	AUD  string `json:"aud"`
}

// upsertByName updates the Access object named body["name"] under list, or creates it.
func upsertByName(cf *cfClient, list string, body map[string]any, step func(string, string)) (accessObject, error) {
	items, err := cfList[accessObject](cf, list)
	if err != nil {
		return accessObject{}, err
	}
	var got accessObject
	name := body["name"].(string)
	if i := slices.IndexFunc(items, func(o accessObject) bool { return o.Name == name }); i >= 0 {
		err = cf.call("PUT", list+"/"+items[i].ID, body, &got)
	} else {
		err = cf.call("POST", list, body, &got)
		kind := map[bool]string{true: "Access policy ", false: "Access app "}[strings.HasSuffix(list, "/policies")]
		step(kind+name, "created")
	}
	return got, err
}

func ensureD1(cf *cfClient, acct string, step func(string, string)) (string, error) {
	var dbs []struct{ UUID, Name string }
	if err := cf.call("GET", acct+"/d1/database?name="+d1Name, nil, &dbs); err != nil {
		return "", err
	}
	for _, db := range dbs {
		if db.Name == d1Name {
			return db.UUID, nil
		}
	}
	var db struct{ UUID string }
	if err := cf.call("POST", acct+"/d1/database", map[string]string{"name": d1Name}, &db); err != nil {
		return "", err
	}
	step("D1 database "+d1Name, "created")
	return db.UUID, nil
}

// applyMigrations runs the migrations D1 has not seen, recorded in wrangler's d1_migrations table so
// that the Terraform path (wrangler d1 migrations apply) agrees on what is applied.
func applyMigrations(cf *cfClient, db string, migrations []sqlFile, step func(string, string)) error {
	query := func(sql string) ([]map[string]any, error) {
		var res []struct {
			Results []map[string]any `json:"results"`
		}
		if err := cf.call("POST", db+"/query", map[string]string{"sql": sql}, &res); err != nil || len(res) == 0 {
			return nil, err
		}
		return res[len(res)-1].Results, nil
	}
	if _, err := query(`CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`); err != nil {
		return err
	}
	rows, err := query(`SELECT name FROM "d1_migrations" ORDER BY id`)
	if err != nil {
		return err
	}
	applied := map[string]bool{}
	for _, r := range rows {
		applied[fmt.Sprint(r["name"])] = true
	}
	for _, m := range migrations {
		if applied[m.name] {
			continue
		}
		// One request per file, its record in the same batch, as wrangler does. CRLF breaks D1's
		// statement splitting inside triggers (workers-sdk#14991).
		sql := strings.ReplaceAll(m.sql, "\r\n", "\n") +
			"\nINSERT INTO \"d1_migrations\" (name)\nvalues ('" + strings.ReplaceAll(m.name, "'", "''") + "');"
		if _, err := query(sql); err != nil {
			return fmt.Errorf("artifact: migration %s: %w", m.name, err)
		}
		step("Migration "+m.name, "applied")
	}
	return nil
}

func ensureBucket(cf *cfClient, acct string, step func(string, string)) error {
	err := cf.call("GET", acct+"/r2/buckets/"+bucketName, nil, nil)
	var ce *cfError
	if err == nil || !errors.As(err, &ce) || (ce.Code != 10006 && ce.Status != http.StatusNotFound) {
		return err
	}
	if err := cf.call("POST", acct+"/r2/buckets", map[string]string{"name": bucketName}, nil); err != nil {
		return err
	}
	step("R2 bucket "+bucketName, "created")
	return nil
}

// pendingMigrations is the Durable Object migration to send: the steps after the Worker's live tag,
// or nil when it is up to date.
func pendingMigrations(all []map[string]any, live string) (map[string]any, error) {
	start := 0
	if live != "" {
		i := slices.IndexFunc(all, func(m map[string]any) bool { return m["tag"] == live })
		if i < 0 {
			return nil, fmt.Errorf("artifact: the Worker is at migration %q, which this release does not know; upgrade the CLI", live)
		}
		start = i + 1
	}
	if start >= len(all) {
		return nil, nil
	}
	var steps []map[string]any
	for _, m := range all[start:] {
		st := map[string]any{}
		for k, v := range m {
			if k != "tag" {
				st[k] = v
			}
		}
		steps = append(steps, st)
	}
	out := map[string]any{"new_tag": all[len(all)-1]["tag"], "steps": steps}
	if live != "" {
		out["old_tag"] = live
	}
	return out, nil
}

// uploadAssets sends the files Cloudflare does not have yet and returns the completion token the
// script upload refers to. https://developers.cloudflare.com/workers/static-assets/direct-upload/
func uploadAssets(cf *cfClient, acct string, files map[string][]byte) (string, error) {
	manifest := map[string]map[string]any{}
	byHash := map[string]string{}
	for p, data := range files {
		h := assetHash(p, data)
		manifest[p] = map[string]any{"hash": h, "size": len(data)}
		byHash[h] = p
	}
	var session struct {
		JWT     string     `json:"jwt"`
		Buckets [][]string `json:"buckets"`
	}
	if err := cf.call("POST", acct+"/workers/scripts/"+workerName+"/assets-upload-session",
		map[string]any{"manifest": manifest}, &session); err != nil {
		return "", err
	}
	if len(slices.Concat(session.Buckets...)) == 0 {
		return session.JWT, nil // every file is already there
	}
	done := ""
	for _, bucket := range session.Buckets {
		form := newForm()
		for _, h := range bucket {
			p := byHash[h]
			form.part(h, h, assetType(p), []byte(base64.StdEncoding.EncodeToString(files[p])))
		}
		var res struct {
			JWT string `json:"jwt"`
		}
		form.close()
		if err := cf.send("POST", cfAPI+acct+"/workers/assets/upload?base64=true", session.JWT,
			form.buf, form.w.FormDataContentType(), &res); err != nil {
			return "", fmt.Errorf("artifact: uploading assets: %w", err)
		}
		if res.JWT != "" {
			done = res.JWT
		}
	}
	if done == "" {
		return "", errors.New("artifact: Cloudflare did not confirm the asset upload")
	}
	return done, nil
}

// assetHash is the 32-hex-digit content hash the manifest needs. wrangler uses BLAKE3 over the same
// input; the API treats the hash as opaque, so SHA-256 only costs a re-upload after a wrangler deploy.
func assetHash(p string, data []byte) string {
	sum := sha256.Sum256([]byte(base64.StdEncoding.EncodeToString(data) + strings.TrimPrefix(path.Ext(p), ".")))
	return hex.EncodeToString(sum[:])[:32]
}

func assetType(p string) string {
	t := mime.TypeByExtension(path.Ext(p))
	if t == "" {
		return "application/octet-stream"
	}
	if strings.HasPrefix(t, "text/") && !strings.Contains(t, "charset") {
		t += "; charset=utf-8"
	}
	return t
}

// --- server bundle ---

type sqlFile struct{ name, sql string }

// workerMeta is worker/meta.json: what the release copied out of wrangler.jsonc.
type workerMeta struct {
	CompatibilityDate  string         `json:"compatibility_date"`
	CompatibilityFlags []string       `json:"compatibility_flags"`
	Assets             map[string]any `json:"assets"`
	DurableObjects     struct {
		Bindings []struct {
			Name      string `json:"name"`
			ClassName string `json:"class_name"`
		} `json:"bindings"`
	} `json:"durable_objects"`
	Migrations []map[string]any `json:"migrations"`
}

type serverBundle struct {
	worker     []byte
	meta       workerMeta
	assets     map[string][]byte // "/index.html" -> bytes
	migrations []sqlFile         // in apply order
}

// loadServerBundle reads server.tar.gz from file, or downloads the release matching this CLI.
func loadServerBundle(file string) (*serverBundle, error) {
	var raw []byte
	var err error
	if file != "" {
		raw, err = os.ReadFile(file)
	} else {
		raw, err = downloadServerBundle()
	}
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("artifact: server bundle: %w", err)
	}
	b := &serverBundle{assets: map[string][]byte{}}
	var metaRaw []byte
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("artifact: server bundle: %w", err)
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			return nil, err
		}
		name := path.Clean(strings.TrimPrefix(h.Name, "./"))
		switch {
		case name == "worker/index.js":
			b.worker = data
		case name == "worker/meta.json":
			metaRaw = data
		case strings.HasPrefix(name, "assets/"):
			b.assets["/"+strings.TrimPrefix(name, "assets/")] = data
		case strings.HasPrefix(name, "migrations/") && strings.HasSuffix(name, ".sql"):
			b.migrations = append(b.migrations, sqlFile{strings.TrimPrefix(name, "migrations/"), string(data)})
		}
	}
	if b.worker == nil || metaRaw == nil {
		return nil, errors.New("artifact: server bundle has no worker/index.js or worker/meta.json")
	}
	if err := json.Unmarshal(metaRaw, &b.meta); err != nil {
		return nil, fmt.Errorf("artifact: worker/meta.json: %w", err)
	}
	slices.SortFunc(b.migrations, func(x, y sqlFile) int { return compareMigrations(x.name, y.name) })
	return b, nil
}

// compareMigrations orders like wrangler: by the number before the first "_", then by name.
func compareMigrations(a, b string) int {
	num := func(s string) int {
		n, err := strconv.Atoi(strings.SplitN(s, "_", 2)[0])
		if err != nil {
			return -1
		}
		return n
	}
	if na, nb := num(a), num(b); na != nb {
		return na - nb
	}
	return strings.Compare(a, b)
}

var pseudoVersion = regexp.MustCompile(`-\d{14}-[0-9a-f]{12}$`)

// downloadServerBundle fetches server.tar.gz from the release tagged with this CLI's version (the
// latest release for a development build) and checks it against the release's checksums.txt.
func downloadServerBundle() ([]byte, error) {
	base := releaseBase + "/latest/download"
	if v := cliVersion(); strings.HasPrefix(v, "v") && !pseudoVersion.MatchString(v) {
		base = releaseBase + "/download/" + v
	}
	get := func(u string) ([]byte, error) {
		res, err := http.Get(u)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("artifact: GET %s: %s", u, res.Status)
		}
		return io.ReadAll(res.Body)
	}
	sums, err := get(base + "/checksums.txt")
	if err != nil {
		return nil, err
	}
	raw, err := get(base + "/server.tar.gz")
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	for _, line := range strings.Split(string(sums), "\n") {
		if f := strings.Fields(line); len(f) == 2 && f[1] == "server.tar.gz" {
			if f[0] != hex.EncodeToString(sum[:]) {
				return nil, errors.New("artifact: server.tar.gz does not match checksums.txt")
			}
			return raw, nil
		}
	}
	return nil, errors.New("artifact: checksums.txt has no entry for server.tar.gz")
}

// --- Cloudflare API client ---

type cfClient struct {
	token string
	http  *http.Client
}

type cfError struct {
	Status int
	Code   int
	Msg    string
}

func (e *cfError) Error() string {
	return fmt.Sprintf("cloudflare: %s (code %d, HTTP %d)", e.Msg, e.Code, e.Status)
}

// call sends body as JSON (or as the form it is) to the API and decodes the envelope's result into out.
func (c *cfClient) call(method, p string, body any, out any) error {
	var rd io.Reader
	ctype := ""
	switch b := body.(type) {
	case nil:
	case *form:
		b.close()
		rd, ctype = b.buf, b.w.FormDataContentType()
	default:
		rd, ctype = bytes.NewReader(mustJSON(b)), "application/json"
	}
	return c.send(method, cfAPI+p, c.token, rd, ctype, out)
}

func (c *cfClient) send(method, u, token string, body io.Reader, ctype string, out any) error {
	req, err := http.NewRequest(method, u, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	var env struct {
		Success bool `json:"success"`
		Errors  []struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"errors"`
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil || !env.Success || res.StatusCode >= 300 {
		e := &cfError{Status: res.StatusCode, Msg: method + " " + strings.TrimPrefix(u, cfAPI)}
		if len(env.Errors) > 0 {
			e.Code, e.Msg = env.Errors[0].Code, env.Errors[0].Message
		}
		return e
	}
	if out != nil && len(env.Result) > 0 && string(env.Result) != "null" {
		return json.Unmarshal(env.Result, out)
	}
	return nil
}

// cfList reads every page of a list endpoint.
func cfList[T any](c *cfClient, p string) ([]T, error) {
	const perPage = 50 // the largest page /accounts and /zones allow
	sep := "?"
	if strings.Contains(p, "?") {
		sep = "&"
	}
	var all []T
	for page := 1; page <= 100; page++ { // ponytail: 5000 items at most, plenty for one account
		var items []T
		if err := c.call("GET", fmt.Sprintf("%s%spage=%d&per_page=%d", p, sep, page, perPage), nil, &items); err != nil {
			return nil, err
		}
		all = append(all, items...)
		if len(items) < perPage {
			break
		}
	}
	return all, nil
}

// form is a multipart body whose parts carry their own Content-Type.
type form struct {
	buf    *bytes.Buffer
	w      *multipart.Writer
	closed bool
}

func newForm() *form {
	buf := &bytes.Buffer{}
	return &form{buf: buf, w: multipart.NewWriter(buf)}
}

func (f *form) part(name, filename, ctype string, data []byte) {
	disp := fmt.Sprintf(`form-data; name=%q`, name)
	if filename != "" {
		disp += fmt.Sprintf(`; filename=%q`, filename)
	}
	w, _ := f.w.CreatePart(textproto.MIMEHeader{"Content-Disposition": {disp}, "Content-Type": {ctype}})
	_, _ = w.Write(data)
}

func (f *form) close() {
	if !f.closed {
		_ = f.w.Close()
		f.closed = true
	}
}

func mustJSON(v any) []byte {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return raw
}

// --- prompts ---

type prompter struct {
	r   *bufio.Reader
	w   io.Writer
	yes bool
}

// ask returns the answer, or def on an empty answer (and without asking under --yes).
func (p *prompter) ask(label, def string) (string, error) {
	if p.yes && def != "" {
		return def, nil
	}
	for {
		if def != "" {
			fmt.Fprintf(p.w, "%s [%s]: ", label, def)
		} else {
			fmt.Fprintf(p.w, "%s: ", label)
		}
		line, err := p.r.ReadString('\n')
		if line = strings.TrimSpace(line); line == "" {
			line = def
		}
		if line != "" {
			return line, nil
		}
		if err != nil {
			return "", fmt.Errorf("artifact: %s is required", strings.ToLower(label))
		}
	}
}

func (p *prompter) confirm(question string) (bool, error) {
	a, err := p.ask(question+" [Y/n]", "y")
	return strings.HasPrefix(strings.ToLower(a), "y"), err
}

// choose picks one item, the only one without asking, else by number (default: the saved one).
func choose[T any](p *prompter, label string, items []T, name func(T) string, isDefault func(T) bool) (int, error) {
	if len(items) == 1 {
		return 0, nil
	}
	def := max(slices.IndexFunc(items, isDefault), 0)
	if !p.yes {
		for i, it := range items {
			fmt.Fprintf(p.w, "  %d) %s\n", i+1, name(it))
		}
	}
	a, err := p.ask(label, strconv.Itoa(def+1))
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(a)
	if err != nil || n < 1 || n > len(items) {
		return 0, fmt.Errorf("artifact: %q is not one of 1-%d", a, len(items))
	}
	return n - 1, nil
}

// secret reads a line without echoing it when stdin is a terminal.
func (p *prompter) secret(label string) (string, error) {
	fmt.Fprintf(p.w, "%s: ", label)
	if f, ok := confirmIn.(*os.File); ok {
		if st, err := f.Stat(); err == nil && st.Mode()&os.ModeCharDevice != 0 {
			stty := func(arg string) {
				cmd := exec.Command("stty", arg)
				cmd.Stdin = f
				_ = cmd.Run()
			}
			stty("-echo")
			defer func() { stty("echo"); fmt.Fprintln(p.w) }()
		}
	}
	line, _ := p.r.ReadString('\n')
	if line = strings.TrimSpace(line); line == "" {
		return "", fmt.Errorf("artifact: %s is required", strings.ToLower(label))
	}
	return line, nil
}
