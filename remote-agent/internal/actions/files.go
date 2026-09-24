package actions

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// defaultTempPaths is what clear_temp_files may delete from unless the operator
// narrows or widens it. Deliberately short: a disk-pressure remediation that
// can reach outside a scratch directory is a footgun, not a fix.
var defaultTempPaths = []string{"/tmp", "/var/tmp", "/var/cache/aiops"}

// Files younger than this are left alone — something is probably still writing
// them, and deleting an in-flight temp file breaks the process that owns it.
const minTempAge = 1 * time.Hour

// clearTempFilesHandler deletes regular files under an allowlisted temp root.
//
//	path      string (required, must be at or under an allowed root)
//	older_than_hours int (default 1)
//	dry_run   bool   (default false — report what would go, delete nothing)
//
// Directories, symlinks and sockets are never removed: only plain files, and
// only ones old enough to be stale.
func clearTempFilesHandler(allowed []string) Handler {
	if len(allowed) == 0 {
		allowed = defaultTempPaths
	}
	return func(ctx context.Context, args map[string]any, emit Emit) (any, error) {
		requested := argString(args, "path", "")
		if requested == "" {
			return nil, fmt.Errorf("clear_temp_files requires a 'path' arg; allowed roots: %s", strings.Join(allowed, ", "))
		}
		root, err := resolveTempRoot(requested, allowed)
		if err != nil {
			return nil, err
		}
		age := time.Duration(argInt(args, "older_than_hours", 1, 24*365)) * time.Hour
		if age < minTempAge {
			age = minTempAge
		}
		dryRun, _ := args["dry_run"].(bool)
		cutoff := time.Now().Add(-age)

		var removed []string
		var freed int64
		var failed int
		err = filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return nil // unreadable subtree: skip it, do not abort the sweep
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if entry.IsDir() {
				return nil
			}
			info, err := entry.Info()
			if err != nil || !info.Mode().IsRegular() || info.ModTime().After(cutoff) {
				return nil
			}
			if dryRun {
				removed = append(removed, path)
				freed += info.Size()
				return nil
			}
			if err := os.Remove(path); err != nil {
				failed++
				return nil
			}
			removed = append(removed, path)
			freed += info.Size()
			return nil
		})
		if err != nil {
			return nil, err
		}

		if emit != nil {
			verb := "removed"
			if dryRun {
				verb = "would remove"
			}
			emit(fmt.Sprintf("%s %d files (%.1f MiB) under %s older than %s\n",
				verb, len(removed), float64(freed)/(1<<20), root, age))
		}
		// The file list can be enormous; the count and the bytes are the part
		// an operator reads, so only a sample of names goes back.
		sample := removed
		if len(sample) > 50 {
			sample = sample[:50]
		}
		return map[string]any{
			"root":          root,
			"dry_run":       dryRun,
			"older_than":    age.String(),
			"files_removed": len(removed),
			"bytes_freed":   freed,
			"failed":        failed,
			"sample":        sample,
		}, nil
	}
}

// resolveTempRoot resolves the requested path and requires it to sit at or
// under one of the allowed roots, after symlinks — so /tmp/link-to-etc cannot
// be used to walk out.
func resolveTempRoot(path string, allowed []string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("path must be absolute: %q", path)
	}
	clean := filepath.Clean(path)
	if real, err := filepath.EvalSymlinks(clean); err == nil {
		clean = real
	}
	for _, root := range allowed {
		rootClean := filepath.Clean(root)
		if real, err := filepath.EvalSymlinks(rootClean); err == nil {
			rootClean = real
		}
		if clean == rootClean || strings.HasPrefix(clean, rootClean+string(os.PathSeparator)) {
			return clean, nil
		}
	}
	return "", fmt.Errorf("path %q is not under an allowed temp root (%s)", clean, strings.Join(allowed, ", "))
}
