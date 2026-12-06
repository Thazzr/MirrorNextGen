package homeassistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeHA is a Home Assistant that speaks the little of the WebSocket API the
// mirror uses and answers the REST state call, counting both.
type fakeHA struct {
	t   *testing.T
	srv *httptest.Server

	authResult string // "auth_ok" or "auth_invalid"
	subOK      bool
	dropEarly  bool // close right after the upgrade
	bigAfterOK bool // send 2 MB after the subscription
	hello      bool // open with a message that is not auth_required
	// afterSub runs once the subscription is confirmed, before events are relayed.
	afterSub func(ctx context.Context, c *websocket.Conn)

	events chan struct{}

	restHits atomic.Int32
	conns    atomic.Int32
	closed   atomic.Int32

	mu     sync.Mutex
	rest   []byte
	msgs   []map[string]any // what the mirror sent, in order
	hosts  []string
	tokens []string // Authorization headers seen on the handshake
}

func newFakeHA(t *testing.T) *fakeHA {
	t.Helper()
	f := &fakeHA{t: t, authResult: "auth_ok", subOK: true, events: make(chan struct{}, 100), rest: fixture(t, "state_ok.json")}
	f.srv = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeHA) setRest(b []byte) {
	f.mu.Lock()
	f.rest = b
	f.mu.Unlock()
}

func (f *fakeHA) sent() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.msgs...)
}

func (f *fakeHA) handle(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/api/states/sensor.spiegel":
		f.restHits.Add(1)
		f.mu.Lock()
		b := f.rest
		f.mu.Unlock()
		_, _ = w.Write(b)
	case "/api/websocket":
		f.ws(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeHA) record(m map[string]any) {
	f.mu.Lock()
	f.msgs = append(f.msgs, m)
	f.mu.Unlock()
}

func (f *fakeHA) readMsg(ctx context.Context, c *websocket.Conn) (map[string]any, error) {
	_, b, err := c.Read(ctx)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	f.record(m)
	return m, nil
}

func (f *fakeHA) write(ctx context.Context, c *websocket.Conn, s string) error {
	return c.Write(ctx, websocket.MessageText, []byte(s))
}

func (f *fakeHA) ws(w http.ResponseWriter, r *http.Request) {
	f.conns.Add(1)
	defer f.closed.Add(1)
	f.mu.Lock()
	f.hosts = append(f.hosts, r.Host)
	f.tokens = append(f.tokens, r.Header.Get("Authorization"))
	f.mu.Unlock()
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	if f.dropEarly {
		return
	}
	ctx := r.Context()
	if f.hello {
		_ = f.write(ctx, c, `{"type":"hello"}`)
		_, _ = f.readMsg(ctx, c) // until the mirror hangs up
		return
	}
	_ = f.write(ctx, c, `{"type":"auth_required","ha_version":"2026.12.0"}`)
	if _, err := f.readMsg(ctx, c); err != nil {
		return
	}
	_ = f.write(ctx, c, `{"type":"`+f.authResult+`"}`)
	if f.authResult != "auth_ok" {
		_, _ = f.readMsg(ctx, c) // until the mirror hangs up
		return
	}
	if _, err := f.readMsg(ctx, c); err != nil {
		return
	}
	if f.subOK {
		_ = f.write(ctx, c, `{"id":1,"type":"result","success":true,"result":null}`)
	} else {
		_ = f.write(ctx, c, `{"id":1,"type":"result","success":false,"error":{"code":"unauthorized","message":"nope"}}`)
	}
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		for {
			if _, err := f.readMsg(ctx, c); err != nil {
				return
			}
		}
	}()
	if f.bigAfterOK && f.subOK {
		_ = c.Write(ctx, websocket.MessageText, bytes.Repeat([]byte("x"), 2<<20))
	}
	if f.afterSub != nil {
		f.afterSub(ctx, c)
	}
	for {
		select {
		case <-f.events:
			// Content is irrelevant to the mirror; a nonsense payload proves it is not read.
			if f.write(ctx, c, `{"id":1,"type":"event","event":{"a":{"sensor.spiegel":{"s":"ignored"}}}}`) != nil {
				return
			}
		case <-readerDone:
			return
		case <-ctx.Done():
			return
		}
	}
}

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

type liveEnv struct {
	f      *fakeHA
	s      *Service
	sw     *swappable
	log    *syncBuf
	cancel context.CancelFunc
	done   chan struct{}
}

// startLive runs a Service against f with a 300 s polling interval, so every
// fetch beyond the first has a reason other than the timer.
func startLive(t *testing.T, f *fakeHA) *liveEnv {
	t.Helper()
	return startLiveWith(t, f, nil)
}

// startLiveWith lets mod change the Service before Run starts.
func startLiveWith(t *testing.T, f *fakeHA, mod func(*Service)) *liveEnv {
	t.Helper()
	cfg := cfgFor(f.srv.URL)
	cfg.RefreshSeconds = 300
	buf := &syncBuf{}
	s, sw := newTestService(cfg, slog.New(slog.NewTextHandler(buf, nil)))
	s.liveBackoffMin, s.liveBackoffMax = 20*time.Millisecond, 100*time.Millisecond
	if mod != nil {
		mod(s)
	}
	ctx, cancel := context.WithCancel(context.Background())
	e := &liveEnv{f: f, s: s, sw: sw, log: buf, cancel: cancel, done: make(chan struct{})}
	go func() { s.Run(ctx); close(e.done) }()
	t.Cleanup(e.stop)
	return e
}

func (e *liveEnv) stop() {
	e.cancel()
	select {
	case <-e.done:
	case <-time.After(3 * time.Second):
		e.f.t.Error("Run did not return after ctx ended")
	}
}

func TestLiveHandshakeSendsOnlyAuthAndSubscribe(t *testing.T) {
	f := newFakeHA(t)
	e := startLive(t, f)
	waitFor(t, func() bool { return len(f.sent()) >= 2 })
	f.events <- struct{}{}
	waitFor(t, func() bool { return f.restHits.Load() >= 2 })
	e.stop()

	msgs := f.sent()
	if msgs[0]["type"] != "auth" || msgs[0]["access_token"] != testToken {
		t.Errorf("first message = %v", msgs[0])
	}
	if msgs[1]["type"] != "subscribe_entities" || msgs[1]["id"] != float64(1) {
		t.Errorf("second message = %v", msgs[1])
	}
	ids, _ := msgs[1]["entity_ids"].([]any)
	if len(ids) != 1 || ids[0] != "sensor.spiegel" {
		t.Errorf("entity_ids = %v", msgs[1]["entity_ids"])
	}
	for i, m := range msgs {
		if i > 1 {
			t.Errorf("unexpected message %d: %v", i, m)
		}
		if i > 0 {
			raw, _ := json.Marshal(m)
			if strings.Contains(string(raw), testToken) {
				t.Errorf("token in message %d", i)
			}
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.hosts) == 0 || f.hosts[0] != strings.TrimPrefix(f.srv.URL, "http://") {
		t.Errorf("handshake hosts = %v", f.hosts)
	}
	for _, h := range f.tokens {
		if strings.Contains(h, testToken) {
			t.Errorf("token in handshake header %q", h)
		}
	}
}

func TestLiveEventTriggersFetchDespiteLongInterval(t *testing.T) {
	f := newFakeHA(t)
	e := startLive(t, f)
	waitFor(t, func() bool { return e.s.Last().OK && f.conns.Load() == 1 && len(f.sent()) >= 2 })
	waitFor(t, func() bool { return e.s.Last().Data != nil })
	before := f.restHits.Load()
	f.setRest([]byte(strings.Replace(string(fixture(t, "state_ok.json")), "Toner Schwarz 0 %", "Toner Schwarz 5 %", 1)))
	f.events <- struct{}{}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if d := e.s.Last().Data; d != nil && len(d.Hints) > 0 && strings.Contains(d.Hints[0].Text, "5 %") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	d := e.s.Last().Data
	if d == nil || len(d.Hints) == 0 || !strings.Contains(d.Hints[0].Text, "5 %") {
		t.Fatalf("new data did not arrive within 2 s: %+v", d)
	}
	if f.restHits.Load() <= before {
		t.Error("no REST fetch after the event")
	}
	if !strings.Contains(e.log.String(), "home assistant live updates connected") {
		t.Errorf("log lacks the connected entry: %s", e.log.String())
	}
}

func TestLiveEventBurstCollapsesToTwoFetches(t *testing.T) {
	f := newFakeHA(t)
	e := startLive(t, f)
	waitFor(t, func() bool { return e.s.Last().OK && len(f.sent()) >= 2 })
	time.Sleep(50 * time.Millisecond)
	before := f.restHits.Load()
	f.setRest([]byte(strings.Replace(string(fixture(t, "state_ok.json")), "Toner Schwarz 0 %", "Toner Schwarz 9 %", 1)))
	for range 10 {
		f.events <- struct{}{}
		time.Sleep(10 * time.Millisecond)
	}
	// The second fetch is held back by up to one second; the latest state must arrive.
	waitFor(t, func() bool {
		d := e.s.Last().Data
		return d != nil && len(d.Hints) > 0 && strings.Contains(d.Hints[0].Text, "9 %")
	})
	time.Sleep(1300 * time.Millisecond)
	if got := f.restHits.Load() - before; got < 1 || got > 2 {
		t.Errorf("fetches for 10 events = %d, want at most 2", got)
	}
}

func TestLiveAuthInvalidStopsQuickRetries(t *testing.T) {
	f := newFakeHA(t)
	f.authResult = "auth_invalid"
	e := startLive(t, f)
	waitFor(t, func() bool { return strings.Contains(e.log.String(), "kind=unauthorized") })
	time.Sleep(400 * time.Millisecond) // many backoff periods
	if got := f.conns.Load(); got != 1 {
		t.Errorf("connections = %d, want 1", got)
	}
	for _, m := range f.sent() {
		if m["type"] == "subscribe_entities" {
			t.Error("subscribed after auth_invalid")
		}
	}
	if strings.Contains(e.log.String(), testToken) || strings.Count(e.log.String(), "live updates unavailable") != 1 {
		t.Errorf("log = %s", e.log.String())
	}
	// The REST poll is unaffected.
	waitFor(t, func() bool { return e.s.Last().OK })
}

func TestLiveSubscribeFailureIsUnsupportedAndRESTContinues(t *testing.T) {
	f := newFakeHA(t)
	f.subOK = false
	e := startLive(t, f)
	waitFor(t, func() bool { return strings.Contains(e.log.String(), "kind=unsupported") })
	time.Sleep(300 * time.Millisecond)
	if f.conns.Load() != 1 {
		t.Errorf("connections = %d, want 1", f.conns.Load())
	}
	waitFor(t, func() bool { return e.s.Last().OK })
	// A wake-up (as Apply sends it) still fetches over REST.
	before := f.restHits.Load()
	e.s.wake <- struct{}{}
	waitFor(t, func() bool { return f.restHits.Load() > before })
}

func TestLiveRedirectIsNeverFollowed(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/websocket" {
			targetHits.Add(1)
		}
	}))
	defer target.Close()
	var redirected atomic.Int32
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/websocket" {
			redirected.Add(1)
			http.Redirect(w, r, target.URL+"/api/websocket", http.StatusFound)
			return
		}
		_, _ = w.Write(fixture(t, "state_ok.json"))
	}))
	defer src.Close()
	cfg := cfgFor(src.URL)
	buf := &syncBuf{}
	s, _ := newTestService(cfg, slog.New(slog.NewTextHandler(buf, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	kind, subscribed := s.liveSession(ctx, cfg)
	if kind != liveUnreachable || subscribed {
		t.Errorf("kind %q subscribed %v", kind, subscribed)
	}
	if redirected.Load() != 1 || targetHits.Load() != 0 {
		t.Errorf("redirected %d, target hits %d", redirected.Load(), targetHits.Load())
	}
}

func TestLiveOversizedMessageEndsConnectionAndReconnects(t *testing.T) {
	f := newFakeHA(t)
	f.bigAfterOK = true
	e := startLive(t, f)
	waitFor(t, func() bool { return f.conns.Load() >= 2 })
	if !strings.Contains(e.log.String(), "kind=closed") {
		t.Errorf("log lacks the closed entry: %s", e.log.String())
	}
}

func TestLiveDropReconnectsAndLogsRepeatedFailureOnce(t *testing.T) {
	f := newFakeHA(t)
	f.dropEarly = true
	e := startLive(t, f)
	waitFor(t, func() bool { return f.conns.Load() >= 3 })
	if got := strings.Count(e.log.String(), "live updates unavailable"); got != 1 {
		t.Errorf("log entries = %d, want 1: %s", got, e.log.String())
	}
	if strings.Contains(e.log.String(), testToken) || strings.Contains(e.log.String(), f.srv.URL) {
		t.Errorf("log leaks token or URL: %s", e.log.String())
	}
}

func TestLiveApplyReconnectsToNewTarget(t *testing.T) {
	a, b := newFakeHA(t), newFakeHA(t)
	e := startLive(t, a)
	waitFor(t, func() bool { return len(a.sent()) >= 2 })

	e.sw.mu.Lock()
	e.sw.cfg.URL, e.sw.cfg.Token = b.srv.URL, "other-token"
	e.sw.mu.Unlock()
	e.s.Apply()

	waitFor(t, func() bool { return a.closed.Load() == 1 && len(b.sent()) >= 2 })
	if got := b.sent()[0]["access_token"]; got != "other-token" {
		t.Errorf("new connection authenticated with %v", got)
	}
	if a.conns.Load() != 1 {
		t.Errorf("old host connections = %d", a.conns.Load())
	}
}

func TestLiveNotConfiguredOpensNoConnection(t *testing.T) {
	f := newFakeHA(t)
	buf := &syncBuf{}
	s, _ := newTestService(Config{URL: f.srv.URL}, slog.New(slog.NewTextHandler(buf, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	time.Sleep(200 * time.Millisecond)
	cancel()
	<-done
	if f.conns.Load() != 0 || f.restHits.Load() != 0 {
		t.Errorf("connections %d, REST hits %d", f.conns.Load(), f.restHits.Load())
	}
}

func TestRunReturnsWhenCtxEndsDuringLiveConnection(t *testing.T) {
	f := newFakeHA(t)
	e := startLive(t, f)
	waitFor(t, func() bool { return len(f.sent()) >= 2 })
	e.stop() // fails the test if Run hangs
	waitFor(t, func() bool { return f.closed.Load() == 1 })
}

func TestLiveURLIsDerivedFromSettingsOnly(t *testing.T) {
	tests := []struct{ in, want string }{
		{"http://ha.local:8123", "ws://ha.local:8123/api/websocket"},
		{"https://ha.example.org", "wss://ha.example.org/api/websocket"},
	}
	for _, tt := range tests {
		if got, err := liveURL(tt.in); err != nil || got != tt.want {
			t.Errorf("liveURL(%q) = %q, %v", tt.in, got, err)
		}
	}
	for _, bad := range []string{"ftp://h", "", "http://"} {
		if _, err := liveURL(bad); err == nil {
			t.Errorf("liveURL(%q) accepted", bad)
		}
	}
}

func TestLiveReadLimitAllowsLargeEventOnSameConnection(t *testing.T) {
	f := newFakeHA(t)
	big := make(chan struct{})
	f.afterSub = func(ctx context.Context, c *websocket.Conn) {
		select {
		case <-big:
		case <-ctx.Done():
			return
		}
		pad := strings.Repeat("x", 100<<10)
		_ = f.write(ctx, c, `{"id":1,"type":"event","event":{"pad":"`+pad+`"}}`)
	}
	e := startLive(t, f)
	waitFor(t, func() bool { return e.s.Last().OK && len(f.sent()) >= 2 })
	before := f.restHits.Load()
	big <- struct{}{}
	waitFor(t, func() bool { return f.restHits.Load() > before })
	before = f.restHits.Load()
	f.events <- struct{}{}
	waitFor(t, func() bool { return f.restHits.Load() > before })
	if f.conns.Load() != 1 {
		t.Errorf("connections = %d, want 1 (the large event must not end the connection)", f.conns.Load())
	}
}

func TestLiveRedirectIsNeverFollowedWithGivenHTTPClient(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHits.Add(1)
	}))
	defer target.Close()
	var redirected atomic.Int32
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		redirected.Add(1)
		http.Redirect(w, r, target.URL+"/api/websocket", http.StatusFound)
	}))
	defer src.Close()
	cfg := cfgFor(src.URL)
	// As in cmd/mirror: the client comes from outside.
	s := New(Options{HTTPClient: &http.Client{Timeout: 5 * time.Second}, Config: func() Config { return cfg }, Now: func() time.Time { return testNow }})
	kind, subscribed := s.liveSession(context.Background(), cfg)
	if kind != liveUnreachable || subscribed {
		t.Errorf("kind %q subscribed %v", kind, subscribed)
	}
	if redirected.Load() != 1 || targetHits.Load() != 0 {
		t.Errorf("redirected %d, target hits %d", redirected.Load(), targetHits.Load())
	}
}

func TestLiveSendsNothingBeforeAuthRequired(t *testing.T) {
	f := newFakeHA(t)
	f.hello = true
	e := startLive(t, f)
	waitFor(t, func() bool { return strings.Contains(e.log.String(), "kind=unreachable") && f.closed.Load() >= 1 })
	for _, m := range f.sent() {
		t.Errorf("mirror sent %v before auth_required", m)
	}
	if strings.Contains(e.log.String(), testToken) {
		t.Errorf("log leaks the token: %s", e.log.String())
	}
}

func TestLiveApplyReconnectsAtOnceWithoutFailureLog(t *testing.T) {
	a, b := newFakeHA(t), newFakeHA(t)
	e := startLiveWith(t, a, func(s *Service) { s.liveBackoffMin, s.liveBackoffMax = time.Hour, time.Hour })
	waitFor(t, func() bool { return len(a.sent()) >= 2 })

	e.sw.mu.Lock()
	e.sw.cfg.URL = b.srv.URL
	e.sw.mu.Unlock()
	e.s.Apply()

	// Well inside the 1 h backoff: the switch itself is no failure.
	waitFor(t, func() bool { return len(b.sent()) >= 2 })
	if strings.Contains(e.log.String(), "live updates unavailable") {
		t.Errorf("Apply logged a failure: %s", e.log.String())
	}
}

func TestLiveOnlyEventsOfOwnSubscriptionWakeThePoller(t *testing.T) {
	f := newFakeHA(t)
	var sent atomic.Bool
	f.afterSub = func(ctx context.Context, c *websocket.Conn) {
		_ = f.write(ctx, c, `{"id":99,"type":"event","event":{}}`)
		_ = f.write(ctx, c, `{"id":1,"type":"result","success":true}`)
		_ = f.write(ctx, c, `{"type":"pong"}`)
		sent.Store(true)
	}
	e := startLive(t, f)
	waitFor(t, func() bool { return e.s.Last().OK && sent.Load() })
	// The only fetch so far is the first poll; the interval is 300 s.
	time.Sleep(1500 * time.Millisecond)
	if got := f.restHits.Load(); got != 1 {
		t.Fatalf("foreign messages caused %d extra fetches", got-1)
	}
	before := f.restHits.Load()
	f.events <- struct{}{}
	waitFor(t, func() bool { return f.restHits.Load() > before })
}

func TestRunWaitsForLiveGoroutine(t *testing.T) {
	f := newFakeHA(t)
	var dialing, finished atomic.Bool
	e := startLiveWith(t, f, func(s *Service) {
		// A RoundTripper, not a dial hook: http.Transport dials in its own goroutine and
		// would let the handshake return before the dial finished.
		s.liveHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			dialing.Store(true)
			<-r.Context().Done()
			time.Sleep(200 * time.Millisecond)
			finished.Store(true)
			return nil, errors.New("handshake aborted")
		})}
	})
	waitFor(t, dialing.Load)
	e.cancel()
	select {
	case <-e.done:
	case <-time.After(3 * time.Second):
		t.Fatal("Run did not return")
	}
	if !finished.Load() {
		t.Error("Run returned while the live goroutine was still running")
	}
}

func TestRevisionFollowsErrorMessage(t *testing.T) {
	var status atomic.Int32
	status.Store(http.StatusInternalServerError)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(status.Load()))
	}))
	defer srv.Close()
	ctx := context.Background()
	s, _ := newTestService(cfgFor(srv.URL), nil)
	s.poll(ctx)
	first := s.Revision()
	if l := s.Last(); l.Err == nil || l.Err.Kind != KindUnreachable || l.Err.Message != MsgStatus(500) {
		t.Fatalf("last = %+v", l)
	}
	s.poll(ctx)
	if s.Revision() != first {
		t.Error("the same error twice changed the revision")
	}
	status.Store(http.StatusServiceUnavailable)
	s.poll(ctx)
	if l := s.Last(); l.Err == nil || l.Err.Kind != KindUnreachable || l.Err.Message != MsgStatus(503) {
		t.Fatalf("last = %+v", l)
	}
	if s.Revision() == first {
		t.Error("same kind but a different message kept the revision")
	}
}

func TestRevision(t *testing.T) {
	okBody := fixture(t, "state_ok.json")
	body := okBody
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(body) }))
	defer srv.Close()
	ctx := context.Background()
	s, _ := newTestService(cfgFor(srv.URL), nil)
	other, _ := newTestService(cfgFor(srv.URL), nil)
	if s.Revision() == other.Revision() {
		t.Error("two services share a revision")
	}
	start := s.Revision()
	s.poll(ctx)
	first := s.Revision()
	if first == start {
		t.Error("first result did not change the revision")
	}
	s.poll(ctx)
	if s.Revision() != first {
		t.Error("same content changed the revision")
	}
	body = []byte(strings.Replace(string(okBody), "Toner Schwarz 0 %", "Toner Schwarz 7 %", 1))
	s.poll(ctx)
	changed := s.Revision()
	if changed == first {
		t.Error("changed data kept the revision")
	}
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNotFound) })
	s.poll(ctx)
	failed := s.Revision()
	if failed == changed {
		t.Error("switch to an error kept the revision")
	}
	s.poll(ctx)
	if s.Revision() != failed {
		t.Error("the same error changed the revision")
	}
	s.Apply()
	if s.Revision() == failed {
		t.Error("Apply kept the revision")
	}
	for _, leak := range []string{testToken, "Toner", "sensor", "Wohnzimmer", "http"} {
		if strings.Contains(s.Revision(), leak) {
			t.Errorf("revision %q contains %q", s.Revision(), leak)
		}
	}
}
