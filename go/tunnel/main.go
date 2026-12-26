// Command tunnel is the zygos remote transport: a small static Go server
// that replaces the ssh session control shell and the HTTP tunnel. It
// listens on a loopback port and speaks a minimal per-op protocol over
// raw TCP, reached through the client's SOCKS forward.
//
// Protocol, one op per connection:
//
//	handshake (mutual HMAC-SHA256, raw secret never on the wire):
//	  C -> S: [protoVersion:u8 (2)][clientNonce:32]
//	  S -> C: [serverNonce:32][HMAC-SHA256(key, "zygos-srv:"||clientNonce||serverNonce):32]
//	  C -> S: [HMAC-SHA256(key, "zygos-cli:"||serverNonce||clientNonce):32]
//	request:  [op:u8][flags:u8][argLen:u32][args]
//	response: [status:u8][argLen:u32][args]
//
// args is JSON for the small ops. For the streaming ops the body follows
// the header:
//
//   - PUT / GET: raw body, EOF-delimited via half-close.
//   - SPAWN:     raw stdin one way; framed [stream:u8][len:u32][data]
//     chunks the other way, terminated by an exit frame.
//
// Every op is client-initiated. The server never sends a request frame.
package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// --- ops ---

const (
	opExec     = 1
	opSpawn    = 2
	opPut      = 3
	opGet      = 4
	opStat     = 5
	opReaddir  = 6
	opMkdir    = 7
	opRename   = 8
	opRm       = 9
	opEnv      = 10
	opKill     = 11
	opHealth   = 12
	opWaitFile = 14
)

// --- response status ---

const (
	stOK      = 0
	stError   = 1
	stMissing = 2
	stBadReq  = 3
	stDenied  = 4
)

// --- spawn stream tags ---

const (
	streamStdout = 0
	streamStderr = 1
	streamExit   = 2
)

// tokenLen is the raw shared secret and nonce length (32 bytes).
// The meta file holds the secret hex-encoded (2*tokenLen chars).
const (
	tokenLen       = 32
	protoVersion   = 2
	serverMacLabel = "zygos-srv:"
	clientMacLabel = "zygos-cli:"
)

func computeMAC(key []byte, label string, a, b []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(label))
	mac.Write(a)
	mac.Write(b)
	return mac.Sum(nil)
}

// maxArgLen caps per-request JSON arg allocations.
const maxArgLen = 16 << 20

var (
	port     = flag.Int("port", 0, "listen port (0 = pick free)")
	metaFile = flag.String("meta-file", "", "write port/pid/token JSON here (atomic)")
	idleMs   = flag.Int("idle-timeout-ms", 120000, "exit after this many ms idle")
	detach   = flag.Bool("detach", false, "self-daemonize (new session, no controlling terminal)")
)

var (
	bearer    []byte
	lastAct   time.Time
	actMu     sync.Mutex
	activeOps atomic.Int64
)

func main() {
	flag.Parse()

	// Self-daemonize: re-exec detached and let the parent exit. The child
	// carries ZYGOS_DAEMON so it doesn't recurse.
	if *detach && os.Getenv("ZYGOS_DAEMON") == "" {
		if err := daemonize(); err != nil {
			fatal("daemonize: %v", err)
		}
		os.Exit(0)
	}

	// Self-generate the bearer token from crypto/rand. The resolver reads
	// it from the meta file (writeMetaFile serializes it as hex). Avoids a
	// pre-listener window where a token file would sit on disk with no
	// listener, and removes one putFile round-trip from cold start.
	bearer = make([]byte, tokenLen)
	var err error
	if _, err = rand.Read(bearer); err != nil {
		fatal("rand: %v", err)
	}

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		fatal("listen: %v", err)
	}
	actual := ln.Addr().(*net.TCPAddr).Port
	if *metaFile != "" {
		if err := writeMetaFile(*metaFile, actual, os.Getpid(), bearer); err != nil {
			fatal("meta-file: %v", err)
		}
	}

	lastAct = time.Now()
	go idleWatch()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		removeMetaFile()
		os.Exit(0)
	}()

	logf("listening on 127.0.0.1:%d", actual)
	for {
		conn, err := ln.Accept()
		if err != nil {
			continue
		}
		go handleConn(conn)
	}
}

// unauthenticatedReadTimeout bounds how long a connection may hold a
// goroutine before it proves it holds the bearer token. Var for tests.
var unauthenticatedReadTimeout = 10 * time.Second

func handleConn(conn net.Conn) {
	defer conn.Close()

	// An unauthenticated peer gets a short window for the mutual HMAC
	// handshake and request header, and does not reset the idle timer
	// until it proves knowledge of the shared secret.
	if err := conn.SetDeadline(time.Now().Add(unauthenticatedReadTimeout)); err != nil {
		return
	}

	// 1. Client sends [protoVersion:1][clientNonce:32].
	cHello := make([]byte, 1+tokenLen)
	if _, err := io.ReadFull(conn, cHello); err != nil {
		return
	}
	if cHello[0] != protoVersion {
		return
	}
	clientNonce := cHello[1:]

	// 2. Server replies [serverNonce:32][serverMac:32].
	serverNonce := make([]byte, tokenLen)
	if _, err := rand.Read(serverNonce); err != nil {
		return
	}
	serverMac := computeMAC(bearer, serverMacLabel, clientNonce, serverNonce)
	sHello := make([]byte, 0, tokenLen*2)
	sHello = append(sHello, serverNonce...)
	sHello = append(sHello, serverMac...)
	if _, err := conn.Write(sHello); err != nil {
		return
	}

	// 3. Client proves knowledge of the secret with [clientMac:32].
	clientMac := make([]byte, tokenLen)
	if _, err := io.ReadFull(conn, clientMac); err != nil {
		return
	}
	expectedClientMac := computeMAC(bearer, clientMacLabel, serverNonce, clientNonce)
	if subtle.ConstantTimeCompare(clientMac, expectedClientMac) != 1 {
		return
	}

	hdr := make([]byte, 6)
	if _, err := io.ReadFull(conn, hdr); err != nil {
		return
	}
	touch()
	activeOps.Add(1)
	defer func() {
		touch()
		activeOps.Add(-1)
	}()
	// Authenticated: long-running ops must not be cut by the handshake
	// deadline.
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return
	}
	op := hdr[0]
	argLen := binary.BigEndian.Uint32(hdr[2:6])
	if argLen > maxArgLen {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	args := make([]byte, argLen)
	if _, err := io.ReadFull(conn, args); err != nil {
		return
	}

	switch op {
	case opExec:
		doExec(conn, args)
	case opSpawn:
		doSpawn(conn, args)
	case opPut:
		doPut(conn, args)
	case opGet:
		doGet(conn, args)
	case opStat:
		doStat(conn, args)
	case opReaddir:
		doReaddir(conn, args)
	case opMkdir:
		doMkdir(conn, args)
	case opRename:
		doRename(conn, args)
	case opRm:
		doRm(conn, args)
	case opEnv:
		doEnv(conn, args)
	case opKill:
		doKill(conn, args)
	case opHealth:
		_ = writeResp(conn, stOK, nil)
	case opWaitFile:
		doWaitFile(conn, args)

	// --- zygos ops (100+) ---
	case opServerStatus:
		doServerStatus(conn, args)
	case opServerCleanup:
		doServerCleanup(conn, args)
	case opServerFinalize:
		doServerFinalize(conn, args)
	case opLock:
		doLock(conn, args)
	case opUnlock:
		doUnlock(conn, args)
	case opExtract:
		doExtract(conn, args)

	default:
		_ = writeResp(conn, stBadReq, nil)
	}
}

// --- framing ---

func writeResp(w io.Writer, status byte, args []byte) error {
	hdr := make([]byte, 5)
	hdr[0] = status
	binary.BigEndian.PutUint32(hdr[1:5], uint32(len(args)))
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	if len(args) > 0 {
		_, err := w.Write(args)
		return err
	}
	return nil
}

func writeJSON(w io.Writer, status byte, v any) {
	b, _ := json.Marshal(v)
	_ = writeResp(w, status, b)
}

// --- ops ---

type execArgs struct {
	Cmd  string            `json:"cmd"`
	Args []string          `json:"args"`
	Cwd  string            `json:"cwd"`
	Env  map[string]string `json:"env"`
}

type execResp struct {
	Stdout   string `json:"stdout"` // base64
	Stderr   string `json:"stderr"` // base64
	ExitCode int    `json:"exitCode"`
}

func doExec(conn net.Conn, args []byte) {
	var a execArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	cmd := exec.Command(a.Cmd, a.Args...)
	cmd.Dir = a.Cwd
	if a.Env != nil {
		cmd.Env = envSlice(a.Env)
	}
	var out, errb strings.Builder
	cmd.Stdout = &out
	cmd.Stderr = &errb
	code := exitCode(cmd.Run())
	writeJSON(conn, stOK, execResp{
		Stdout:   base64.StdEncoding.EncodeToString([]byte(out.String())),
		Stderr:   base64.StdEncoding.EncodeToString([]byte(errb.String())),
		ExitCode: code,
	})
}

func doSpawn(conn net.Conn, args []byte) {
	var a execArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	cmd := exec.Command(a.Cmd, a.Args...)
	cmd.Dir = a.Cwd
	setProcessGroup(cmd)
	if a.Env != nil {
		cmd.Env = envSlice(a.Env)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	if err := cmd.Start(); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	if err := writeResp(conn, stOK, nil); err != nil {
		_ = cmd.Process.Kill()
		return
	}

	var wmu sync.Mutex
	var writeFailed atomic.Bool
	frame := func(tag byte, data []byte) bool {
		wmu.Lock()
		defer wmu.Unlock()
		if writeFailed.Load() {
			return false
		}
		h := make([]byte, 5)
		h[0] = tag
		binary.BigEndian.PutUint32(h[1:5], uint32(len(data)))
		if _, err := conn.Write(h); err != nil {
			writeFailed.Store(true)
			_ = killProcessGroup(cmd.Process.Pid)
			return false
		}
		if len(data) > 0 {
			if _, err := conn.Write(data); err != nil {
				writeFailed.Store(true)
				_ = killProcessGroup(cmd.Process.Pid)
				return false
			}
		}
		return true
	}

	// stdin: connection -> process, until the client half-closes.
	go func() {
		_, _ = io.Copy(stdin, conn)
		_ = stdin.Close()
	}()

	var wg sync.WaitGroup
	wg.Add(2)
	pump := func(r io.Reader, tag byte) {
		defer wg.Done()
		buf := make([]byte, 32*1024)
		for {
			n, err := r.Read(buf)
			if n > 0 && !frame(tag, buf[:n]) {
				return
			}
			if err != nil {
				return
			}
		}
	}
	go pump(stdout, streamStdout)
	go pump(stderr, streamStderr)
	wg.Wait()

	code := exitCode(cmd.Wait())
	if !writeFailed.Load() {
		ec := make([]byte, 4)
		binary.BigEndian.PutUint32(ec, uint32(code))
		frame(streamExit, ec)
	}
}

type putArgs struct {
	Path string `json:"path"`
	Mode string `json:"mode"`
}

func doPut(conn net.Conn, args []byte) {
	var a putArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	mode := parseMode(a.Mode)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_, err = io.Copy(f, conn)
	_ = f.Close()
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_ = os.Chmod(p, mode)
	_ = writeResp(conn, stOK, nil)
}

type pathArgs struct {
	Path string `json:"path"`
}

func doGet(conn net.Conn, args []byte) {
	var a pathArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	f, err := os.Open(p)
	if err != nil {
		if os.IsNotExist(err) {
			_ = writeResp(conn, stMissing, nil)
			return
		}
		_ = writeResp(conn, stError, nil)
		return
	}
	defer f.Close()
	if err := writeResp(conn, stOK, nil); err != nil {
		return
	}
	_, _ = io.Copy(conn, f)
}

type statResp struct {
	Type  int   `json:"type"`
	Ctime int64 `json:"ctime"`
	Mtime int64 `json:"mtime"`
	Size  int64 `json:"size"`
}

func doStat(conn net.Conn, args []byte) {
	var a pathArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	fi, err := os.Stat(p)
	if err != nil {
		if os.IsNotExist(err) {
			_ = writeResp(conn, stMissing, nil)
			return
		}
		_ = writeResp(conn, stError, nil)
		return
	}
	writeJSON(conn, stOK, statResp{
		Type:  fileType(fi.Mode()),
		Ctime: fi.ModTime().UnixMilli(),
		Mtime: fi.ModTime().UnixMilli(),
		Size:  fi.Size(),
	})
}

type dirEntry struct {
	Type int    `json:"type"`
	Name string `json:"name"`
}

func doReaddir(conn net.Conn, args []byte) {
	var a pathArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	entries, err := os.ReadDir(p)
	if err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	out := make([]dirEntry, 0, len(entries))
	for _, e := range entries {
		t := 1
		if e.IsDir() {
			t = 2
		}
		out = append(out, dirEntry{Type: t, Name: e.Name()})
	}
	writeJSON(conn, stOK, out)
}

func doMkdir(conn net.Conn, args []byte) {
	var a pathArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	if err := os.MkdirAll(p, 0755); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_ = writeResp(conn, stOK, nil)
}

type renameArgs struct {
	From string `json:"from"`
	To   string `json:"to"`
}

func doRename(conn net.Conn, args []byte) {
	var a renameArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	from := a.From
	to := a.To
	if err := os.Rename(from, to); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_ = writeResp(conn, stOK, nil)
}

func doRm(conn net.Conn, args []byte) {
	var a pathArgs
	if err := json.Unmarshal(args, &a); err != nil {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	if err := os.RemoveAll(p); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_ = writeResp(conn, stOK, nil)
}

type envResp struct {
	OSPlatform string            `json:"osPlatform"`
	OSRelease  string            `json:"osRelease"`
	Env        map[string]string `json:"env"`
}

func doEnv(conn net.Conn, _ []byte) {
	env := map[string]string{}
	for _, kv := range os.Environ() {
		if i := strings.IndexByte(kv, '='); i > 0 {
			env[kv[:i]] = kv[i+1:]
		}
	}
	writeJSON(conn, stOK, envResp{
		OSPlatform: runtime.GOOS,
		OSRelease:  unameRelease(),
		Env:        env,
	})
}

type killArgs struct {
	PID int `json:"pid"`
}

func doKill(conn net.Conn, args []byte) {
	var a killArgs
	if err := json.Unmarshal(args, &a); err != nil || a.PID <= 0 {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	if err := killProcessGroup(a.PID); err != nil {
		_ = writeResp(conn, stError, nil)
		return
	}
	_ = writeResp(conn, stOK, nil)
}

// metaFileJSON is the atomic single-file record the resolver reads to
// discover the transport's port, pid, and bearer token. Replaces the prior
// tunnel-port + tunnel-pid + tunnel-token triple. Written once at startup;
// the resolver reads it via a single `cat` (control shell) or waitForFile op.
type metaFileJSON struct {
	Port         int    `json:"port"`
	PID          int    `json:"pid"`
	Token        string `json:"token"` // hex-encoded shared secret
	ProtoVersion int    `json:"protoVersion"`
}

// writeMetaFile writes the port/pid/token JSON atomically (temp + rename) so
// a reader never sees a partial file. Mode 0600: the token is a secret.
func writeMetaFile(path string, port, pid int, bearer []byte) error {
	b, err := json.Marshal(metaFileJSON{
		Port:         port,
		PID:          pid,
		Token:        hex.EncodeToString(bearer),
		ProtoVersion: protoVersion,
	})
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// waitFileArgs: block until `path` exists and is non-empty, or `timeoutMs`
// elapses. The server polls the file locally (no round-trip over the wire),
// returning the file content on success or stMissing on timeout. Used by the
// resolver to wait for the REH server's ready-file without a poll loop of
// `cat` round-trips.
type waitFileArgs struct {
	Path      string `json:"path"`
	TimeoutMs int    `json:"timeoutMs"`
}

// maxWaitFileMs caps how long the server will hold a connection open for a
// single waitForFile call. The resolver passes its own deadline (60s for the
// server ready-file); this is a safety ceiling so a buggy client can't pin
// a goroutine forever.
const maxWaitFileMs = 120_000

func doWaitFile(conn net.Conn, args []byte) {
	var a waitFileArgs
	if err := json.Unmarshal(args, &a); err != nil || a.Path == "" {
		_ = writeResp(conn, stBadReq, nil)
		return
	}
	p := a.Path
	timeout := time.Duration(a.TimeoutMs) * time.Millisecond
	if timeout <= 0 || timeout > maxWaitFileMs*time.Millisecond {
		timeout = maxWaitFileMs * time.Millisecond
	}
	deadline := time.Now().Add(timeout)
	for {
		if b, err := os.ReadFile(p); err == nil && len(b) > 0 {
			_ = writeResp(conn, stOK, b)
			return
		}
		if time.Now().After(deadline) {
			_ = writeResp(conn, stMissing, nil)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func removeMetaFile() {
	if *metaFile != "" {
		_ = os.Remove(*metaFile)
	}
}

// --- helpers ---

func envSlice(m map[string]string) []string {
	// Merge onto inherited environment so PATH/HOME remain intact.
	base := os.Environ()
	out := make([]string, 0, len(base)+len(m))
	out = append(out, base...)
	for k, v := range m {
		out = append(out, k+"="+v)
	}
	return out
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		if ws, ok := ee.Sys().(syscall.WaitStatus); ok {
			return ws.ExitStatus()
		}
		return 1
	}
	return 1
}

func fileType(m os.FileMode) int {
	switch {
	case m.IsDir():
		return 2 // FileType.Directory
	case m&os.ModeSymlink != 0:
		return 64 // FileType.SymbolicLink
	case m.IsRegular():
		return 1 // FileType.File
	default:
		return 0
	}
}

func parseMode(s string) os.FileMode {
	if s == "" {
		return 0600
	}
	var m uint32
	if _, err := fmt.Sscanf(s, "%o", &m); err != nil || m == 0 {
		return 0600
	}
	return os.FileMode(m)
}

func unameRelease() string {
	b, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func touch() {
	actMu.Lock()
	lastAct = time.Now()
	actMu.Unlock()
}

func idleWatch() {
	for {
		time.Sleep(time.Second)
		if activeOps.Load() > 0 {
			continue
		}
		actMu.Lock()
		since := time.Since(lastAct)
		actMu.Unlock()
		if since > time.Duration(*idleMs)*time.Millisecond {
			logf("idle timeout, exiting")
			removeMetaFile()
			os.Exit(0)
		}
	}
}

func logf(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "[tunnel] "+format+"\n", a...)
}

func fatal(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "[tunnel] "+format+"\n", a...)
	os.Exit(1)
}
