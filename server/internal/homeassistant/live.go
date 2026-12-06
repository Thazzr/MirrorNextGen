package homeassistant

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Live updates: the server subscribes to the sensor over Home Assistant's
// WebSocket API and treats every event only as a signal to fetch over REST.
// The content of an event is never read, so there is one parser and one data
// path. The mirror sends nothing but "auth" and "subscribe_entities" (plus
// WebSocket pings): no service calls, Home Assistant stays read-only.

const (
	liveReadLimit    = 1 << 20
	liveDialTimeout  = 10 * time.Second
	livePingInterval = 30 * time.Second
	livePingTimeout  = 10 * time.Second
	subscribeID      = 1
)

// Kinds of live failures (log only, never shown).
const (
	liveUnreachable  = "unreachable"
	liveUnauthorized = "unauthorized"
	liveUnsupported  = "unsupported"
	liveClosed       = "closed"
)

// liveURL derives the WebSocket address from the configured address only.
func liveURL(base string) (string, error) {
	u, err := url.Parse(base)
	if err != nil || u.Host == "" {
		return "", errors.New("bad address")
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	default:
		return "", errors.New("bad scheme")
	}
	u.Path, u.RawQuery, u.Fragment = "/api/websocket", "", ""
	return u.String(), nil
}

// liveMsg is the little of a message the mirror looks at.
type liveMsg struct {
	ID      int    `json:"id"`
	Type    string `json:"type"`
	Success *bool  `json:"success"`
}

// runLive keeps the live connection until ctx ends.
func (s *Service) runLive(ctx context.Context) {
	backoff := s.liveBackoffMin
	for {
		// Drain first, read the settings after: Apply stores them before it signals.
		select {
		case <-s.liveApply:
		default:
		}
		cfg := s.config()
		if !cfg.Configured() {
			select {
			case <-ctx.Done():
				return
			case <-s.liveApply:
			}
			continue
		}
		sessCtx, cancel := context.WithCancel(ctx)
		var applied bool
		var wg sync.WaitGroup
		stop := make(chan struct{})
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case <-s.liveApply:
				applied = true
				cancel()
			case <-stop:
			}
		}()
		kind, subscribed := s.liveSession(sessCtx, cfg)
		close(stop)
		wg.Wait()
		cancel()
		if ctx.Err() != nil {
			return
		}
		if applied {
			// New settings: connect again at once and log as if for the first time.
			s.mu.Lock()
			s.liveKnown = false
			s.mu.Unlock()
			backoff = s.liveBackoffMin
			continue
		}
		s.logLiveDown(cfg, kind)
		if subscribed {
			backoff = s.liveBackoffMin
		}
		wait := backoff
		backoff = min(backoff*2, s.liveBackoffMax)
		if kind == liveUnauthorized || kind == liveUnsupported {
			wait = s.liveFatalWait
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-s.liveApply:
			t.Stop()
			backoff = s.liveBackoffMin
		case <-t.C:
		}
	}
}

// liveSession runs one connection and returns why it ended and whether it
// got as far as a working subscription.
func (s *Service) liveSession(ctx context.Context, cfg Config) (kind string, subscribed bool) {
	target, err := liveURL(cfg.URL)
	if err != nil {
		return liveUnreachable, false
	}
	dctx, dcancel := context.WithTimeout(ctx, liveDialTimeout)
	conn, _, err := websocket.Dial(dctx, target, &websocket.DialOptions{HTTPClient: s.liveHTTP})
	dcancel()
	if err != nil {
		return liveUnreachable, false
	}
	defer conn.CloseNow()
	conn.SetReadLimit(liveReadLimit)

	hctx, hcancel := context.WithTimeout(ctx, liveDialTimeout)
	defer hcancel()
	// 1. auth_required -> auth (exactly once)
	m, err := readLive(hctx, conn)
	if err != nil || m.Type != "auth_required" {
		return liveUnreachable, false
	}
	if writeLive(hctx, conn, map[string]any{"type": "auth", "access_token": cfg.Token}) != nil {
		return liveUnreachable, false
	}
	// 2. auth_ok / auth_invalid
	m, err = readLive(hctx, conn)
	if err != nil {
		return liveUnreachable, false
	}
	switch m.Type {
	case "auth_ok":
	case "auth_invalid":
		return liveUnauthorized, false
	default:
		return liveUnreachable, false
	}
	// 3. subscribe_entities works for users without admin rights.
	if writeLive(hctx, conn, map[string]any{"id": subscribeID, "type": "subscribe_entities", "entity_ids": []string{cfg.EntityID}}) != nil {
		return liveUnreachable, false
	}
	for {
		m, err = readLive(hctx, conn)
		if err != nil {
			return liveUnreachable, false
		}
		if m.ID == subscribeID && m.Type == "result" {
			break
		}
	}
	if m.Success == nil || !*m.Success {
		return liveUnsupported, false
	}
	hcancel()
	s.logLiveUp(cfg)

	pctx, pcancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		t := time.NewTicker(livePingInterval)
		defer t.Stop()
		for {
			select {
			case <-pctx.Done():
				return
			case <-t.C:
				c, cancel := context.WithTimeout(pctx, livePingTimeout)
				err := conn.Ping(c)
				cancel()
				if err != nil && pctx.Err() == nil {
					conn.CloseNow()
					return
				}
			}
		}
	}()
	defer func() { pcancel(); wg.Wait() }()

	// 4. every event for the subscription wakes the poller.
	for {
		m, err = readLive(ctx, conn)
		if err != nil {
			return liveClosed, true
		}
		if m.ID == subscribeID && m.Type == "event" {
			s.Notify()
		}
	}
}

// readLive reads one text message; unreadable JSON counts as a message
// without a type.
func readLive(ctx context.Context, conn *websocket.Conn) (liveMsg, error) {
	_, b, err := conn.Read(ctx)
	if err != nil {
		return liveMsg{}, err
	}
	var m liveMsg
	_ = json.Unmarshal(b, &m)
	return m, nil
}

func writeLive(ctx context.Context, conn *websocket.Conn, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, b)
}

func (s *Service) logLiveUp(cfg Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.liveKnown || !s.liveUp {
		s.log.Info("home assistant live updates connected", "host", host(cfg))
	}
	s.liveKnown, s.liveUp, s.liveKind = true, true, ""
}

func (s *Service) logLiveDown(cfg Config, kind string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.liveKnown && !s.liveUp && s.liveKind == kind {
		return
	}
	s.liveKnown, s.liveUp, s.liveKind = true, false, kind
	s.log.Warn("home assistant live updates unavailable", "host", host(cfg), "kind", kind)
}
