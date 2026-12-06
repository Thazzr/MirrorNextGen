package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/thazzr/mirrornextgen/server/internal/settings"
)

const (
	musicSettingsPath = "/api/v1/settings/music"
	dashMusicPath     = "/api/v1/dashboard/music"
	musicCoverPrefix  = "/api/v1/dashboard/music/cover/"
)

var fakePNG = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte("p"), 64)...)

// musicEnv is a test environment whose API logger writes to logs.
func musicEnv(t *testing.T) (*testEnv, *syncBuffer) {
	t.Helper()
	logs := &syncBuffer{}
	e := newTestEnvWithSettingsDir(t, t.TempDir(), func(d *Deps) {
		d.Logger = slog.New(slog.NewTextHandler(logs, nil))
	})
	return e, logs
}

// startMusic configures Home Assistant, lets the poller fetch the music
// state and returns the session options.
func startMusic(t *testing.T, e *testEnv) opts {
	t.Helper()
	o := authed(t, e)
	e.ha.mode.Store(haModeMusic)
	e.runHA(t)
	if rec := e.do(http.MethodPut, haPath, e.goodHAUpdate(), o); rec.Code != http.StatusOK {
		t.Fatalf("HA PUT: %d %s", rec.Code, rec.Body)
	}
	e.waitHAFetch(t)
	return o
}

// noSecrets fails when s shows the token, the address or the picture path.
func noSecrets(t *testing.T, what, s string, e *testEnv) {
	t.Helper()
	for _, bad := range []string{fakeHAToken, e.ha.server.URL, "media_player_proxy", "token=", "abc123", "mzstatic", "evil.example", "bild"} {
		if strings.Contains(s, bad) {
			t.Errorf("%s contains %q: %s", what, bad, s)
		}
	}
}

func TestMusicSettingsNeedSessionAndCSRF(t *testing.T) {
	e := newTestEnv(t)
	c := e.setup(t)
	body := MusicSettings{MaxHeight: 800, PausedHideMinutes: 5}
	wantProblem(t, e.do(http.MethodGet, musicSettingsPath, nil, opts{}), http.StatusUnauthorized, "")
	wantProblem(t, e.do(http.MethodPut, musicSettingsPath, body, opts{}), http.StatusUnauthorized, "")
	wantProblem(t, e.do(http.MethodPut, musicSettingsPath, body, opts{cookie: c.cookie}), http.StatusForbidden, "")
	wantProblem(t, e.do(http.MethodPut, musicSettingsPath, body, opts{cookie: c.cookie, csrf: "wrong"}), http.StatusForbidden, "")
	got := decode[MusicSettings](t, e.do(http.MethodGet, musicSettingsPath, nil, opts{cookie: c.cookie}))
	if got != (MusicSettings{MaxHeight: 720, PausedHideMinutes: 15}) {
		t.Errorf("refused PUT changed the settings: %+v", got)
	}
}

func TestMusicSettingsDefaultsRoundTripAndErrors(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	if got := decode[MusicSettings](t, e.do(http.MethodGet, musicSettingsPath, nil, o)); got != (MusicSettings{MaxHeight: 720, PausedHideMinutes: 15}) {
		t.Errorf("defaults = %+v", got)
	}
	want := MusicSettings{MaxHeight: 2560, PausedHideMinutes: 0}
	rec := e.do(http.MethodPut, musicSettingsPath, want, o)
	if rec.Code != http.StatusOK || decode[MusicSettings](t, rec) != want {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	if got := decode[MusicSettings](t, e.do(http.MethodGet, musicSettingsPath, nil, o)); got != want {
		t.Errorf("GET after PUT = %+v", got)
	}
	tests := []struct {
		name  string
		body  MusicSettings
		field string
	}{
		{"maxHeight 319", MusicSettings{MaxHeight: 319, PausedHideMinutes: 15}, "maxHeight"},
		{"maxHeight 2561", MusicSettings{MaxHeight: 2561, PausedHideMinutes: 15}, "maxHeight"},
		{"hide -1", MusicSettings{MaxHeight: 720, PausedHideMinutes: -1}, "pausedHideMinutes"},
		{"hide 241", MusicSettings{MaxHeight: 720, PausedHideMinutes: 241}, "pausedHideMinutes"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := wantProblem(t, e.do(http.MethodPut, musicSettingsPath, tt.body, o), http.StatusBadRequest, "")
			if p.Errors == nil || (*p.Errors)[tt.field] == "" || len(*p.Errors) != 1 {
				t.Errorf("errors = %v", p.Errors)
			}
			if got := decode[MusicSettings](t, e.do(http.MethodGet, musicSettingsPath, nil, o)); got != want {
				t.Errorf("rejected PUT changed the settings: %+v", got)
			}
		})
	}
}

func TestLayoutAcceptsMusic(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	want := Layout{TopLeft: []string{"clock"}, TopRight: []string{}, Middle: []string{"music"}, BottomLeft: []string{}, BottomRight: []string{}}
	rec := e.do(http.MethodPut, layoutPath, want, o)
	if rec.Code != http.StatusOK || !reflect.DeepEqual(decode[Layout](t, rec), want) {
		t.Errorf("PUT: %d %s", rec.Code, rec.Body)
	}
}

func TestDashboardMusicNotConfigured(t *testing.T) {
	e := newTestEnv(t)
	rec := e.do(http.MethodGet, dashMusicPath, nil, opts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	got := decode[DashboardMusic](t, rec)
	if got.MaxHeight != 720 || got.RefreshSeconds != 30 || got.Error != nil || got.Items == nil || len(got.Items) != 0 {
		t.Errorf("got %+v", got)
	}
	if !strings.Contains(rec.Body.String(), `"items":[]`) {
		t.Errorf("items must be an empty array: %s", rec.Body)
	}
	if n := e.ha.calls.Load(); n != 0 {
		t.Errorf("%d upstream calls while not configured", n)
	}
}

func TestDashboardMusicDeliversVisibleItemsWithoutSecrets(t *testing.T) {
	e, logs := musicEnv(t)
	o := startMusic(t, e)
	if rec := e.do(http.MethodPut, musicSettingsPath, MusicSettings{MaxHeight: 1100, PausedHideMinutes: 15}, o); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	// Refresh interval follows the Home Assistant settings.
	up := e.goodHAUpdate()
	up.Token, up.RefreshSeconds = nil, 120
	if rec := e.do(http.MethodPut, haPath, up, o); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	e.waitHAFetch(t)

	// No cookie: public.
	rec := e.do(http.MethodGet, dashMusicPath, nil, opts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	noSecrets(t, "response", rec.Body.String(), e)
	got := decode[DashboardMusic](t, rec)
	if got.MaxHeight != 1100 || got.RefreshSeconds != 120 || got.Error != nil {
		t.Errorf("header = %+v", got)
	}
	// The playlist paused 30 minutes ago is hidden, the one paused 5 minutes ago stays.
	if len(got.Items) != 3 {
		t.Fatalf("items = %+v", got.Items)
	}
	first, live, paused := got.Items[0], got.Items[1], got.Items[2]
	if !reflect.DeepEqual(first.Rooms, []string{"Küche", "Bad"}) || first.Title != "Where There's A Will" ||
		deref(first.Artist) != "The Rolling Stones" || deref(first.Album) != "Foreign Tongues, Loose Lips" || deref(first.Source) != "AirMusic" ||
		first.State != Playing || first.Kind != Track {
		t.Errorf("first = %+v", first)
	}
	now := e.clock.now()
	if first.Duration == nil || *first.Duration != 288 || first.Position == nil || *first.Position != 65 ||
		first.Since == nil || !first.Since.Equal(now.Add(-10*time.Minute)) || first.PositionAt == nil || !first.PositionAt.Equal(now.Add(-time.Minute)) {
		t.Errorf("first times = %+v", first)
	}
	if !first.HasCover || first.CoverId == nil || len(*first.CoverId) != 64 {
		t.Errorf("first cover = %v %v", first.HasCover, first.CoverId)
	}
	if live.Kind != Live || live.Title != "" || live.State != Playing || live.Duration != nil || live.Position != nil || live.PositionAt != nil {
		t.Errorf("live = %+v", live)
	}
	if live.HasCover || live.CoverId != nil {
		t.Errorf("a foreign cover path must give no cover: %+v", live)
	}
	if paused.State != Paused || paused.Title != "Pause neu" || paused.HasCover || paused.CoverId != nil {
		t.Errorf("paused = %+v", paused)
	}
	if body := rec.Body.String(); strings.Contains(body, `"artist":null`) || strings.Contains(body, `"coverId":null`) {
		t.Errorf("empty optional fields must be absent: %s", body)
	}
	// The home widget's answer stays free of music data and of the path.
	ha := e.do(http.MethodGet, dashHAPath, nil, opts{})
	noSecrets(t, "home assistant response", ha.Body.String(), e)

	noSecrets(t, "api log", logs.String(), e)
	noSecrets(t, "service log", e.logs.String(), e)
}

func TestDashboardMusicReportsErrorWithEmptyList(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeUnauthorized)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	rec := e.do(http.MethodGet, dashMusicPath, nil, opts{})
	got := decode[DashboardMusic](t, rec)
	if got.Error == nil || *got.Error == "" || got.Items == nil || len(got.Items) != 0 {
		t.Errorf("got %+v", got)
	}
	noSecrets(t, "response", rec.Body.String(), e)
}

func TestDashboardMusicZeroMinutesHidesPaused(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeMusic)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	// Zero minutes hides both paused items, leaving two.
	e.do(http.MethodPut, musicSettingsPath, MusicSettings{MaxHeight: 720, PausedHideMinutes: 0}, o)
	got := decode[DashboardMusic](t, e.do(http.MethodGet, dashMusicPath, nil, opts{}))
	if len(got.Items) != 2 || got.Items[0].State != Playing || got.Items[1].State != Playing {
		t.Errorf("items = %+v", got.Items)
	}
}

func (e *testEnv) setCover(status int, ctype string, body []byte) {
	e.ha.mu.Lock()
	defer e.ha.mu.Unlock()
	e.ha.cover = fakeCover{status: status, contentType: ctype, body: body}
}

func coverIDOf(t *testing.T, e *testEnv) string {
	t.Helper()
	got := decode[DashboardMusic](t, e.do(http.MethodGet, dashMusicPath, nil, opts{}))
	if len(got.Items) == 0 || got.Items[0].CoverId == nil {
		t.Fatalf("no cover id: %+v", got.Items)
	}
	return *got.Items[0].CoverId
}

func TestMusicCoverServedWithHeadersAndCached(t *testing.T) {
	e, logs := musicEnv(t)
	startMusic(t, e)
	e.setCover(http.StatusOK, "image/png", fakePNG)
	id := coverIDOf(t, e)

	for range 2 {
		rec := e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{}) // public
		if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), fakePNG) {
			t.Fatalf("status %d, body %d bytes", rec.Code, rec.Body.Len())
		}
		h := rec.Header()
		if h.Get("Content-Type") != "image/png" || h.Get("Cache-Control") != "private, max-age=300" ||
			h.Get("Content-Security-Policy") != "default-src 'none'; style-src 'unsafe-inline'; sandbox" {
			t.Errorf("headers = %v", h)
		}
		if h.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("X-Content-Type-Options = %q", h.Get("X-Content-Type-Options"))
		}
	}
	if n := e.ha.coverCalls.Load(); n != 1 {
		t.Errorf("%d picture requests, want 1 (cached)", n)
	}
	e.ha.mu.Lock()
	q := append([]string(nil), e.ha.coverQueries...)
	e.ha.mu.Unlock()
	if len(q) != 1 || q[0] != "token=abc123&cache=https://is1-ssl.mzstatic.com/image/thumb/Music/x/{w}x{h}bb.{f}" {
		t.Errorf("upstream query = %v", q)
	}
	noSecrets(t, "api log", logs.String(), e)
}

func TestMusicCoverUnknownIDIsNotFoundAndNotLogged(t *testing.T) {
	e, logs := musicEnv(t)
	for _, id := range []string{strings.Repeat("0", 64), "x", "..%2fetc"} {
		wantProblem(t, e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{}), http.StatusNotFound, "")
	}
	e2, logs2 := musicEnv(t)
	startMusic(t, e2)
	wantProblem(t, e2.do(http.MethodGet, musicCoverPrefix+strings.Repeat("0", 64), nil, opts{}), http.StatusNotFound, "")
	if n := e2.ha.coverCalls.Load(); n != 0 {
		t.Errorf("%d picture requests for an unknown id", n)
	}
	for _, l := range []*syncBuffer{logs, logs2} {
		if strings.Contains(l.String(), "music cover") {
			t.Errorf("an unknown id was logged: %s", l.String())
		}
	}
}

func TestMusicCoverFailuresAreNotFoundAndLogWithoutSecrets(t *testing.T) {
	tests := []struct {
		name   string
		status int
		ctype  string
		body   []byte
	}{
		{"upstream 404", http.StatusNotFound, "", nil},
		{"not an image", http.StatusOK, "text/html", []byte("<html>")},
		{"too large", http.StatusOK, "image/png", bytes.Repeat([]byte("x"), 2<<20+1)},
		{"unsupported image type", http.StatusOK, "image/svg+xml", []byte("<svg/>")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e, logs := musicEnv(t)
			startMusic(t, e)
			e.setCover(tt.status, tt.ctype, tt.body)
			id := coverIDOf(t, e)
			rec := e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{})
			wantProblem(t, rec, http.StatusNotFound, "")
			noSecrets(t, "response", rec.Body.String(), e)
			if !strings.Contains(logs.String(), "music cover") {
				t.Errorf("nothing logged: %q", logs.String())
			}
			noSecrets(t, "api log", logs.String(), e)
			noSecrets(t, "service log", e.logs.String(), e)
			if tt.name == "unsupported image type" {
				return // loaded fine, so it is cached; only the type is refused
			}
			// A failure is not cached: a good picture is served right after.
			e.setCover(http.StatusOK, "image/jpeg", fakePNG)
			if rec := e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{}); rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" {
				t.Errorf("retry: %d %v", rec.Code, rec.Header())
			}
		})
	}
}

func TestMusicCoverGoneWhenNoLongerShown(t *testing.T) {
	e := newTestEnv(t)
	o := startMusic(t, e)
	e.setCover(http.StatusOK, "image/png", fakePNG)
	id := coverIDOf(t, e)
	if rec := e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{}); rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	// Hiding every playback (zero minutes would keep the playing one, so
	// fall back to an unconfigured module) makes the next poll forget the id.
	up := e.goodHAUpdate()
	up.Url, up.Token = "", nil
	if rec := e.do(http.MethodPut, haPath, up, o); rec.Code != http.StatusOK {
		t.Fatalf("HA PUT: %d %s", rec.Code, rec.Body)
	}
	e.do(http.MethodGet, dashMusicPath, nil, opts{})
	wantProblem(t, e.do(http.MethodGet, musicCoverPrefix+id, nil, opts{}), http.StatusNotFound, "")
}

func TestDashboardMusicIgnoresStaleDataWhenNotConfigured(t *testing.T) {
	var store *settings.Store
	e := newTestEnvWithSettingsDir(t, t.TempDir(), func(d *Deps) { store = d.Settings })
	startMusic(t, e)
	if got := decode[DashboardMusic](t, e.do(http.MethodGet, dashMusicPath, nil, opts{})); len(got.Items) == 0 {
		t.Fatal("setup: no items while configured")
	}
	// Clear the address behind the service's back: it still holds the last result.
	if _, errs, err := store.UpdateHomeAssistant(settings.HomeAssistantUpdate{URL: "", ClearToken: true, EntityID: "sensor.spiegel", RefreshSeconds: 30}); err != nil || errs != nil {
		t.Fatalf("errs = %v, err = %v", errs, err)
	}
	if e.haSvc.Last().Data == nil {
		t.Fatal("setup: the service dropped its data")
	}
	rec := e.do(http.MethodGet, dashMusicPath, nil, opts{})
	got := decode[DashboardMusic](t, rec)
	if got.Error != nil || got.Items == nil || len(got.Items) != 0 {
		t.Errorf("got %+v", got)
	}
}

func TestDashboardMusicOmitsEmptyFieldsAndKeepsRoomsArray(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeMusicSparse)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	rec := e.do(http.MethodGet, dashMusicPath, nil, opts{})
	body := rec.Body.String()
	for _, f := range []string{`"artist"`, `"album"`, `"source"`, `"coverId"`, `"duration"`, `"position"`} {
		if strings.Contains(body, f) {
			t.Errorf("empty field %s is present: %s", f, body)
		}
	}
	if !strings.Contains(body, `"rooms":[]`) || strings.Contains(body, `"rooms":null`) || !strings.Contains(body, `"title":"T"`) {
		t.Errorf("body = %s", body)
	}
}
