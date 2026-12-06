// artifact is the single-binary CLI for artifact-server v2.
package main

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/frinfo702/artifact-server/skills"
)

// version is set by the release build (-ldflags "-X main.version=v1.2.3"); go install
// builds fall back to the module version Go records, e.g. v1.2.3 or (devel).
var version = ""

func cliVersion() string {
	if version != "" {
		return version
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		return info.Main.Version
	}
	return "(devel)"
}

type Client struct {
	BaseURL string
	Token   string
	Actor   string
	HTTP    *http.Client
}

// Config is what `artifact setup` saves, so the CLI works without exporting anything.
type Config struct {
	URL   string       `json:"url"`
	Token string       `json:"token"`
	Setup *SetupConfig `json:"setup,omitempty"`
}

// configPath is $XDG_CONFIG_HOME/artifact/config.json, else ~/.config/artifact/config.json.
func configPath() (string, error) {
	dir := os.Getenv("XDG_CONFIG_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, ".config")
	}
	return filepath.Join(dir, "artifact", "config.json"), nil
}

// loadConfig returns the saved config, or a zero Config when there is none.
func loadConfig() (Config, error) {
	var cfg Config
	path, err := configPath()
	if err != nil {
		return cfg, err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return cfg, fmt.Errorf("artifact: %s: %w", path, err)
	}
	cfg.URL = strings.TrimRight(cfg.URL, "/")
	return cfg, nil
}

// saveConfig writes cfg readable by the user only, since it holds the token, and returns its path.
func saveConfig(cfg Config) (string, error) {
	path, err := configPath()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	raw, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(path, append(raw, '\n'), 0o600); err != nil {
		return "", err
	}
	return path, os.Chmod(path, 0o600)
}

// NewClientFromEnv builds an API client from ARTIFACT_URL, ARTIFACT_TOKEN and ARTIFACT_ACTOR,
// falling back to the saved config. The saved token is only sent to the saved URL.
func NewClientFromEnv() (*Client, error) {
	cfg, err := loadConfig()
	if err != nil {
		return nil, err
	}
	base := cmp.Or(strings.TrimRight(os.Getenv("ARTIFACT_URL"), "/"), cfg.URL, "http://localhost:8787")
	token := os.Getenv("ARTIFACT_TOKEN")
	if token == "" && base == cfg.URL {
		token = cfg.Token
	}
	if token == "" {
		u, err := url.Parse(base)
		if err == nil && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1") {
			token = "dev-token"
		} else {
			return nil, errors.New("artifact: no token for " + base + "; run `artifact setup` or set ARTIFACT_TOKEN")
		}
	}
	actor := os.Getenv("ARTIFACT_ACTOR")
	if actor == "" {
		user := os.Getenv("USER")
		if user == "" {
			user = "local"
		}
		actor = "cli:" + user + "|" + user
	}
	return &Client{
		BaseURL: base,
		Token:   token,
		Actor:   actor,
		HTTP:    &http.Client{Timeout: 30 * time.Second},
	}, nil
}

func (c *Client) do(method, path string, body any) ([]byte, error) {
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, c.BaseURL+"/api"+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("X-Artifact-Actor", c.Actor)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("artifact: cannot reach %s: %w", c.BaseURL, err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 400 {
		var errPayload struct {
			Error  string `json:"error"`
			Detail string `json:"detail"`
		}
		_ = json.Unmarshal(data, &errPayload)
		msg := errPayload.Error
		if msg == "" {
			msg = errPayload.Detail
		}
		if msg == "" {
			msg = res.Status
		}
		return nil, &HTTPError{Status: res.StatusCode, Msg: msg}
	}
	return data, nil
}

// HTTPError is a 4xx/5xx from the server. A 409 (someone else changed the blocks) exits with 3.
type HTTPError struct {
	Status int
	Msg    string
}

func (e *HTTPError) Error() string { return "artifact: " + e.Msg }

func run(args []string, stdout io.Writer) error {
	if len(args) == 0 {
		printUsage(stdout)
		return errors.New("missing subcommand")
	}
	if args[0] == "--version" || args[0] == "-v" {
		fmt.Fprintf(stdout, "artifact %s\n", cliVersion())
		return nil
	}
	if args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		printUsage(stdout)
		return nil
	}
	if args[0] == "skills" {
		return cmdSkills(args[1:], stdout)
	}
	if args[0] == "setup" {
		return cmdSetup(args[1:], stdout)
	}

	client, err := NewClientFromEnv()
	if err != nil {
		return err
	}

	sub, rest := args[0], args[1:]
	switch sub {
	case "ls":
		return cmdLs(client, rest, stdout)
	case "new":
		return cmdNew(client, rest, stdout)
	case "read":
		return cmdRead(client, rest, stdout)
	case "grep":
		return cmdGrep(client, rest, stdout)
	case "edit", "insert", "replace", "delete", "move", "apply":
		return cmdEdit(client, sub, rest, stdout)
	case "focus":
		return cmdFocus(client, rest, stdout)
	case "commit":
		return cmdCommit(client, rest, stdout)
	case "history":
		return cmdHistory(client, rest, stdout)
	case "restore":
		return cmdRestore(client, rest, stdout)
	case "comments":
		return cmdComments(client, rest, stdout)
	case "comment-add":
		return cmdCommentAdd(client, rest, stdout)
	case "comment-reply":
		return cmdCommentReply(client, rest, stdout)
	case "comment-resolve":
		return cmdCommentResolve(client, rest, stdout)
	case "react":
		return cmdReact(client, rest, stdout)
	case "share":
		return cmdShare(client, rest, stdout)
	case "design-publish":
		return cmdDesignPublish(client, rest, stdout)
	default:
		return fmt.Errorf("artifact: unknown command %q", sub)
	}
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, `artifact - CLI for artifact-server v2

Usage:
  artifact setup [--rotate-token] [--yes]   deploy to your Cloudflare account and configure this CLI

  artifact ls [--kind doc|design] [--search <query>]
  artifact new <title> [--file <path.md>]
  artifact read <id> [--format blocks|md|json] [--checkpoint <chk_id>]
                    [--outline] [--section <blk>] [--from <blk>] [--to <blk>] [--since-rev <n>]
  artifact grep <id> <text>

  Edits (common flags: --base-rev <n> --force --json; exit 3 when someone else changed the blocks):
  artifact edit <id> --block <blk> --old <text> --new <text>
  artifact insert <id> [--after <blk> | --parent <blk>] < section.md
  artifact replace <id> --from <blk> [--to <blk>] < section.md
  artifact delete <id> <blk> [--to <blk>]
  artifact move <id> <blk> [--after <blk>]
  artifact apply <id> < edits.json
  artifact focus <id> --from <blk> [--to <blk>] [--ttl <seconds>] | --clear

  artifact commit <id> -m <message>
  artifact history <id>
  artifact restore <id> <checkpoint_id>
  artifact comments <id> [--open]
  artifact comment-add <id> --block <blk_id> [--quote <text>] -m <body>
  artifact comment-reply <id> <comment_id> -m <body>
  artifact comment-resolve <id> <comment_id> [--reopen]
  artifact react <id> --block|--comment|--reply <target_id> <emoji> [--off]
  artifact share <id> [--view|--comment|--edit|--off] [--rotate]
  artifact design-publish --title <title> [--id <art_id>] [--base <ver>] <files...>

  artifact skills install [--dir <path>] [--yes]   agent skill into ~/.claude/skills and ~/.agents/skills`)
}

func cmdLs(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("ls", flag.ContinueOnError)
	kind := fs.String("kind", "", "doc or design")
	search := fs.String("search", "", "full-text search query")
	limit := fs.Int("limit", 50, "max items")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	q := url.Values{}
	if *kind != "" {
		q.Set("kind", *kind)
	}
	if *search != "" {
		q.Set("q", *search)
	}
	q.Set("limit", fmt.Sprintf("%d", *limit))
	raw, err := c.do(http.MethodGet, "/artifacts?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	var items []struct {
		ID        string `json:"artifact_id"`
		Kind      string `json:"kind"`
		Title     string `json:"title"`
		Rev       int    `json:"rev"`
		ShareMode string `json:"share_mode"`
		UpdatedAt string `json:"updated_at"`
	}
	if err := json.Unmarshal(raw, &items); err != nil {
		return err
	}
	for _, it := range items {
		share := ""
		if it.ShareMode == "link" {
			share = " [shared]"
		}
		fmt.Fprintf(stdout, "%s\t%-6s\trev=%-4d\t%s%s\n", it.ID, it.Kind, it.Rev, it.Title, share)
	}
	return nil
}

func cmdNew(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("new", flag.ContinueOnError)
	filePath := fs.String("file", "", "markdown file path")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact new <title> [--file <path.md>]")
	}
	title := fs.Arg(0)
	var md string
	if *filePath != "" {
		b, err := os.ReadFile(*filePath)
		if err != nil {
			return err
		}
		md = string(b)
	} else {
		stat, _ := os.Stdin.Stat()
		if stat != nil && (stat.Mode()&os.ModeCharDevice) == 0 {
			b, err := io.ReadAll(os.Stdin)
			if err != nil {
				return err
			}
			md = string(b)
		}
	}
	raw, err := c.do(http.MethodPost, "/docs", map[string]any{
		"title":    title,
		"markdown": md,
	})
	if err != nil {
		return err
	}
	var res struct {
		ArtifactID string `json:"artifact_id"`
		Title      string `json:"title"`
		Rev        int    `json:"rev"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "%s\t%s\trev=%d\n%s/a/%s\n", res.ArtifactID, res.Title, res.Rev, c.BaseURL, res.ArtifactID)
	return nil
}

func cmdRead(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("read", flag.ContinueOnError)
	format := fs.String("format", "blocks", "blocks, md, or json")
	checkpoint := fs.String("checkpoint", "", "checkpoint id")
	outline := fs.Bool("outline", false, "headings only")
	section := fs.String("section", "", "heading block id: that section only")
	from := fs.String("from", "", "first block id")
	to := fs.String("to", "", "last block id")
	sinceRev := fs.Int("since-rev", -1, "also list what changed after this rev")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact read <id> [--format blocks|md|json]")
	}
	q := url.Values{}
	if *outline {
		q.Set("outline", "true")
	}
	for k, v := range map[string]string{"section": *section, "from": *from, "to": *to} {
		if v != "" {
			q.Set(k, v)
		}
	}
	if *sinceRev >= 0 {
		q.Set("since_rev", fmt.Sprint(*sinceRev))
	}
	return readDoc(c, fs.Arg(0), *format, *checkpoint, q, stdout)
}

func cmdGrep(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("grep", flag.ContinueOnError)
	format := fs.String("format", "blocks", "blocks or json")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 {
		return errors.New("usage: artifact grep <id> <text>")
	}
	return readDoc(c, fs.Arg(0), *format, "", url.Values{"query": {fs.Arg(1)}}, stdout)
}

func readDoc(c *Client, id, format, checkpoint string, q url.Values, stdout io.Writer) error {
	apiFmt, ok := map[string]string{"blocks": "compact", "md": "markdown", "json": "json"}[format]
	if !ok {
		return fmt.Errorf("artifact: --format must be blocks, md or json, not %q", format)
	}
	if format == "json" {
		for _, k := range []string{"outline", "section", "from", "to", "query"} {
			if q.Has(k) {
				apiFmt = "compact" // narrowing works on compact blocks only
			}
		}
	}
	q.Set("format", apiFmt)
	if checkpoint != "" {
		q.Set("checkpoint", checkpoint)
	}
	raw, err := c.do(http.MethodGet, "/docs/"+url.PathEscape(id)+"?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	if apiFmt == "markdown" {
		var res struct {
			Markdown string `json:"markdown"`
		}
		if err := json.Unmarshal(raw, &res); err != nil {
			return err
		}
		fmt.Fprint(stdout, res.Markdown)
		return nil
	}
	if format == "json" {
		var buf bytes.Buffer
		_ = json.Indent(&buf, raw, "", "  ")
		fmt.Fprintln(stdout, buf.String())
		return nil
	}
	var res struct {
		ArtifactID string `json:"artifact_id"`
		Title      string `json:"title"`
		Rev        int    `json:"rev"`
		Blocks     []struct {
			ID      string         `json:"id"`
			Type    string         `json:"type"`
			Props   map[string]any `json:"props"`
			MD      string         `json:"md"`
			Headers []string       `json:"headers"`
			Rows    [][]string     `json:"rows"`
		} `json:"blocks"`
		Outline []struct {
			ID         string `json:"id"`
			Level      int    `json:"level"`
			MD         string `json:"md"`
			BlockCount int    `json:"block_count"`
		} `json:"outline"`
		Changes []struct {
			Rev      int      `json:"rev"`
			Actor    string   `json:"actor"`
			BlockIDs []string `json:"block_ids"`
		} `json:"changes"`
		ChangesNote string `json:"changes_note"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "# %s (%s, rev=%d)\n", res.Title, res.ArtifactID, res.Rev)
	for _, h := range res.Outline {
		fmt.Fprintf(stdout, "%s[%s] %s (%d blocks)\n", strings.Repeat("  ", max(h.Level-1, 0)), h.ID, h.MD, h.BlockCount)
	}
	for _, b := range res.Blocks {
		if b.Type == "table" {
			fmt.Fprintf(stdout, "[%s] (table %d rows)\n", b.ID, len(b.Rows)+len(b.Headers))
		} else {
			fmt.Fprintf(stdout, "[%s] (%s) %s\n", b.ID, b.Type, b.MD)
		}
	}
	for _, ch := range res.Changes {
		fmt.Fprintf(stdout, "~ rev=%d %s: %s\n", ch.Rev, ch.Actor, strings.Join(ch.BlockIDs, " "))
	}
	if res.ChangesNote != "" {
		fmt.Fprintf(stdout, "~ %s\n", res.ChangesNote)
	}
	return nil
}

func cmdEdit(c *Client, action string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet(action, flag.ContinueOnError)
	baseRev := fs.Int("base-rev", -1, "rev you last read: fail with exit 3 if someone changed these blocks since")
	force := fs.Bool("force", false, "overwrite even if someone changed the blocks")
	asJSON := fs.Bool("json", false, "print the server response")
	block := fs.String("block", "", "block id")
	old := fs.String("old", "", "text to replace (must occur once)")
	newText := fs.String("new", "", "replacement text")
	after := fs.String("after", "", "place after this block id")
	parent := fs.String("parent", "", "append as children of this block id")
	from := fs.String("from", "", "first block id")
	to := fs.String("to", "", "last block id")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	usage := map[string]string{
		"edit":    "<id> --block <blk> --old <text> --new <text>",
		"insert":  "<id> [--after <blk> | --parent <blk>] < section.md",
		"replace": "<id> --from <blk> [--to <blk>] < section.md",
		"delete":  "<id> <blk> [--to <blk>]",
		"move":    "<id> <blk> [--after <blk>]",
		"apply":   "<id> < edits.json",
	}[action]
	need := 1
	if action == "delete" || action == "move" {
		need = 2
	}
	if fs.NArg() < need {
		return fmt.Errorf("usage: artifact %s %s", action, usage)
	}
	id := fs.Arg(0)

	var edits []map[string]any
	switch action {
	case "edit":
		if *block == "" || *old == "" {
			return fmt.Errorf("usage: artifact edit %s", usage)
		}
		edits = []map[string]any{{"action": "str_replace", "block_id": *block, "old": *old, "new": *newText}}
	case "insert", "replace":
		md, err := stdinText()
		if err != nil {
			return err
		}
		if action == "insert" {
			e := map[string]any{"action": "insert_markdown", "markdown": md}
			if *after != "" {
				e["after_block_id"] = *after
			}
			if *parent != "" {
				e["parent_id"] = *parent
			}
			edits = []map[string]any{e}
		} else {
			if *from == "" {
				return fmt.Errorf("usage: artifact replace %s", usage)
			}
			edits = []map[string]any{{"action": "replace_range", "from_block_id": *from, "to_block_id": cmp.Or(*to, *from), "markdown": md}}
		}
	case "delete":
		e := map[string]any{"action": "delete", "block_id": fs.Arg(1)}
		if *to != "" {
			e["to_block_id"] = *to
		}
		edits = []map[string]any{e}
	case "move":
		e := map[string]any{"action": "move", "block_id": fs.Arg(1)}
		if *after != "" {
			e["after_block_id"] = *after
		}
		edits = []map[string]any{e}
	case "apply":
		raw, err := stdinText()
		if err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(raw), &edits); err != nil {
			return fmt.Errorf("artifact apply: stdin must be a JSON array of edits: %w", err)
		}
	}

	body := map[string]any{"edits": edits, "force": *force}
	if *baseRev >= 0 {
		body["base_rev"] = *baseRev
	}
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(id)+"/edits", body)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(stdout, raw)
	}
	var res struct {
		Rev     int `json:"rev"`
		Changed []struct {
			ID string `json:"id"`
		} `json:"changed"`
		Deleted    []string `json:"deleted"`
		Concurrent []struct {
			BlockID string `json:"block_id"`
			Actor   string `json:"actor"`
		} `json:"concurrent"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return err
	}
	ids := make([]string, len(res.Changed))
	for i, b := range res.Changed {
		ids[i] = b.ID
	}
	fmt.Fprintf(stdout, "rev=%d changed=%s deleted=%s\n", res.Rev, strings.Join(ids, ","), strings.Join(res.Deleted, ","))
	for _, cc := range res.Concurrent {
		fmt.Fprintf(stdout, "also changed by %s: %s (read it again)\n", cc.Actor, cc.BlockID)
	}
	return nil
}

func cmdFocus(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("focus", flag.ContinueOnError)
	from := fs.String("from", "", "first block id")
	to := fs.String("to", "", "last block id (default: --from)")
	ttl := fs.Int("ttl", 60, "seconds until the marker disappears")
	clear := fs.Bool("clear", false, "remove the marker")
	asJSON := fs.Bool("json", false, "print the server response")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 || (*from == "") == !*clear {
		return errors.New("usage: artifact focus <id> --from <blk> [--to <blk>] [--ttl <seconds>] | --clear")
	}
	body := map[string]any{"block_ids": []string{}}
	if !*clear {
		body = map[string]any{"from_block_id": *from, "to_block_id": cmp.Or(*to, *from), "ttl_seconds": *ttl}
	}
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(fs.Arg(0))+"/focus", body)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(stdout, raw)
	}
	if *clear {
		fmt.Fprintln(stdout, "focus cleared")
		return nil
	}
	var res struct {
		Focus struct {
			BlockIDs []string `json:"block_ids"`
		} `json:"focus"`
	}
	_ = json.Unmarshal(raw, &res)
	fmt.Fprintf(stdout, "focus %s for %ds\n", strings.Join(res.Focus.BlockIDs, ","), *ttl)
	return nil
}

// stdinText reads piped stdin; it refuses a terminal so a command never hangs waiting for input.
func stdinText() (string, error) {
	if stat, _ := os.Stdin.Stat(); stat == nil || stat.Mode()&os.ModeCharDevice != 0 {
		return "", errors.New("artifact: pipe the content on stdin")
	}
	b, err := io.ReadAll(os.Stdin)
	return string(b), err
}

func printJSON(w io.Writer, raw []byte) error {
	var buf bytes.Buffer
	if err := json.Indent(&buf, raw, "", "  "); err != nil {
		return err
	}
	_, err := fmt.Fprintln(w, buf.String())
	return err
}

// parseFlags lets flags follow positional args (`read <id> --format md`): flag.Parse alone stops at
// the first positional and silently ignores every flag after it.
func parseFlags(fs *flag.FlagSet, args []string) error {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if len(a) < 2 || a[0] != '-' {
			pos = append(pos, a)
			continue
		}
		flags = append(flags, a)
		name := strings.TrimLeft(a, "-")
		if strings.Contains(name, "=") {
			continue
		}
		f := fs.Lookup(name)
		if f == nil {
			continue // fs.Parse reports it
		}
		if b, ok := f.Value.(interface{ IsBoolFlag() bool }); ok && b.IsBoolFlag() {
			continue
		}
		if i+1 < len(args) {
			i++
			flags = append(flags, args[i])
		}
	}
	return fs.Parse(append(append(flags, "--"), pos...))
}

func cmdCommit(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("commit", flag.ContinueOnError)
	msg := fs.String("m", "", "checkpoint message")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 || *msg == "" {
		return errors.New("usage: artifact commit <id> -m <message>")
	}
	id := fs.Arg(0)
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(id)+"/checkpoints", map[string]any{
		"message": *msg,
	})
	if err != nil {
		return err
	}
	var cp struct {
		ID  string `json:"id"`
		Rev int    `json:"rev"`
	}
	_ = json.Unmarshal(raw, &cp)
	fmt.Fprintf(stdout, "%s\trev=%d\t%s\n", cp.ID, cp.Rev, *msg)
	return nil
}

func cmdHistory(c *Client, args []string, stdout io.Writer) error {
	if len(args) < 1 {
		return errors.New("usage: artifact history <id>")
	}
	raw, err := c.do(http.MethodGet, "/docs/"+url.PathEscape(args[0])+"/checkpoints", nil)
	if err != nil {
		return err
	}
	var cps []struct {
		ID      string `json:"id"`
		Rev     int    `json:"rev"`
		Pinned  bool   `json:"pinned"`
		Trigger string `json:"trigger_reason"`
		Message string `json:"message"`
		Actor   *struct {
			Name string `json:"name"`
		} `json:"actor"`
		CreatedAt string `json:"created_at"`
	}
	if err := json.Unmarshal(raw, &cps); err != nil {
		return err
	}
	for _, cp := range cps {
		pin := " "
		if cp.Pinned {
			pin = "*"
		}
		who := ""
		if cp.Actor != nil {
			who = cp.Actor.Name
		}
		fmt.Fprintf(stdout, "%s %s\trev=%-4d\t%-12s\t%-16s\t%s\n", pin, cp.ID, cp.Rev, cp.Trigger, who, cp.Message)
	}
	return nil
}

func cmdRestore(c *Client, args []string, stdout io.Writer) error {
	if len(args) < 2 {
		return errors.New("usage: artifact restore <id> <checkpoint_id>")
	}
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(args[0])+"/restore", map[string]any{
		"checkpoint_id": args[1],
	})
	if err != nil {
		return err
	}
	var res struct {
		Rev int `json:"rev"`
	}
	_ = json.Unmarshal(raw, &res)
	fmt.Fprintf(stdout, "restored %s to %s (new rev=%d)\n", args[0], args[1], res.Rev)
	return nil
}

func cmdComments(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("comments", flag.ContinueOnError)
	openOnly := fs.Bool("open", false, "only open threads")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact comments <id> [--open]")
	}
	path := "/docs/" + url.PathEscape(fs.Arg(0)) + "/comments"
	if *openOnly {
		path += "?status=open"
	}
	raw, err := c.do(http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	var threads []struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Body   string `json:"body"`
		Anchor struct {
			BlockID string `json:"block_id"`
			Quote   string `json:"quote"`
		} `json:"anchor"`
		Author struct {
			Name string `json:"name"`
		} `json:"author"`
		Reactions []reaction `json:"reactions"`
		Replies   []struct {
			ID     string `json:"id"`
			Body   string `json:"body"`
			Author struct {
				Name string `json:"name"`
			} `json:"author"`
			Reactions []reaction `json:"reactions"`
		} `json:"replies"`
	}
	if err := json.Unmarshal(raw, &threads); err != nil {
		return err
	}
	for _, t := range threads {
		fmt.Fprintf(stdout, "%s [%s] block=%s (%s): %s\n", t.ID, t.Status, t.Anchor.BlockID, t.Author.Name, t.Body)
		if len(t.Reactions) > 0 {
			fmt.Fprintf(stdout, "     %s\n", reactionsLine(t.Reactions))
		}
		for _, r := range t.Replies {
			fmt.Fprintf(stdout, "  └─ %s %s: %s\n", r.ID, r.Author.Name, r.Body)
			if len(r.Reactions) > 0 {
				fmt.Fprintf(stdout, "     %s\n", reactionsLine(r.Reactions))
			}
		}
	}
	return nil
}

func cmdCommentAdd(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("comment-add", flag.ContinueOnError)
	blockID := fs.String("block", "", "block id")
	quote := fs.String("quote", "", "quoted snippet")
	body := fs.String("m", "", "comment body")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 || *blockID == "" || *body == "" {
		return errors.New("usage: artifact comment-add <id> --block <blk_id> -m <body>")
	}
	anchor := map[string]any{"block_id": *blockID}
	if *quote != "" {
		anchor["quote"] = *quote
	}
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(fs.Arg(0))+"/comments", map[string]any{
		"anchor": anchor,
		"body":   *body,
	})
	if err != nil {
		return err
	}
	var t struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &t)
	fmt.Fprintf(stdout, "%s\n", t.ID)
	return nil
}

func cmdCommentReply(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("comment-reply", flag.ContinueOnError)
	body := fs.String("m", "", "reply body")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 || *body == "" {
		return errors.New("usage: artifact comment-reply <id> <comment_id> -m <body>")
	}
	_, err := c.do(
		http.MethodPost,
		"/docs/"+url.PathEscape(fs.Arg(0))+"/comments/"+url.PathEscape(fs.Arg(1))+"/replies",
		map[string]any{"body": *body},
	)
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "replied")
	return nil
}

func cmdCommentResolve(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("comment-resolve", flag.ContinueOnError)
	reopen := fs.Bool("reopen", false, "reopen thread")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 {
		return errors.New("usage: artifact comment-resolve <id> <comment_id> [--reopen]")
	}
	status := "resolved"
	if *reopen {
		status = "open"
	}
	_, err := c.do(
		http.MethodPost,
		"/docs/"+url.PathEscape(fs.Arg(0))+"/comments/"+url.PathEscape(fs.Arg(1))+"/resolve",
		map[string]any{"status": status},
	)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "%s -> %s\n", fs.Arg(1), status)
	return nil
}

type reaction struct {
	Emoji  string `json:"emoji"`
	Actors []struct {
		Name string `json:"name"`
	} `json:"actors"`
}

// reactionsLine reads as "👍 3  👀 1".
func reactionsLine(rs []reaction) string {
	parts := make([]string, len(rs))
	for i, r := range rs {
		parts[i] = fmt.Sprintf("%s %d", r.Emoji, len(r.Actors))
	}
	return strings.Join(parts, "  ")
}

func cmdReact(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("react", flag.ContinueOnError)
	block := fs.String("block", "", "block id")
	comment := fs.String("comment", "", "comment (thread) id")
	reply := fs.String("reply", "", "reply id")
	off := fs.Bool("off", false, "remove your reaction")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	var targetType, targetID string
	given := 0
	for t, id := range map[string]string{"block": *block, "comment": *comment, "reply": *reply} {
		if id != "" {
			targetType, targetID = t, id
			given++
		}
	}
	if fs.NArg() < 2 || given != 1 {
		return errors.New("usage: artifact react <id> --block|--comment|--reply <target_id> <emoji> [--off]")
	}
	raw, err := c.do(http.MethodPut, "/docs/"+url.PathEscape(fs.Arg(0))+"/reactions", map[string]any{
		"target_type": targetType,
		"target_id":   targetID,
		"emoji":       fs.Arg(1),
		"on":          !*off,
	})
	if err != nil {
		return err
	}
	var res struct {
		Reactions []reaction `json:"reactions"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return err
	}
	if len(res.Reactions) == 0 {
		fmt.Fprintln(stdout, "(none)")
		return nil
	}
	fmt.Fprintln(stdout, reactionsLine(res.Reactions))
	return nil
}

func cmdShare(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("share", flag.ContinueOnError)
	view := fs.Bool("view", false, "share link as viewer")
	comment := fs.Bool("comment", false, "share link as commenter")
	edit := fs.Bool("edit", false, "share link as editor")
	off := fs.Bool("off", false, "disable share link")
	rotate := fs.Bool("rotate", false, "rotate share token")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact share <id> [--view|--comment|--edit|--off]")
	}
	mode := "link"
	role := "view"
	if *off {
		mode = "private"
	} else if *edit {
		role = "edit"
	} else if *comment {
		role = "comment"
	} else if *view {
		role = "view"
	}
	raw, err := c.do(http.MethodPost, "/docs/"+url.PathEscape(fs.Arg(0))+"/share", map[string]any{
		"mode":   mode,
		"role":   role,
		"rotate": *rotate,
	})
	if err != nil {
		return err
	}
	var res struct {
		Mode  string `json:"mode"`
		Role  string `json:"role"`
		Token string `json:"token"`
	}
	_ = json.Unmarshal(raw, &res)
	if res.Mode == "private" || res.Token == "" {
		fmt.Fprintln(stdout, "share disabled (Only you)")
		return nil
	}
	fmt.Fprintf(stdout, "%s/s/%s (role=%s)\n", c.BaseURL, res.Token, res.Role)
	return nil
}

func cmdDesignPublish(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("design-publish", flag.ContinueOnError)
	id := fs.String("id", "", "existing design id")
	base := fs.String("base", "", "base version id")
	title := fs.String("title", "", "design title")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact design-publish --title <title> <files...>")
	}
	var files []map[string]any
	for _, p := range fs.Args() {
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		name := filepath.Base(p)
		if utf8.Valid(b) {
			files = append(files, map[string]any{"path": name, "text": string(b)})
		} else {
			files = append(files, map[string]any{"path": name, "base64": base64.StdEncoding.EncodeToString(b)})
		}
	}
	body := map[string]any{"files": files}
	if *id != "" {
		body["artifact_id"] = *id
	}
	if *base != "" {
		body["base_version"] = *base
	}
	if *title != "" {
		body["title"] = *title
	}
	raw, err := c.do(http.MethodPost, "/designs", body)
	if err != nil {
		return err
	}
	var res struct {
		ArtifactID string `json:"artifact_id"`
		ReviewURL  string `json:"review_url"`
	}
	_ = json.Unmarshal(raw, &res)
	fmt.Fprintf(stdout, "%s\n%s\n", res.ArtifactID, res.ReviewURL)
	return nil
}

// confirmIn is where the install prompt reads its answer; tests swap it.
var confirmIn io.Reader = os.Stdin

// cmdSkills writes the embedded agent skills into each agent's global skills directory, after the user
// confirms, overwriting older copies.
func cmdSkills(args []string, stdout io.Writer) error {
	usage := errors.New("usage: artifact skills install [--dir <path>] [--yes]")
	flags := flag.NewFlagSet("skills", flag.ContinueOnError)
	dir := flags.String("dir", "", "install only into this skills directory")
	yes := flags.Bool("yes", false, "do not ask for confirmation")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	if flags.NArg() != 1 || flags.Arg(0) != "install" {
		return usage
	}
	names, err := fs.ReadDir(skills.FS, ".")
	if err != nil {
		return err
	}
	dests := []string{*dir}
	if *dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		dests = []string{filepath.Join(home, ".claude", "skills"), filepath.Join(home, ".agents", "skills")}
	}
	var targets []string
	for _, d := range dests {
		for _, s := range names {
			targets = append(targets, filepath.Join(d, s.Name()))
		}
	}
	if !*yes {
		fmt.Fprintf(os.Stderr, "Install (replacing any existing copy):\n  %s\nProceed? [y/N] ", strings.Join(targets, "\n  "))
		answer, _ := bufio.NewReader(confirmIn).ReadString('\n')
		if a := strings.ToLower(strings.TrimSpace(answer)); a != "y" && a != "yes" {
			return errors.New("artifact: skills not installed (pass --yes to skip the prompt)")
		}
	}
	for _, target := range targets {
		if err := os.RemoveAll(target); err != nil { // drop files a newer skill no longer has
			return err
		}
		skill, _ := fs.Sub(skills.FS, filepath.Base(target))
		if err := os.CopyFS(target, skill); err != nil {
			return err
		}
		fmt.Fprintln(stdout, target)
	}
	return nil
}

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		var he *HTTPError
		if errors.As(err, &he) && he.Status == http.StatusConflict {
			os.Exit(3)
		}
		os.Exit(1)
	}
}
