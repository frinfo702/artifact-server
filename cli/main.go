// artifact is the single-binary CLI for artifact-server v2.
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const version = "2.0.0"

type Client struct {
	BaseURL string
	Token   string
	Actor   string
	HTTP    *http.Client
}

// NewClientFromEnv builds an API client from ARTIFACT_URL, ARTIFACT_TOKEN, and ARTIFACT_ACTOR.
func NewClientFromEnv() (*Client, error) {
	base := strings.TrimRight(os.Getenv("ARTIFACT_URL"), "/")
	if base == "" {
		base = "http://localhost:8787"
	}
	token := os.Getenv("ARTIFACT_TOKEN")
	if token == "" {
		u, err := url.Parse(base)
		if err == nil && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1") {
			token = "dev-token"
		} else {
			return nil, errors.New("artifact: set ARTIFACT_TOKEN")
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
		return nil, fmt.Errorf("artifact: %s", msg)
	}
	return data, nil
}

func (c *Client) callMCP(tool string, args map[string]any) ([]byte, error) {
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      tool,
			"arguments": args,
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+"/mcp", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("X-Artifact-Actor", c.Actor)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	respRaw, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	var rpc struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respRaw, &rpc); err != nil {
		return nil, err
	}
	if rpc.Error != nil {
		return nil, fmt.Errorf("artifact: %s", rpc.Error.Message)
	}
	if len(rpc.Result.Content) == 0 {
		return nil, errors.New("artifact: empty MCP response")
	}
	text := rpc.Result.Content[0].Text
	if rpc.Result.IsError {
		return nil, fmt.Errorf("artifact: %s", text)
	}
	return []byte(text), nil
}

func run(args []string, stdout io.Writer) error {
	if len(args) == 0 {
		printUsage(stdout)
		return errors.New("missing subcommand")
	}
	if args[0] == "--version" || args[0] == "-v" {
		fmt.Fprintf(stdout, "artifact %s\n", version)
		return nil
	}
	if args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		printUsage(stdout)
		return nil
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
	case "patch":
		return cmdPatch(client, rest, stdout)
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
  artifact ls [--kind doc|design] [--search <query>]
  artifact new <title> [--file <path.md>]
  artifact read <id> [--format blocks|md|json] [--checkpoint <chk_id>]
  artifact patch <id> [--block <blk_id> --md <text>] [--insert-after <blk_id> --type <type> --md <text>] [--move <blk_id> --after <target_id>] [--delete <blk_id>] [--base-rev <n>]
  artifact commit <id> -m <message>
  artifact history <id>
  artifact restore <id> <checkpoint_id>
  artifact comments <id> [--open]
  artifact comment-add <id> --block <blk_id> [--quote <text>] -m <body>
  artifact comment-reply <id> <comment_id> -m <body>
  artifact comment-resolve <id> <comment_id> [--reopen]
  artifact share <id> [--view|--comment|--edit|--off] [--rotate]
  artifact design-publish --title <title> [--id <art_id>] [--base <ver>] <files...>`)
}

func cmdLs(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("ls", flag.ContinueOnError)
	kind := fs.String("kind", "", "doc or design")
	search := fs.String("search", "", "full-text search query")
	limit := fs.Int("limit", 50, "max items")
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact read <id> [--format blocks|md|json]")
	}
	id := fs.Arg(0)
	apiFmt := *format
	if apiFmt == "blocks" {
		apiFmt = "compact"
	} else if apiFmt == "md" {
		apiFmt = "markdown"
	}
	q := url.Values{"format": {apiFmt}}
	if *checkpoint != "" {
		q.Set("checkpoint", *checkpoint)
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
	if *format == "json" {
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
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "# %s (%s, rev=%d)\n", res.Title, res.ArtifactID, res.Rev)
	for _, b := range res.Blocks {
		if b.Type == "table" {
			fmt.Fprintf(stdout, "[%s] (table %d rows)\n", b.ID, len(b.Rows)+len(b.Headers))
		} else {
			fmt.Fprintf(stdout, "[%s] (%s) %s\n", b.ID, b.Type, b.MD)
		}
	}
	return nil
}

func cmdPatch(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("patch", flag.ContinueOnError)
	blockID := fs.String("block", "", "target block id for replace")
	insertAfter := fs.String("insert-after", "", "insert new block after this block id")
	moveID := fs.String("move", "", "block id to move")
	afterID := fs.String("after", "", "target block id for move")
	deleteID := fs.String("delete", "", "block id to delete")
	blockType := fs.String("type", "paragraph", "block type for insert")
	md := fs.String("md", "", "inline markdown content")
	baseRev := fs.Int("base-rev", -1, "base rev for OT merge")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: artifact patch <id> --block <blk_id> --md <text>")
	}
	id := fs.Arg(0)

	var edits []map[string]any
	if *blockID != "" {
		edits = append(edits, map[string]any{
			"action":   "replace",
			"block_id": *blockID,
			"md":       *md,
		})
	}
	if *insertAfter != "" {
		edits = append(edits, map[string]any{
			"action":         "insert_after",
			"after_block_id": *insertAfter,
			"type":           *blockType,
			"md":             *md,
		})
	}
	if *moveID != "" {
		edits = append(edits, map[string]any{
			"action":         "move",
			"block_id":       *moveID,
			"after_block_id": *afterID,
		})
	}
	if *deleteID != "" {
		edits = append(edits, map[string]any{
			"action":   "delete",
			"block_id": *deleteID,
		})
	}
	if len(edits) == 0 {
		return errors.New("artifact patch: specify --block, --insert-after, --move, or --delete")
	}

	mcpArgs := map[string]any{
		"artifact_id": id,
		"edits":       edits,
	}
	if *baseRev >= 0 {
		mcpArgs["base_rev"] = *baseRev
	}
	raw, err := c.callMCP("patch_doc", mcpArgs)
	if err != nil {
		return err
	}
	var res struct {
		Rev   int    `json:"rev"`
		Title string `json:"title"`
	}
	_ = json.Unmarshal(raw, &res)
	fmt.Fprintf(stdout, "patched %s -> rev=%d\n", id, res.Rev)
	return nil
}

func cmdCommit(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("commit", flag.ContinueOnError)
	msg := fs.String("m", "", "checkpoint message")
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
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
		Replies []struct {
			Body   string `json:"body"`
			Author struct {
				Name string `json:"name"`
			} `json:"author"`
		} `json:"replies"`
	}
	if err := json.Unmarshal(raw, &threads); err != nil {
		return err
	}
	for _, t := range threads {
		fmt.Fprintf(stdout, "%s [%s] block=%s (%s): %s\n", t.ID, t.Status, t.Anchor.BlockID, t.Author.Name, t.Body)
		for _, r := range t.Replies {
			fmt.Fprintf(stdout, "  └─ %s: %s\n", r.Author.Name, r.Body)
		}
	}
	return nil
}

func cmdCommentAdd(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("comment-add", flag.ContinueOnError)
	blockID := fs.String("block", "", "block id")
	quote := fs.String("quote", "", "quoted snippet")
	body := fs.String("m", "", "comment body")
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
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

func cmdShare(c *Client, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("share", flag.ContinueOnError)
	view := fs.Bool("view", false, "share link as viewer")
	comment := fs.Bool("comment", false, "share link as commenter")
	edit := fs.Bool("edit", false, "share link as editor")
	off := fs.Bool("off", false, "disable share link")
	rotate := fs.Bool("rotate", false, "rotate share token")
	if err := fs.Parse(args); err != nil {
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
	if err := fs.Parse(args); err != nil {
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

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
