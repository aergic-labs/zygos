package main

import "testing"

func TestStripComponents(t *testing.T) {
	tests := []struct {
		in   string
		n    int
		want string
		keep bool
	}{
		// VSCodium REH tarballs are rooted at "./", so "." is a component.
		{"./", 1, "", false},
		{"./node", 1, "node", true},
		{"./out/server-main.js", 1, "out/server-main.js", true},
		{"./bin/codium-server", 1, "bin/codium-server", true},
		// Named top-level directory (the usual server tarball layout).
		{"vscode-server-linux-x64/", 1, "", false},
		{"vscode-server-linux-x64/out/server-main.js", 1, "out/server-main.js", true},
		// Entries with n or fewer components are dropped.
		{"node", 1, "", false},
		{"a/b", 2, "", false},
		// ".." is neutralized after the strip, so it stays inside dest.
		{"top/../../etc/passwd", 1, "etc/passwd", true},
		// n == 0 keeps the cleaned path.
		{"top/hello.txt", 0, "top/hello.txt", true},
		// A negative n is treated as 0 and never panics.
		{"top/hello.txt", -1, "top/hello.txt", true},
	}
	for _, tt := range tests {
		got, keep := stripComponents(tt.in, tt.n)
		if got != tt.want || keep != tt.keep {
			t.Errorf("stripComponents(%q, %d) = (%q, %v), want (%q, %v)",
				tt.in, tt.n, got, keep, tt.want, tt.keep)
		}
	}
}
