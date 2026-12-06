package homeassistant

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sync"
	"time"
)

// minInterval is the shortest wait between two fetches.
const minInterval = 10 * time.Second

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
}

// New returns a Service.
func New(o Options) *Service {
	s := &Service{client: NewClient(o.HTTPClient), config: o.Config, now: o.Now, log: o.Logger, wake: make(chan struct{}, 1)}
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
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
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
		}
		if timer != nil {
			timer.Stop()
		}
	}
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
		s.last = res
		s.logFailure(cfg, e)
		return
	}
	res.OK, res.Away = true, st.Away
	data := st.Data
	res.Data, res.DataAt = &data, now
	s.last = res
	s.logSuccess(cfg, st)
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
