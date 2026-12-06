package homeassistant

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type swappable struct {
	mu  sync.Mutex
	cfg Config
}

func (s *swappable) get() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

func newTestService(cfg Config, log *slog.Logger) (*Service, *swappable) {
	sw := &swappable{cfg: cfg}
	return New(Options{Config: sw.get, Now: func() time.Time { return testNow }, Logger: log}), sw
}

func TestAwayNeedsSettingConfiguredAndAbsence(t *testing.T) {
	awayResult := Result{OK: true, Version: 1, Away: true, FetchedAt: testNow, Interval: 30 * time.Second}
	tests := []struct {
		name string
		cfg  Config
		want bool
	}{
		{"all set", Config{URL: "http://h", Token: "t", DisplayOffWhenAway: true}, true},
		{"setting off", Config{URL: "http://h", Token: "t"}, false},
		{"no token", Config{URL: "http://h", DisplayOffWhenAway: true}, false},
		{"no url", Config{Token: "t", DisplayOffWhenAway: true}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _ := newTestService(tt.cfg, nil)
			s.last = awayResult
			if got := s.Away(); got != tt.want {
				t.Errorf("Away = %v, want %v", got, tt.want)
			}
		})
	}
	s, _ := newTestService(Config{URL: "http://h", Token: "t", DisplayOffWhenAway: true}, nil)
	if s.Away() {
		t.Error("Away without any result")
	}
}

func TestRunFetchesAndApplyTriggersImmediateRefetch(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The live connection attempt (no WebSocket here) is not a fetch.
		if r.URL.Path != "/api/states/sensor.spiegel" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		_, _ = w.Write(fixture(t, "state_ok.json"))
	}))
	defer srv.Close()
	s, _ := newTestService(cfgFor(srv.URL), nil)
	s.client = NewClient(srv.Client())
	// 30 s interval: a second request within the test can only come from Apply.
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()

	waitFor(t, func() bool { return s.Last().OK })
	if got := s.Last(); got.Interval != 30*time.Second || got.Data == nil || got.Version != 1 {
		t.Errorf("last = %+v", got)
	}
	if hits.Load() != 1 {
		t.Errorf("hits = %d", hits.Load())
	}
	s.Apply()
	waitFor(t, func() bool { return hits.Load() == 2 && s.Last().OK })
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not end with ctx")
	}
}

func TestApplyDiscardsStateAndNotConfiguredClears(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(fixture(t, "state_ok.json"))
	}))
	defer srv.Close()
	s, sw := newTestService(cfgFor(srv.URL), nil)
	s.poll(context.Background())
	if !s.Last().OK {
		t.Fatal("no result")
	}
	s.Apply()
	if !s.Last().FetchedAt.IsZero() {
		t.Error("Apply kept the state")
	}
	s.poll(context.Background())
	sw.mu.Lock()
	sw.cfg.Token = ""
	sw.mu.Unlock()
	if wait := s.poll(context.Background()); wait != 0 || !s.Last().FetchedAt.IsZero() {
		t.Errorf("unconfigured: wait %v, last %+v", wait, s.Last())
	}
}

func TestFetchRunningDuringApplyDoesNotStore(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		_, _ = w.Write(fixture(t, "state_ok.json"))
	}))
	defer srv.Close()
	s, _ := newTestService(cfgFor(srv.URL), nil)
	done := make(chan struct{})
	go func() { s.poll(context.Background()); close(done) }()
	<-started
	s.Apply()
	close(release)
	<-done
	if got := s.Last(); !got.FetchedAt.IsZero() || got.Data != nil {
		t.Errorf("stale fetch stored: %+v", got)
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("condition not met in time")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestLogOnlyOnChanges(t *testing.T) {
	var mu sync.Mutex
	status, body := 200, []byte(nil)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	defer srv.Close()
	set := func(st int, b []byte) { mu.Lock(); status, body = st, b; mu.Unlock() }
	home := fixture(t, "state_ok.json")
	away := []byte(strings.Replace(string(home), `"anwesend": true`, `"anwesend": false`, 1))

	var buf bytes.Buffer
	s, _ := newTestService(cfgFor(srv.URL), slog.New(slog.NewTextHandler(&buf, nil)))
	count := func(sub string) int { return strings.Count(buf.String(), sub) }
	poll := func() { s.poll(context.Background()) }

	set(200, home)
	poll()
	poll()
	if count("home assistant reachable") != 1 || count("someone home") != 1 || count("level=") != 2 {
		t.Fatalf("after two equal fetches:\n%s", buf.String())
	}
	set(200, away)
	poll()
	poll()
	if count("nobody home") != 1 || count("displayOffWhenAway=false") != 2 {
		t.Fatalf("after away:\n%s", buf.String())
	}
	set(401, []byte(`{}`))
	poll()
	poll()
	if count("home assistant not reachable") != 1 || !strings.Contains(buf.String(), "kind=unauthorized") {
		t.Fatalf("after failures:\n%s", buf.String())
	}
	set(404, []byte(`{}`))
	poll()
	if count("home assistant not reachable") != 2 || !strings.Contains(buf.String(), "kind=not_found") {
		t.Fatalf("after kind change:\n%s", buf.String())
	}
	set(200, away)
	poll()
	if count("home assistant reachable") != 2 || count("nobody home") != 1 {
		t.Fatalf("after recovery (same presence logs nothing):\n%s", buf.String())
	}
	s.Apply()
	poll()
	if count("home assistant reachable") != 3 || count("nobody home") != 2 {
		t.Fatalf("after Apply the next value counts as first:\n%s", buf.String())
	}
	for _, leak := range []string{testToken, "/api/states"} {
		if strings.Contains(buf.String(), leak) {
			t.Errorf("log contains %q:\n%s", leak, buf.String())
		}
	}
}

func TestTestFetchesOnceWithoutChangingState(t *testing.T) {
	srv := haServer(t, 200, fixture(t, "state_ok.json"))
	s, _ := newTestService(Config{}, nil)
	st, err := s.Test(context.Background(), cfgFor(srv.URL))
	if err != nil || st.Version != 1 {
		t.Fatalf("Test = %+v, %v", st, err)
	}
	if got := s.Last(); !got.FetchedAt.IsZero() {
		t.Errorf("Test changed the state: %+v", got)
	}
}

func TestOldDataSurvivesAFailedFetch(t *testing.T) {
	var mu sync.Mutex
	status := 200
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		st := status
		mu.Unlock()
		w.WriteHeader(st)
		if st == 200 {
			_, _ = w.Write(fixture(t, "state_ok.json"))
		}
	}))
	defer srv.Close()
	now := testNow
	s := New(Options{Config: func() Config { return cfgFor(srv.URL) }, Now: func() time.Time { return now }})

	s.poll(context.Background())
	okAt := now
	if !s.Last().OK {
		t.Fatal("first fetch failed")
	}

	mu.Lock()
	status = 500
	mu.Unlock()
	now = okAt.Add(time.Minute)
	s.poll(context.Background())
	last := s.Last()
	if last.OK || last.Data == nil || !last.DataAt.Equal(okAt) || last.Err == nil ||
		last.Err.Kind != KindUnreachable || last.Err.Message != MsgStatus(500) {
		t.Fatalf("last = %+v", last)
	}
	if v := ViewOf(last, now); v.Data == nil || v.Error != "" || !v.UpdatedAt.Equal(okAt) {
		t.Errorf("view within maxAge = %+v", v)
	}
	if v := ViewOf(last, okAt.Add(maxAge(last.Interval)+time.Second)); v.Data != nil || v.Error != MsgStatus(500) {
		t.Errorf("view after maxAge = %+v", v)
	}
}

func TestLogStateIsResetWhileNotConfigured(t *testing.T) {
	srv := haServer(t, 200, fixture(t, "state_ok.json"))
	var buf bytes.Buffer
	s, sw := newTestService(cfgFor(srv.URL), slog.New(slog.NewTextHandler(&buf, nil)))
	setCfg := func(c Config) { sw.mu.Lock(); sw.cfg = c; sw.mu.Unlock() }
	count := func(sub string) int { return strings.Count(buf.String(), sub) }

	s.poll(context.Background())
	setCfg(Config{})
	s.poll(context.Background())
	setCfg(cfgFor(srv.URL))
	s.poll(context.Background())
	if count("home assistant reachable") != 2 || count("home assistant: someone home") != 2 {
		t.Errorf("log after reconfiguring without Apply:\n%s", buf.String())
	}
}
