package music

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/thazzr/mirrornextgen/server/internal/homeassistant"
)

var now = time.Date(2026, 12, 6, 18, 0, 0, 0, time.UTC)

func playing(title string) homeassistant.Playback {
	return homeassistant.Playback{Title: title, State: homeassistant.PlayPlaying}
}

func paused(title string, since *time.Time) homeassistant.Playback {
	return homeassistant.Playback{Title: title, State: homeassistant.PlayPaused, Since: since}
}

func ago(d time.Duration) *time.Time { t := now.Add(-d); return &t }

func titles(items []homeassistant.Playback) []string {
	out := []string{}
	for _, it := range items {
		out = append(out, it.Title)
	}
	return out
}

func TestVisible(t *testing.T) {
	tests := []struct {
		name  string
		items []homeassistant.Playback
		hide  int
		want  []string
	}{
		{"nothing", nil, 15, []string{}},
		{"paused just under the limit stays", []homeassistant.Playback{paused("a", ago(14*time.Minute+59*time.Second))}, 15, []string{"a"}},
		{"paused exactly at the limit stays", []homeassistant.Playback{paused("a", ago(15*time.Minute))}, 15, []string{"a"}},
		{"paused just over the limit goes", []homeassistant.Playback{paused("a", ago(15*time.Minute+time.Second))}, 15, []string{}},
		{"zero hides all paused", []homeassistant.Playback{paused("a", ago(time.Second)), paused("b", nil), playing("c")}, 0, []string{"c"}},
		{"playing is never filtered", []homeassistant.Playback{{Title: "a", State: homeassistant.PlayPlaying, Since: ago(1000 * time.Hour)}}, 1, []string{"a"}},
		{"paused without since stays", []homeassistant.Playback{paused("a", nil)}, 15, []string{"a"}},
		{"paused with a start in the future stays", []homeassistant.Playback{paused("a", ago(-time.Hour))}, 15, []string{"a"}},
		{"at most four, order kept", []homeassistant.Playback{playing("e"), paused("d", ago(time.Minute)), playing("c"), playing("b"), playing("a")}, 15, []string{"e", "d", "c", "b"}},
		{"hidden ones do not use up a slot", []homeassistant.Playback{paused("x", ago(time.Hour)), playing("a"), playing("b"), playing("c"), playing("d"), playing("e")}, 15, []string{"a", "b", "c", "d"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := titles(Visible(tt.items, now, tt.hide)); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestCoverID(t *testing.T) {
	path := "/api/media_player_proxy/x?token=abc123"
	id := CoverID(path)
	if len(id) != 64 || strings.Contains(id, "abc123") || id != CoverID(path) || id == CoverID(path+"1") {
		t.Errorf("id = %q", id)
	}
	// SHA-256 of the empty string pins the algorithm.
	if got := CoverID(""); got != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" {
		t.Errorf("CoverID(\"\") = %s", got)
	}
}

func loaderCounting(calls *atomic.Int32, err error) Loader {
	return func(_ context.Context, path string) (homeassistant.CoverImage, error) {
		calls.Add(1)
		if err != nil {
			return homeassistant.CoverImage{}, err
		}
		return homeassistant.CoverImage{Data: []byte(path), ContentType: "image/png"}, nil
	}
}

func TestCacheUnknownID(t *testing.T) {
	var calls atomic.Int32
	c := NewCache(loaderCounting(&calls, nil))
	if _, err := c.Get(context.Background(), CoverID("/a")); !errors.Is(err, ErrNotFound) {
		t.Errorf("err = %v", err)
	}
	if calls.Load() != 0 {
		t.Error("loader called for an unknown id")
	}
}

func TestCacheLoadsOnceAndForgets(t *testing.T) {
	var calls atomic.Int32
	c := NewCache(loaderCounting(&calls, nil))
	ids := c.Register([]string{"/a", "/b"})
	if ids[0] != CoverID("/a") || ids[1] != CoverID("/b") {
		t.Fatalf("ids = %v", ids)
	}
	for range 2 {
		img, err := c.Get(context.Background(), ids[0])
		if err != nil || string(img.Data) != "/a" {
			t.Fatalf("img = %v, err = %v", img, err)
		}
	}
	if calls.Load() != 1 {
		t.Errorf("loader called %d times, want 1", calls.Load())
	}
	// A poll that still shows /a keeps the picture.
	c.Register([]string{"/a"})
	if _, err := c.Get(context.Background(), ids[0]); err != nil || calls.Load() != 1 {
		t.Errorf("kept picture: err = %v, calls = %d", err, calls.Load())
	}
	// A poll without /a drops it.
	c.Register([]string{"/b"})
	if _, err := c.Get(context.Background(), ids[0]); !errors.Is(err, ErrNotFound) {
		t.Errorf("err = %v", err)
	}
	c.mu.Lock()
	n := len(c.images)
	c.mu.Unlock()
	if n != 0 {
		t.Errorf("%d pictures kept", n)
	}
	// Returning later loads again.
	c.Register([]string{"/a"})
	if _, err := c.Get(context.Background(), ids[0]); err != nil || calls.Load() != 2 {
		t.Errorf("reload: err = %v, calls = %d", err, calls.Load())
	}
}

func TestCacheDoesNotCacheErrors(t *testing.T) {
	var calls atomic.Int32
	boom := errors.New("boom")
	c := NewCache(loaderCounting(&calls, boom))
	ids := c.Register([]string{"/a"})
	for range 2 {
		if _, err := c.Get(context.Background(), ids[0]); !errors.Is(err, boom) {
			t.Errorf("err = %v", err)
		}
	}
	if calls.Load() != 2 {
		t.Errorf("loader called %d times, want 2", calls.Load())
	}
}

func TestCacheDropsLoadThatFinishesAfterRegister(t *testing.T) {
	release := make(chan struct{})
	started := make(chan struct{})
	c := NewCache(func(_ context.Context, path string) (homeassistant.CoverImage, error) {
		close(started)
		<-release
		return homeassistant.CoverImage{Data: []byte(path)}, nil
	})
	ids := c.Register([]string{"/a"})
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = c.Get(context.Background(), ids[0])
	}()
	<-started
	c.Register(nil)
	close(release)
	<-done
	c.mu.Lock()
	n := len(c.images)
	c.mu.Unlock()
	if n != 0 {
		t.Errorf("a dropped id was cached")
	}
}
