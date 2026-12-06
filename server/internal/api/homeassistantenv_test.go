package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/thazzr/mirrornextgen/server/internal/homeassistant"
	"github.com/thazzr/mirrornextgen/server/internal/settings"
)

const fakeHAToken = "ha-SECRET-token-42"

// What a fakeHA answers.
const (
	haModeOK int32 = iota
	haModeAway
	haModeUnauthorized
	haModeNotFound
	haModeBroken
	haModeVersion2
	// haModeRich answers a state with every optional field set (see richState).
	haModeRich
)

// fakeHA is a fake Home Assistant that answers the sensor request according
// to its mode and only for its own bearer token.
type fakeHA struct {
	server *httptest.Server
	token  string
	now    func() time.Time
	mode   atomic.Int32
	calls  atomic.Int32
	mu     sync.Mutex
	paths  []string
}

func haFixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("../homeassistant/testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newFakeHA(t *testing.T) *fakeHA {
	t.Helper()
	f := &fakeHA{token: fakeHAToken}
	ok := haFixture(t, "state_ok.json")
	away := []byte(strings.Replace(string(ok), `"anwesend": true`, `"anwesend": false`, 1))
	if string(away) == string(ok) {
		t.Fatal("fixture has no presence flag to flip")
	}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.calls.Add(1)
		f.mu.Lock()
		f.paths = append(f.paths, r.URL.Path)
		f.mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+f.token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var status int
		var body []byte
		switch f.mode.Load() {
		case haModeAway:
			status, body = http.StatusOK, away
		case haModeUnauthorized:
			status = http.StatusUnauthorized
		case haModeNotFound:
			status = http.StatusNotFound
		case haModeBroken:
			status, body = http.StatusOK, haFixture(t, "broken.json")
		case haModeRich:
			status, body = http.StatusOK, richState(f.now())
		case haModeVersion2:
			status, body = http.StatusOK, haFixture(t, "version2.json")
		default:
			status, body = http.StatusOK, ok
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	t.Cleanup(f.server.Close)
	return f
}

// newTestHomeAssistant returns a service reading the store's settings.
func newTestHomeAssistant(t *testing.T, store *settings.Store, now func() time.Time) (*homeassistant.Service, *fakeHA) {
	t.Helper()
	f := newFakeHA(t)
	f.now = now
	svc := homeassistant.New(homeassistant.Options{
		HTTPClient: f.server.Client(),
		Config: func() homeassistant.Config {
			h := store.Get().HomeAssistant
			return homeassistant.Config{URL: h.URL, Token: h.Token, EntityID: h.EntityID, DisplayOffWhenAway: h.DisplayOffWhenAway, RefreshSeconds: h.RefreshSeconds}
		},
		Now: now,
	})
	return svc, f
}

// runHA starts the poller; the test's cleanup ends it and waits.
func (e *testEnv) runHA(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.haSvc.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
}

// waitHAFetch waits (with a deadline) until the poller has stored a result.
func (e *testEnv) waitHAFetch(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for e.haSvc.Last().FetchedAt.IsZero() {
		if time.Now().After(deadline) {
			t.Fatal("Home Assistant was not fetched in time")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// richState is a version-1 sensor state with three hints of different level
// and type (one unknown), rooms with every status, an oven that is on and a
// doorbell ring 10 minutes before now.
func richState(now time.Time) []byte {
	ring := now.Add(-10 * time.Minute).Format(time.RFC3339)
	return []byte(`{"entity_id":"sensor.spiegel","state":"3","attributes":{
		"version":1,"anwesend":true,
		"hinweise":[
			{"typ":"rauch","stufe":3,"text":"Rauchmelder Keller"},
			{"typ":"raumfuellung","stufe":2,"text":"Unbekannter Hinweis"},
			{"typ":"toner","stufe":1,"text":"Toner Schwarz 0 %"}],
		"kueche":{"backofen":{"zustand":"an","temperatur":180}},
		"klingel":"` + ring + `",
		"raeume":[
			{"name":"Bad","ist":20.0,"soll":22.0,"status":"fenster"},
			{"name":"Küche","ist":21.0,"soll":21.0,"status":"boost"},
			{"name":"Flur","ist":19.0,"soll":20.0,"status":"stoerung"},
			{"name":"Büro","ist":22.0,"soll":22.0,"status":null}]
	}}`)
}
