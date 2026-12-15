package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
)

type tarEntry struct {
	name     string
	typeflag byte
	content  string
	linkname string
}

func makeTarGz(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		hdr := &tar.Header{Name: e.name, Typeflag: e.typeflag, Mode: 0o644}
		if e.typeflag == tar.TypeDir {
			hdr.Mode = 0o755
		}
		if e.typeflag == tar.TypeReg {
			hdr.Size = int64(len(e.content))
		}
		if e.typeflag == tar.TypeSymlink {
			hdr.Linkname = e.linkname
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("write header %q: %v", e.name, err)
		}
		if e.typeflag == tar.TypeReg {
			if _, err := tw.Write([]byte(e.content)); err != nil {
				t.Fatalf("write body %q: %v", e.name, err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// runExtract drives doExtract over a real TCP connection so the client can
// half-close (signal EOF on the body) while still reading the response.
func runExtract(t *testing.T, dest string, strip int, tarGz []byte) byte {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	args, err := json.Marshal(extractArgs{Dest: dest, StripComponents: strip})
	if err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		c, err := ln.Accept()
		if err != nil {
			return
		}
		doExtract(c, args)
		_ = c.Close()
	}()

	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err := c.Write(tarGz); err != nil {
		t.Fatal(err)
	}
	if tc, ok := c.(*net.TCPConn); ok {
		_ = tc.CloseWrite()
	}

	hdr := make([]byte, 5)
	if _, err := io.ReadFull(c, hdr); err != nil {
		t.Fatalf("read response: %v", err)
	}
	<-done
	return hdr[0]
}

func TestDoExtractDotRooted(t *testing.T) {
	dest := t.TempDir()
	tarGz := makeTarGz(t, []tarEntry{
		{"./", tar.TypeDir, "", ""},
		{"./node", tar.TypeReg, "node\n", ""},
		{"./out/", tar.TypeDir, "", ""},
		{"./out/server-main.js", tar.TypeReg, "main\n", ""},
		{"./bin/", tar.TypeDir, "", ""},
		{"./bin/codium-server", tar.TypeReg, "srv\n", ""},
	})

	if status := runExtract(t, dest, 1, tarGz); status != stOK {
		t.Fatalf("status = %d, want %d", status, stOK)
	}

	for _, rel := range []string{"node", "out/server-main.js", "bin/codium-server"} {
		if _, err := os.Stat(filepath.Join(dest, rel)); err != nil {
			t.Errorf("expected %s to exist: %v", rel, err)
		}
	}
	// The bug flattened these to the top level; they must not be there.
	for _, rel := range []string{"server-main.js", "codium-server"} {
		if _, err := os.Stat(filepath.Join(dest, rel)); err == nil {
			t.Errorf("%s should not exist at the top level", rel)
		}
	}
}

func TestDoExtractEscapeNeutralized(t *testing.T) {
	dest := t.TempDir()
	tarGz := makeTarGz(t, []tarEntry{
		{"top/", tar.TypeDir, "", ""},
		{"top/../../escape.txt", tar.TypeReg, "pwn", ""},
	})

	if status := runExtract(t, dest, 1, tarGz); status != stOK {
		t.Fatalf("status = %d, want %d", status, stOK)
	}

	if _, err := os.Stat(filepath.Join(dest, "escape.txt")); err != nil {
		t.Errorf("expected escape.txt inside dest: %v", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dest), "escape.txt")); err == nil {
		t.Errorf("escape.txt escaped dest")
	}
}

// requireSymlinks skips when the platform cannot create symlinks (Windows
// without Developer Mode or admin).
func requireSymlinks(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Symlink("target", filepath.Join(dir, "link")); err != nil {
		t.Skipf("symlinks not supported: %v", err)
	}
}

func TestDoExtractSymlinkEscapeBlocked(t *testing.T) {
	requireSymlinks(t)
	valid := []struct {
		name     string
		linkname string
		entry    string
	}{
		{"absolute link", "/", "escaped.txt"},
		{"parent link", "../../..", "escaped.txt"},
	}
	for _, tc := range valid {
		t.Run(tc.name, func(t *testing.T) {
			dest := t.TempDir()
			outside := filepath.Join(filepath.Dir(dest), tc.entry)
			_ = os.Remove(outside)
			tarGz := makeTarGz(t, []tarEntry{
				{"top/", tar.TypeDir, "", ""},
				{"top/link", tar.TypeSymlink, "", tc.linkname},
				{"top/link/" + tc.entry, tar.TypeReg, "pwn", ""},
			})

			if status := runExtract(t, dest, 1, tarGz); status == stOK {
				t.Fatalf("extract succeeded through an escaping symlink")
			}
			if _, err := os.Stat(outside); err == nil {
				t.Fatalf("%s was written outside dest", tc.entry)
			}
		})
	}
}

func TestDoExtractInternalSymlinkKept(t *testing.T) {
	requireSymlinks(t)
	dest := t.TempDir()
	tarGz := makeTarGz(t, []tarEntry{
		{"top/", tar.TypeDir, "", ""},
		{"top/real.txt", tar.TypeReg, "data", ""},
		{"top/link.txt", tar.TypeSymlink, "", "real.txt"},
	})

	if status := runExtract(t, dest, 1, tarGz); status != stOK {
		t.Fatalf("status = %d, want %d", status, stOK)
	}
	target, err := os.Readlink(filepath.Join(dest, "link.txt"))
	if err != nil {
		t.Fatalf("readlink: %v", err)
	}
	if target != "real.txt" {
		t.Fatalf("link target = %q, want real.txt", target)
	}
}
