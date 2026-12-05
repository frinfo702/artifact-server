// Package skills holds the agent skills that `artifact skills install` writes out.
package skills

import "embed"

// FS has one directory per skill at its root.
//
//go:embed artifact-server
var FS embed.FS
