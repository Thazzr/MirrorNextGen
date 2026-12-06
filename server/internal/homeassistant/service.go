package homeassistant

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"sync"
	"time"
)

// minInterval is the shortest wait between two fetches.
const minInterval = 10 * time.Second

// minLiveGap is the shortest time between two fetches that live events
// trigger; events in between collapse into one fetch of the latest state.
const minLiveGap = time.Second

// Options configure a Service.
type Options struct {
	// HTTPClient talks to Home Assistant; nil means a 5 s timeout client.
	HTTPClient *http.Client
	// Config returns the current settings.
	Config func() Config
	// Now defaults to time.Now.
	Now    func() time.Time
	Logger *slog.Logger
}

// Service polls Home Assistant and keeps the last result.
type Service struct {
	client *Client
	config func() Config
	now    func() time.Time
	log    *slog.Logger
	wake   chan struct{}
	// nudge asks for a fetch without dropping the last result (live events).
	nudge chan struct{}
	// liveApply tells the live connection that the settings changed.
	liveApply chan struct{}
	// Live connection timings; tests shorten them.
	liveBackoffMin, liveBackoffMax, liveFatalWait time.Duration
	liveHTTP                                      *http.Client
	// lastNudged is when the last event-triggered fetch started (Run only).
	lastNudged time.Time

	revBase string

	mu   sync.Mutex
	last Result
	// gen counts Apply calls: a fetch that started before one must not store
	// its outcome.
	gen uint64
	// Log state, so entries appear on changes only (cleared by Apply).
	reachKnown, reachable bool
	lastKind              Kind
	presenceKnown         bool
	lastAway              bool
	// Live connection log state, same idea as above.
	liveKnown, liveUp bool
	liveKind          string
	// revCount rises with every change of what the dashboard shows.
	revCount uint64
}

// New returns a Service.
func New(o Options) *Service {
	s := &Service{client: NewClient(o.HTTPClient), config: o.Config, now: o.Now, log: o.Logger,
		wake: make(chan struct{}, 1), nudge: make(chan struct{}, 1), liveApply: make(chan struct{}, 1),
		liveBackoffMin: time.Second, liveBackoffMax: time.Minute, liveFatalWait: 5 * time.Minute,
		revBase: newRevisionBase()}
	// Same rule as for REST: no redirects, so the token cannot reach another target. No overall timeout,
	// the connection lives for hours; the handshake has its own.
	s.liveHTTP = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if o.HTTPClient != nil {
		cp := *o.HTTPClient
		cp.Timeout = 0
		cp.CheckRedirect = s.liveHTTP.CheckRedirect
		s.liveHTTP = &cp
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.log == nil {
		s.log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return s
}

// Apply drops the state after a settings change and wakes the poller. It
// never blocks.
func (s *Service) Apply() {
	s.mu.Lock()
	s.last = Result{}
	s.gen++
	s.reachKnown, s.lastKind = false, ""
	s.presenceKnown = false
	s.liveKnown, s.liveKind = false, ""
	s.revCount++
	s.mu.Unlock()
	for _, c := range []chan struct{}{s.wake, s.liveApply} {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

func newRevisionBase() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		// Never expected; a time-based value still differs per start.
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}

// Revision is an opaque value that changes when what the dashboard shows
// changes: a random value per start plus a counter. It tells nothing about
// the content.
func (s *Service) Revision() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.revBase + "-" + strconv.FormatUint(s.revCount, 10)
}

// sameContent compares what the dashboard can show; timestamps do not count.
func sameContent(a, b Result) bool {
	if a.OK != b.OK || a.Away != b.Away || a.Version != b.Version {
		return false
	}
	if (a.Err == nil) != (b.Err == nil) || (a.Err != nil && (a.Err.Kind != b.Err.Kind || a.Err.Message != b.Err.Message)) {
		return false
	}
	return reflect.DeepEqual(a.Data, b.Data)
}

// Notify asks for a fetch soon without dropping the last result. Events
// that come close together lead to one fetch. It never blocks.
func (s *Service) Notify() {
	select {
	case s.nudge <- struct{}{}:
	default:
	}
}

// Last returns the result of the last fetch.
func (s *Service) Last() Result {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.last
}

// Away reports that the monitor may go off: the setting is on, Home
// Assistant is configured and the last current result says nobody is home.
func (s *Service) Away() bool {
	cfg := s.config()
	return cfg.DisplayOffWhenAway && cfg.Configured() && !Present(s.Last(), s.now())
}

// Test fetches once with cfg and changes no state.
func (s *Service) Test(ctx context.Context, cfg Config) (State, error) {
	return s.client.Fetch(ctx, cfg, s.now())
}

// Run polls until ctx ends; the caller owns the goroutine.
func (s *Service) Run(ctx context.Context) {
	liveCtx, stopLive := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); s.runLive(liveCtx) }()
	defer func() { stopLive(); wg.Wait() }()
	for {
		wait := s.poll(ctx)
		if ctx.Err() != nil {
			return
		}
		var timer *time.Timer
		var fire <-chan time.Time
		if wait > 0 {
			timer = time.NewTimer(wait)
			fire = timer.C
		}
		select {
		case <-ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case <-s.wake:
		case <-fire:
		case <-s.nudge:
			if !s.throttleNudge(ctx) {
				if timer != nil {
					timer.Stop()
				}
				return
			}
		}
		if timer != nil {
			timer.Stop()
		}
	}
}

// throttleNudge waits until the last event-triggered fetch is minLiveGap
// ago. Further events meanwhile are absorbed: the fetch that follows sees
// the latest state. It returns false when ctx ended.
func (s *Service) throttleNudge(ctx context.Context) bool {
	if d := minLiveGap - time.Since(s.lastNudged); d > 0 && !s.lastNudged.IsZero() {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-ctx.Done():
			return false
		case <-s.wake:
		case <-t.C:
		}
	}
	select {
	case <-s.nudge:
	default:
	}
	s.lastNudged = time.Now()
	return true
}

// poll does one pass and returns how long to wait for the next; 0 means
// until the next Apply (not configured).
func (s *Service) poll(ctx context.Context) time.Duration {
	s.mu.Lock()
	gen := s.gen
	s.mu.Unlock()
	cfg := s.config()
	if !cfg.Configured() {
		s.mu.Lock()
		if s.gen == gen {
			s.last = Result{}
			s.reachKnown, s.lastKind, s.presenceKnown = false, "", false
		}
		s.mu.Unlock()
		return 0
	}
	interval := max(time.Duration(cfg.RefreshSeconds)*time.Second, minInterval)
	st, err := s.client.Fetch(ctx, cfg, s.now())
	if ctx.Err() != nil {
		return 0
	}
	s.store(gen, cfg, interval, st, err)
	return interval
}

func (s *Service) store(gen uint64, cfg Config, interval time.Duration, st State, err error) {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.gen != gen {
		return
	}
	res := Result{FetchedAt: now, Interval: interval, Version: st.Version, Data: s.last.Data, DataAt: s.last.DataAt}
	if err != nil {
		var e *Error
		if !errors.As(err, &e) {
			e = &Error{Kind: KindInvalid, Message: MsgInvalid}
		}
		res.Err = e
		s.setLast(res)
		s.logFailure(cfg, e)
		return
	}
	res.OK, res.Away = true, st.Away
	data := st.Data
	res.Data, res.DataAt = &data, now
	s.setLast(res)
	s.logSuccess(cfg, st)
}

// setLast stores res and counts a change of content; the caller holds s.mu.
func (s *Service) setLast(res Result) {
	if !sameContent(s.last, res) {
		s.revCount++
	}
	s.last = res
}

// host is the only part of the address that may appear in a log line.
func host(cfg Config) string {
	u, err := url.Parse(cfg.URL)
	if err != nil {
		return ""
	}
	return u.Host
}

func (s *Service) logFailure(cfg Config, e *Error) {
	if s.reachKnown && !s.reachable && s.lastKind == e.Kind {
		return
	}
	s.reachKnown, s.reachable, s.lastKind = true, false, e.Kind
	s.log.Warn("home assistant not reachable", "host", host(cfg), "kind", string(e.Kind), "error", e.Error())
}

func (s *Service) logSuccess(cfg Config, st State) {
	if !s.reachKnown || !s.reachable {
		s.log.Info("home assistant reachable", "host", host(cfg))
	}
	s.reachKnown, s.reachable, s.lastKind = true, true, ""
	if st.Version != supportedVersion {
		return
	}
	if s.presenceKnown && s.lastAway == st.Away {
		return
	}
	s.presenceKnown, s.lastAway = true, st.Away
	msg := "home assistant: someone home"
	if st.Away {
		msg = "home assistant: nobody home"
	}
	s.log.Info(msg, "displayOffWhenAway", cfg.DisplayOffWhenAway)
}

// Cover fetches a picture with the current settings. The token stays in this
// package: callers only see the picture.
func (s *Service) Cover(ctx context.Context, path string) (CoverImage, error) {
	cfg := s.config()
	if !cfg.Configured() {
		return CoverImage{}, ErrCoverNotConfig
	}
	return s.client.Cover(ctx, cfg, path)
}
