// Package autotuner carries the web app, so the Windows program can ship it inside the .exe.
package autotuner

import "embed"

//go:embed web
var Web embed.FS
