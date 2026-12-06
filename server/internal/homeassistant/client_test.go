package homeassistant

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testToken = "s3cret-token-value"

var testNow = time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// haServer answers /api/states/sensor.spiegel with status and body and checks
// the request shape.
func haServer(t *testing.T, status int, body []byte) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/states/sensor.spiegel" || r.Method != http.MethodGet {
			t.Errorf("request %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
			t.Errorf("Authorization = %q", got)
		}
		if r.Header.Get("Accept") != "application/json" {
			t.Errorf("Accept = %q", r.Header.Get("Accept"))
		}
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func cfgFor(url string) Config {
	return Config{URL: url, Token: testToken, EntityID: "sensor.spiegel", RefreshSeconds: 30}
}

func assertNoLeak(t *testing.T, err error) {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("not an *Error: %T %v", err, err)
	}
	for _, s := range []string{err.Error(), e.Message} {
		if strings.Contains(s, testToken) || strings.Contains(s, "/api/states") {
			t.Errorf("%q leaks token or path", s)
		}
	}
}

func TestFetchOK(t *testing.T) {
	srv := haServer(t, 200, fixture(t, "state_ok.json"))
	st, err := NewClient(nil).Fetch(context.Background(), cfgFor(srv.URL), testNow)
	if err != nil {
		t.Fatal(err)
	}
	if st.Version != 1 || st.Away || len(st.Data.Hints) != 1 || st.Data.Dishwasher == nil || len(st.Data.Rooms) != 2 {
		t.Errorf("state = %+v", st)
	}
	if st.Data.Dishwasher.State != "running" || *st.Data.Dishwasher.Progress != 24 {
		t.Errorf("dishwasher = %+v", st.Data.Dishwasher)
	}
}

func TestFetchErrors(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		fixture string
		kind    Kind
		message string
	}{
		{"unauthorized", 401, "unauthorized.json", KindUnauthorized, MsgUnauthorized},
		{"forbidden", 403, "unauthorized.json", KindUnauthorized, MsgUnauthorized},
		{"not found", 404, "not_found.json", KindNotFound, "Home Assistant kennt den Sensor „sensor.spiegel“ nicht."},
		{"broken json", 200, "broken.json", KindInvalid, MsgInvalid},
		{"version 2", 200, "version2.json", KindInvalid, "Der Sensor liefert Version 2, der Spiegel versteht nur Version 1."},
		{"server error", 500, "not_found.json", KindUnreachable, "Home Assistant antwortet mit Status 500."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := haServer(t, tt.status, fixture(t, tt.fixture))
			_, err := NewClient(nil).Fetch(context.Background(), cfgFor(srv.URL), testNow)
			assertNoLeak(t, err)
			var e *Error
			errors.As(err, &e)
			if e.Kind != tt.kind || e.Message != tt.message {
				t.Errorf("got %q %q, want %q %q", e.Kind, e.Message, tt.kind, tt.message)
			}
		})
	}
}

func TestFetchDoesNotFollowRedirects(t *testing.T) {
	var hits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
	defer target.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL+"/api/states/sensor.spiegel", http.StatusFound)
	}))
	defer srv.Close()
	// A client that would follow redirects by default; NewClient must override.
	_, err := NewClient(&http.Client{Timeout: time.Second}).Fetch(context.Background(), cfgFor(srv.URL), testNow)
	assertNoLeak(t, err)
	var e *Error
	errors.As(err, &e)
	if e.Kind != KindUnreachable || e.Message != "Home Assistant antwortet mit Status 302." {
		t.Errorf("error = %+v", e)
	}
	if hits.Load() != 0 {
		t.Error("redirect target was contacted")
	}
}

func TestFetchUnreachable(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	url := "http://" + l.Addr().String()
	l.Close()
	_, err = NewClient(nil).Fetch(context.Background(), cfgFor(url), testNow)
	assertNoLeak(t, err)
	var e *Error
	errors.As(err, &e)
	if e.Kind != KindUnreachable || e.Message != MsgUnreachable {
		t.Errorf("error = %+v", e)
	}
}
