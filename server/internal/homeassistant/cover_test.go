package homeassistant

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestValidCoverPath(t *testing.T) {
	tests := []struct {
		name string
		path string
		want bool
	}{
		{"real example", realCover, true},
		{"without query", "/api/media_player_proxy/media_player.kuche", true},
		{"foreign host", "https://evil.example/api/media_player_proxy/x", false},
		{"protocol relative", "//evil.example/api/media_player_proxy/x", false},
		{"dot dot", "/api/media_player_proxy/../states", false},
		{"encoded dot dot", "/api/media_player_proxy/%2e%2e/states", false},
		{"encoded dot dot upper", "/api/media_player_proxy/%2E%2E/states", false},
		{"encoded slash dot dot", "/api/media_player_proxy/a%2f..%2fstates", false},
		{"bad escape", "/api/media_player_proxy/%zz", false},
		{"other api", "/api/states/sensor.x", false},
		{"no leading slash", "api/media_player_proxy/x", false},
		{"backslash", `/api/media_player_proxy/a\b`, false},
		{"encoded backslash", "/api/media_player_proxy/a%5cb", false},
		{"fragment", "/api/media_player_proxy/x#y", false},
		{"space", "/api/media_player_proxy/a b", false},
		{"space in query", "/api/media_player_proxy/x?a=b c", false},
		{"newline", "/api/media_player_proxy/x\n", false},
		{"encoded nul", "/api/media_player_proxy/x%00", false},
		{"empty", "", false},
		{"too long", "/api/media_player_proxy/" + strings.Repeat("a", 2000), false},
		{"dot dot in query is fine", "/api/media_player_proxy/x?u=../a", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ValidCoverPath(tt.path); got != tt.want {
				t.Errorf("ValidCoverPath(%q) = %v", tt.path, got)
			}
		})
	}
}

var pngBytes = []byte("\x89PNG\r\n\x1a\n-fake-")

// coverServer answers every request with handler.
func coverServer(t *testing.T, h http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv
}

func TestClientCoverSuccess(t *testing.T) {
	var rawQuery, auth, path string
	srv := coverServer(t, func(w http.ResponseWriter, r *http.Request) {
		rawQuery, auth, path = r.URL.RawQuery, r.Header.Get("Authorization"), r.URL.Path
		w.Header().Set("Content-Type", "image/png; charset=binary")
		_, _ = w.Write(pngBytes)
	})
	img, err := NewClient(srv.Client()).Cover(context.Background(), cfgFor(srv.URL+"/"), realCover)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(img.Data, pngBytes) || img.ContentType != "image/png" {
		t.Errorf("img = %q %q", img.Data, img.ContentType)
	}
	wantQuery := "token=abc123&cache=https://is1-ssl.mzstatic.com/image/thumb/Music/x/{w}x{h}bb.{f}"
	if rawQuery != wantQuery {
		t.Errorf("query = %q", rawQuery)
	}
	if auth != "Bearer "+testToken || path != "/api/media_player_proxy/media_player.kuche_kuche" {
		t.Errorf("auth = %q, path = %q", auth, path)
	}
}

func TestClientCoverFailures(t *testing.T) {
	big := bytes.Repeat([]byte("x"), maxCover+1)
	exact := bytes.Repeat([]byte("x"), maxCover)
	tests := []struct {
		name    string
		handler http.HandlerFunc
		wantErr error
		wantMsg string
	}{
		{"html", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>"))
		}, ErrCoverNotImage, ""},
		{"no content type", func(w http.ResponseWriter, _ *http.Request) {
			w.Header()["Content-Type"] = nil
			_, _ = w.Write([]byte("x"))
		}, ErrCoverNotImage, ""},
		{"too large with length", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/jpeg")
			w.Header().Set("Content-Length", "2097153")
			_, _ = w.Write(big)
		}, ErrCoverTooLarge, ""},
		{"too large chunked", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/jpeg")
			w.(http.Flusher).Flush() // forces chunked encoding: no Content-Length
			_, _ = w.Write(big)
		}, ErrCoverTooLarge, ""},
		{"upstream 404", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) }, nil, "status 404"},
		{"upstream 401", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) }, nil, "status 401"},
		{"redirect not followed", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "http://127.0.0.1:1/elsewhere", http.StatusFound)
		}, nil, "status 302"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := coverServer(t, tt.handler)
			_, err := NewClient(srv.Client()).Cover(context.Background(), cfgFor(srv.URL), realCover)
			if err == nil {
				t.Fatal("no error")
			}
			if tt.wantErr != nil && !errors.Is(err, tt.wantErr) {
				t.Errorf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantMsg != "" && !strings.Contains(err.Error(), tt.wantMsg) {
				t.Errorf("err = %v, want %q", err, tt.wantMsg)
			}
			for _, secret := range []string{testToken, srv.URL, "127.0.0.1", "abc123", "media_player_proxy"} {
				if strings.Contains(err.Error(), secret) {
					t.Errorf("error leaks %q: %v", secret, err)
				}
			}
		})
	}

	t.Run("exactly the limit is fine", func(t *testing.T) {
		srv := coverServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(exact)
		})
		img, err := NewClient(srv.Client()).Cover(context.Background(), cfgFor(srv.URL), realCover)
		if err != nil || len(img.Data) != maxCover {
			t.Errorf("err = %v, len = %d", err, len(img.Data))
		}
	})
}

func TestClientCoverRejectsBadPathWithoutRequest(t *testing.T) {
	var calls atomic.Int32
	srv := coverServer(t, func(http.ResponseWriter, *http.Request) { calls.Add(1) })
	for _, p := range []string{"/api/states/sensor.spiegel", "//evil.example/api/media_player_proxy/x", "/api/media_player_proxy/../x"} {
		if _, err := NewClient(srv.Client()).Cover(context.Background(), cfgFor(srv.URL), p); !errors.Is(err, ErrCoverPath) {
			t.Errorf("%q: err = %v", p, err)
		}
	}
	if calls.Load() != 0 {
		t.Errorf("%d requests for invalid paths", calls.Load())
	}
}

func TestClientCoverUnreachableAndTimeoutLeakNothing(t *testing.T) {
	srv := coverServer(t, func(http.ResponseWriter, *http.Request) {})
	url := srv.URL
	srv.Close()
	_, err := NewClient(nil).Cover(context.Background(), cfgFor(url), realCover)
	if !errors.Is(err, ErrCoverRequest) || strings.Contains(err.Error(), "127.0.0.1") || strings.Contains(err.Error(), testToken) {
		t.Errorf("err = %v", err)
	}

	slow := coverServer(t, func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err = NewClient(slow.Client()).Cover(ctx, cfgFor(slow.URL), realCover)
	if !errors.Is(err, ErrCoverTimeout) {
		t.Errorf("err = %v", err)
	}
}

func TestServiceCover(t *testing.T) {
	srv := coverServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+testToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	})
	cfg := cfgFor(srv.URL)
	svc := New(Options{HTTPClient: srv.Client(), Config: func() Config { return cfg }})
	img, err := svc.Cover(context.Background(), realCover)
	if err != nil || !bytes.Equal(img.Data, pngBytes) {
		t.Fatalf("img = %v, err = %v", img, err)
	}
	cfg = Config{}
	if _, err := svc.Cover(context.Background(), realCover); !errors.Is(err, ErrCoverNotConfig) {
		t.Errorf("not configured: err = %v", err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// netTimeout is a transport timeout that is not context.DeadlineExceeded.
type netTimeout struct{}

func (netTimeout) Error() string   { return "i/o timeout" }
func (netTimeout) Timeout() bool   { return true }
func (netTimeout) Temporary() bool { return false }

func TestClientCoverTimeoutBranches(t *testing.T) {
	hang := func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }
	t.Run("own deadline with a client without timeout", func(t *testing.T) {
		old := coverTimeout
		coverTimeout = 50 * time.Millisecond
		t.Cleanup(func() { coverTimeout = old })
		srv := coverServer(t, hang)
		_, err := NewClient(&http.Client{}).Cover(context.Background(), cfgFor(srv.URL), realCover)
		if !errors.Is(err, ErrCoverTimeout) {
			t.Errorf("err = %v", err)
		}
	})
	t.Run("client timeout", func(t *testing.T) {
		srv := coverServer(t, hang)
		_, err := NewClient(&http.Client{Timeout: 50 * time.Millisecond}).Cover(context.Background(), cfgFor(srv.URL), realCover)
		if !errors.Is(err, ErrCoverTimeout) {
			t.Errorf("err = %v", err)
		}
	})
	t.Run("transport timeout error", func(t *testing.T) {
		c := NewClient(&http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, netTimeout{} })})
		_, err := c.Cover(context.Background(), cfgFor("http://ha.invalid:8123"), realCover)
		if !errors.Is(err, ErrCoverTimeout) {
			t.Errorf("err = %v", err)
		}
	})
}
