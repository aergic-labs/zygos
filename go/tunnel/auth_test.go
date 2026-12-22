package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"
)

func useTestBearer(t *testing.T) []byte {
	t.Helper()
	orig := bearer
	tok := bytes.Repeat([]byte{0xab}, tokenLen)
	bearer = tok
	t.Cleanup(func() { bearer = orig })
	return tok
}

func TestHandleConnHandshakeDeadline(t *testing.T) {
	orig := unauthenticatedReadTimeout
	unauthenticatedReadTimeout = 100 * time.Millisecond
	t.Cleanup(func() { unauthenticatedReadTimeout = orig })

	server, client := net.Pipe()
	t.Cleanup(func() { _ = client.Close() })

	done := make(chan struct{})
	go func() {
		handleConn(server)
		close(done)
	}()

	// Nothing is written: the peer never sends the token.
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("handleConn did not return on the handshake deadline")
	}
}

func TestHandleConnBadTokenDoesNotTouchIdleTimer(t *testing.T) {
	useTestBearer(t)
	before := time.Now().Add(-time.Hour)
	lastAct = before

	server, client := net.Pipe()
	done := make(chan struct{})
	go func() {
		handleConn(server)
		close(done)
	}()

	if _, err := client.Write(make([]byte, tokenLen)); err != nil {
		t.Fatal(err)
	}
	_ = client.Close()
	<-done

	if !lastAct.Equal(before) {
		t.Fatal("an unauthenticated connection reset the idle timer")
	}
}

func TestHandleConnGoodTokenTouchesIdleTimer(t *testing.T) {
	tok := useTestBearer(t)
	before := time.Now().Add(-time.Hour)
	lastAct = before

	server, client := net.Pipe()
	done := make(chan struct{})
	go func() {
		handleConn(server)
		close(done)
	}()

	// Token, then a 6-byte request header with an unknown op and no args.
	req := append(append([]byte{}, tok...), 0xff, 0, 0, 0, 0, 0)
	if _, err := client.Write(req); err != nil {
		t.Fatal(err)
	}
	// Drain the default-op response so the server's write does not block on
	// the synchronous pipe.
	resp := make([]byte, 5)
	if _, err := io.ReadFull(client, resp); err != nil {
		t.Fatalf("read response: %v", err)
	}
	<-done
	_ = client.Close()

	if !lastAct.After(before) {
		t.Fatal("an authenticated connection did not touch the idle timer")
	}
}

func TestHandleConnRejectsOversizedArgLen(t *testing.T) {
	tok := useTestBearer(t)

	server, client := net.Pipe()
	done := make(chan struct{})
	go func() {
		handleConn(server)
		close(done)
	}()

	req := make([]byte, tokenLen+6)
	copy(req, tok)
	req[tokenLen] = opHealth
	binary.BigEndian.PutUint32(req[tokenLen+2:], maxArgLen+1)
	if _, err := client.Write(req); err != nil {
		t.Fatal(err)
	}
	resp := make([]byte, 5)
	if _, err := io.ReadFull(client, resp); err != nil {
		t.Fatalf("read response: %v", err)
	}
	_ = client.Close()
	<-done

	if resp[0] != stBadReq {
		t.Fatalf("got status %d, want stBadReq (%d)", resp[0], stBadReq)
	}
	if activeOps.Load() != 0 {
		t.Fatalf("activeOps leaked: %d", activeOps.Load())
	}
}

func TestWriteMetaFileErrorOnMissingDir(t *testing.T) {
	tok := useTestBearer(t)
	badPath := filepath.Join(t.TempDir(), "nonexistent", "meta.json")
	if err := writeMetaFile(badPath, 1234, 42, tok); err == nil {
		t.Fatal("expected error writing meta file into missing directory")
	}
}

