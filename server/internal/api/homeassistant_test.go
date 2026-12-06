package api

import (
	"encoding/json"
	"math"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	haPath     = "/api/v1/settings/homeassistant"
	haTestPath = "/api/v1/settings/homeassistant/test"
	dashHAPath = "/api/v1/dashboard/homeassistant"
)

func (e *testEnv) goodHAUpdate() HomeAssistantSettingsUpdate {
	return HomeAssistantSettingsUpdate{Url: e.ha.server.URL, Token: ptr(fakeHAToken), EntityId: "sensor.spiegel", DisplayOffWhenAway: false, RefreshSeconds: 30}
}

func TestHomeAssistantSettingsNeedSessionAndCSRF(t *testing.T) {
	e := newTestEnv(t)
	c := e.setup(t)
	body := e.goodHAUpdate()
	wantProblem(t, e.do(http.MethodGet, haPath, nil, opts{}), http.StatusUnauthorized, "")
	for _, path := range []string{haPath, haTestPath} {
		method := http.MethodPut
		if path == haTestPath {
			method = http.MethodPost
		}
		wantProblem(t, e.do(method, path, body, opts{}), http.StatusUnauthorized, "")
		wantProblem(t, e.do(method, path, body, opts{cookie: c.cookie}), http.StatusForbidden, "")
		wantProblem(t, e.do(method, path, body, opts{cookie: c.cookie, csrf: "wrong"}), http.StatusForbidden, "")
	}
	got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, opts{cookie: c.cookie}))
	if got.Url != "" || got.HasToken {
		t.Errorf("refused PUT changed the settings: %+v", got)
	}
	if n := e.ha.calls.Load(); n != 0 {
		t.Errorf("%d Home Assistant calls for refused requests", n)
	}
}

func TestHomeAssistantSettingsDefaultsAndSecretSemantics(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)

	if got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); got != (HomeAssistantSettings{EntityId: "sensor.spiegel", RefreshSeconds: 30, HotWaterMin: 20, HotWaterMax: 60}) {
		t.Errorf("defaults = %+v", got)
	}

	up := e.goodHAUpdate()
	up.DisplayOffWhenAway, up.RefreshSeconds, up.EntityId = true, 60, "sensor.haus"
	rec := e.do(http.MethodPut, haPath, up, o)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	want := HomeAssistantSettings{Url: e.ha.server.URL, HasToken: true, EntityId: "sensor.haus", DisplayOffWhenAway: true, RefreshSeconds: 60, HotWaterMin: 20, HotWaterMax: 60}
	if got := decode[HomeAssistantSettings](t, rec); got != want {
		t.Errorf("PUT answered %+v", got)
	}
	get := e.do(http.MethodGet, haPath, nil, o)
	if got := decode[HomeAssistantSettings](t, get); got != want {
		t.Errorf("GET answered %+v", got)
	}
	for name, body := range map[string]string{"PUT body": rec.Body.String(), "GET body": get.Body.String()} {
		if strings.Contains(body, fakeHAToken) || strings.Contains(body, `"token"`) {
			t.Errorf("%s leaks the token: %s", name, body)
		}
	}

	// Absent or empty token keeps it.
	for name, tok := range map[string]*string{"absent": nil, "empty": ptr("")} {
		up := e.goodHAUpdate()
		up.Token, up.RefreshSeconds = tok, 90
		if got := decode[HomeAssistantSettings](t, e.do(http.MethodPut, haPath, up, o)); !got.HasToken || got.RefreshSeconds != 90 {
			t.Errorf("%s token: %+v", name, got)
		}
	}
	// A new token together with clear is a field error and changes nothing.
	both := e.goodHAUpdate()
	both.ClearToken = ptr(true)
	p := wantProblem(t, e.do(http.MethodPut, haPath, both, o), http.StatusBadRequest, "")
	if p.Errors == nil || (*p.Errors)["token"] == "" {
		t.Errorf("conflict errors = %v", p.Errors)
	}
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); !got.HasToken {
		t.Error("the rejected conflict cleared the token")
	}
	// A new address without the token never inherits the stored one.
	moved := e.goodHAUpdate()
	moved.Url, moved.Token = "http://192.168.1.5:8123", nil
	p = wantProblem(t, e.do(http.MethodPut, haPath, moved, o), http.StatusBadRequest, "")
	if p.Errors == nil || (*p.Errors)["token"] == "" {
		t.Errorf("new address errors = %v", p.Errors)
	}
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); got.Url != e.ha.server.URL {
		t.Errorf("the rejected address change was stored: %+v", got)
	}
	// Clear deletes it.
	clr := e.goodHAUpdate()
	clr.Token, clr.ClearToken = nil, ptr(true)
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodPut, haPath, clr, o)); got.HasToken {
		t.Errorf("clear: %+v", got)
	}
}

func TestHomeAssistantSettingsFieldErrors(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	good := e.goodHAUpdate()
	if rec := e.do(http.MethodPut, haPath, good, o); rec.Code != http.StatusOK {
		t.Fatalf("setup PUT: %d", rec.Code)
	}
	tests := []struct {
		name   string
		mutate func(*HomeAssistantSettingsUpdate)
		field  string
	}{
		{"url with path", func(b *HomeAssistantSettingsUpdate) { b.Url, b.Token = e.ha.server.URL+"/api", ptr(fakeHAToken) }, "url"},
		{"url scheme", func(b *HomeAssistantSettingsUpdate) { b.Url, b.Token = "ftp://10.0.0.1", ptr(fakeHAToken) }, "url"},
		{"token with space", func(b *HomeAssistantSettingsUpdate) { b.Token = ptr("a b") }, "token"},
		{"entity", func(b *HomeAssistantSettingsUpdate) { b.EntityId = "light.kitchen" }, "entityId"},
		{"refresh 9", func(b *HomeAssistantSettingsUpdate) { b.RefreshSeconds = 9 }, "refreshSeconds"},
		{"refresh 301", func(b *HomeAssistantSettingsUpdate) { b.RefreshSeconds = 301 }, "refreshSeconds"},
		{"hot water min -1", func(b *HomeAssistantSettingsUpdate) { b.HotWaterMin = ptr(-1) }, "hotWaterMin"},
		{"hot water max 101", func(b *HomeAssistantSettingsUpdate) { b.HotWaterMax = ptr(101) }, "hotWaterMax"},
		{"hot water max too close", func(b *HomeAssistantSettingsUpdate) { b.HotWaterMin, b.HotWaterMax = ptr(40), ptr(44) }, "hotWaterMax"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := good
			body.Token = nil
			tt.mutate(&body)
			p := wantProblem(t, e.do(http.MethodPut, haPath, body, o), http.StatusBadRequest, "")
			if p.Errors == nil || (*p.Errors)[tt.field] == "" || len(*p.Errors) != 1 {
				t.Fatalf("errors = %v", p.Errors)
			}
			if got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); got.RefreshSeconds != 30 || got.EntityId != "sensor.spiegel" || got.Url != e.ha.server.URL {
				t.Errorf("state changed to %+v", got)
			}
		})
	}
}

func TestHomeAssistantHotWaterScaleSettings(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); got.HotWaterMin != 20 || got.HotWaterMax != 60 {
		t.Fatalf("defaults = %d/%d", got.HotWaterMin, got.HotWaterMax)
	}
	up := e.goodHAUpdate()
	up.HotWaterMin, up.HotWaterMax = ptr(30), ptr(50)
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodPut, haPath, up, o)); got.HotWaterMin != 30 || got.HotWaterMax != 50 {
		t.Fatalf("PUT answered %d/%d", got.HotWaterMin, got.HotWaterMax)
	}
	// A PUT without the fields keeps the stored scale.
	if got := decode[HomeAssistantSettings](t, e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)); got.HotWaterMin != 30 || got.HotWaterMax != 50 {
		t.Errorf("PUT without scale changed it to %d/%d", got.HotWaterMin, got.HotWaterMax)
	}
}

func TestDashboardHomeAssistantHotWaterLevel(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.runHA(t)
	up := e.goodHAUpdate()
	up.HotWaterMin, up.HotWaterMax = ptr(30), ptr(60)
	e.do(http.MethodPut, haPath, up, o)
	e.waitHAFetch(t)
	// Fixture temperature is 47 °C: (47 - 30) / 30.
	got := decode[DashboardHomeAssistant](t, e.do(http.MethodGet, dashHAPath, nil, opts{}))
	if got.HotWater == nil || got.HotWater.Level == nil || math.Abs(*got.HotWater.Level-17.0/30) > 1e-9 {
		t.Fatalf("hot water = %+v", got.HotWater)
	}
	// A new scale shows in the level (the poller may refetch meanwhile).
	up.HotWaterMin, up.HotWaterMax = ptr(37), ptr(57)
	if rec := e.do(http.MethodPut, haPath, up, o); rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		got = decode[DashboardHomeAssistant](t, e.do(http.MethodGet, dashHAPath, nil, opts{}))
		if got.HotWater != nil && got.HotWater.Level != nil && math.Abs(*got.HotWater.Level-0.5) < 1e-9 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("level after new scale = %+v", got.HotWater)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestDashboardHomeAssistantNoLevelWithoutTemperature(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeHotWaterNoTemperature)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	if body := rec.Body.String(); !strings.Contains(body, `"hotWater":{"ready":true}`) {
		t.Errorf("body = %s", body)
	}
}

func TestHomeAssistantTestOutcomes(t *testing.T) {
	tests := []struct {
		name    string
		mode    int32
		present bool
		ok      bool
		kind    HomeAssistantTestResultErrorKind
		message string
	}{
		{"present", haModeOK, true, true, "", "Verbunden – jemand ist zuhause."},
		{"away", haModeAway, false, true, "", "Verbunden – niemand ist zuhause."},
		{"unauthorized", haModeUnauthorized, false, false, "unauthorized", "Home Assistant lehnt das Token ab."},
		{"not found", haModeNotFound, false, false, "not_found", "Home Assistant kennt den Sensor „sensor.spiegel“ nicht."},
		{"broken", haModeBroken, false, false, "invalid", "Home Assistant liefert keine brauchbaren Daten."},
		{"version 2", haModeVersion2, false, false, "invalid", "Der Sensor liefert Version 2, der Spiegel versteht nur Version 1."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newTestEnv(t)
			o := authed(t, e)
			e.ha.mode.Store(tt.mode)
			rec := e.do(http.MethodPost, haTestPath, e.goodHAUpdate(), o)
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			got := decode[HomeAssistantTestResult](t, rec)
			if got.Ok != tt.ok || got.Message != tt.message {
				t.Fatalf("result = %+v", got)
			}
			if tt.ok {
				if got.Present == nil || *got.Present != tt.present || got.ErrorKind != nil {
					t.Errorf("result = %+v", got)
				}
			} else if got.ErrorKind == nil || *got.ErrorKind != tt.kind || got.Present != nil {
				t.Errorf("result = %+v", got)
			}
			if strings.Contains(rec.Body.String(), fakeHAToken) {
				t.Error("the answer carries the token")
			}
		})
	}
}

func TestHomeAssistantTestUnreachable(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	up := e.goodHAUpdate()
	e.ha.server.Close()
	rec := e.do(http.MethodPost, haTestPath, up, o)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	got := decode[HomeAssistantTestResult](t, rec)
	if got.Ok || got.ErrorKind == nil || *got.ErrorKind != "unreachable" || got.Message != "Home Assistant ist nicht erreichbar." {
		t.Errorf("result = %+v", got)
	}
	if strings.Contains(rec.Body.String(), fakeHAToken) || strings.Contains(rec.Body.String(), e.ha.server.URL) {
		t.Errorf("the answer leaks token or address: %s", rec.Body)
	}
}

func TestHomeAssistantTestNeedsAddressAndToken(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	tests := []struct {
		name   string
		mutate func(*HomeAssistantSettingsUpdate)
		want   map[string]string
	}{
		{"both missing", func(b *HomeAssistantSettingsUpdate) { b.Url, b.Token = "", nil }, map[string]string{"url": "Gib eine Adresse ein.", "token": "Gib ein Token ein."}},
		{"token missing", func(b *HomeAssistantSettingsUpdate) { b.Token = nil }, map[string]string{"token": "Gib ein Token ein."}},
		{"address missing", func(b *HomeAssistantSettingsUpdate) { b.Url = "" }, map[string]string{"url": "Gib eine Adresse ein."}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := e.goodHAUpdate()
			tt.mutate(&body)
			p := wantProblem(t, e.do(http.MethodPost, haTestPath, body, o), http.StatusBadRequest, "")
			if p.Errors == nil || !reflect.DeepEqual(*p.Errors, tt.want) {
				t.Errorf("errors = %v, want %v", p.Errors, tt.want)
			}
		})
	}
	// Field errors of the draft come through as well.
	bad := e.goodHAUpdate()
	bad.RefreshSeconds = 5
	p := wantProblem(t, e.do(http.MethodPost, haTestPath, bad, o), http.StatusBadRequest, "")
	if p.Errors == nil || (*p.Errors)["refreshSeconds"] == "" {
		t.Errorf("errors = %v", p.Errors)
	}
	if n := e.ha.calls.Load(); n != 0 {
		t.Errorf("%d Home Assistant calls for invalid tests", n)
	}
}

func TestHomeAssistantTestUsesSentValuesWithoutStoring(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	if rec := e.do(http.MethodPut, haPath, e.goodHAUpdate(), o); rec.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	before := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o))

	// Sent address, token and entity go to the other server, not the stored one.
	other := newFakeHA(t)
	other.token = "other-SECRET-token"
	body := HomeAssistantSettingsUpdate{Url: other.server.URL, Token: ptr("other-SECRET-token"), EntityId: "sensor.anderer", DisplayOffWhenAway: true, RefreshSeconds: 120}
	got := decode[HomeAssistantTestResult](t, e.do(http.MethodPost, haTestPath, body, o))
	// The other fake answers any path with its fixture, so the entity is checked below.
	if !got.Ok {
		t.Fatalf("result = %+v", got)
	}
	if other.calls.Load() != 1 || e.ha.calls.Load() != 0 {
		t.Errorf("calls: other %d, stored %d", other.calls.Load(), e.ha.calls.Load())
	}
	other.mu.Lock()
	if len(other.paths) != 1 || other.paths[0] != "/api/states/sensor.anderer" {
		t.Errorf("paths = %v", other.paths)
	}
	other.mu.Unlock()
	if after := decode[HomeAssistantSettings](t, e.do(http.MethodGet, haPath, nil, o)); after != before {
		t.Errorf("the test stored values: %+v -> %+v", before, after)
	}

	// A wrong sent token is used as sent (the stored one would pass).
	wrong := e.goodHAUpdate()
	wrong.Token = ptr("not-the-token")
	if r := decode[HomeAssistantTestResult](t, e.do(http.MethodPost, haTestPath, wrong, o)); r.Ok || r.ErrorKind == nil || *r.ErrorKind != "unauthorized" {
		t.Errorf("wrong token: %+v", r)
	}
	// An empty token with the stored address uses the stored token.
	for name, tok := range map[string]*string{"absent": nil, "empty": ptr("")} {
		same := e.goodHAUpdate()
		same.Token = tok
		if r := decode[HomeAssistantTestResult](t, e.do(http.MethodPost, haTestPath, same, o)); !r.Ok {
			t.Errorf("%s token: %+v", name, r)
		}
	}
	// A test never touches the poller's cache.
	if !e.haSvc.Last().FetchedAt.IsZero() {
		t.Error("the test changed the cached result")
	}
}

func TestDashboardHomeAssistantNotConfigured(t *testing.T) {
	e := newTestEnv(t)
	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	if got := rec.Body.String(); !strings.Contains(got, `"configured":false`) || !strings.Contains(got, `"hints":[]`) ||
		!strings.Contains(got, `"rooms":[]`) || strings.Contains(got, `"error"`) || strings.Contains(got, `"updatedAt"`) {
		t.Errorf("body = %s", got)
	}
	if n := e.ha.calls.Load(); n != 0 {
		t.Errorf("%d upstream calls while not configured", n)
	}
}

func TestDashboardHomeAssistantDeliversData(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)

	// No cookie: the dashboard is public.
	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	got := decode[DashboardHomeAssistant](t, rec)
	if !got.Configured || got.Error != nil || got.UpdatedAt == nil || !got.UpdatedAt.Equal(e.clock.now()) {
		t.Fatalf("state = %+v", got)
	}
	if want := []HomeAssistantHint{{Type: "toner", Level: 1, Text: "Toner Schwarz 0 %"}}; !reflect.DeepEqual(got.Hints, want) {
		t.Errorf("hints = %+v", got.Hints)
	}
	ends := time.Date(2026, 12, 6, 13, 27, 56, 0, time.UTC)
	if d := got.Dishwasher; d == nil || d.State != "running" || d.EndsAt == nil || !d.EndsAt.Equal(ends) || d.Progress == nil || *d.Progress != 24 {
		t.Errorf("dishwasher = %+v", got.Dishwasher)
	}
	if got.Oven != nil || got.DoorbellAt != nil {
		t.Errorf("oven %+v / doorbell %v should be absent", got.Oven, got.DoorbellAt)
	}
	f := func(v float64) *float64 { return &v }
	wantRooms := []HomeAssistantRoom{
		{Name: "Wohnzimmer", Current: f(23), Target: f(23)},
		{Name: "Hanna", Current: f(21.2), Target: f(18)},
	}
	if !reflect.DeepEqual(got.Rooms, wantRooms) {
		t.Errorf("rooms = %+v", got.Rooms)
	}
	if w := got.HotWater; w == nil || !w.Ready || w.Temperature == nil || *w.Temperature != 47 {
		t.Errorf("hot water = %+v", got.HotWater)
	}
	body := rec.Body.String()
	for _, secret := range []string{fakeHAToken, e.ha.server.URL, strings.TrimPrefix(e.ha.server.URL, "http://"), "/api/states", "attributes"} {
		if strings.Contains(body, secret) {
			t.Errorf("dashboard body leaks %q: %s", secret, body)
		}
	}
}

func TestDashboardHomeAssistantErrorTravelsInTheBody(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeUnauthorized)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, want 200 with the error in the body", rec.Code)
	}
	got := decode[DashboardHomeAssistant](t, rec)
	if !got.Configured || got.Error == nil || *got.Error != "Home Assistant lehnt das Token ab." || got.UpdatedAt != nil ||
		got.Hints == nil || got.Rooms == nil || len(got.Hints) != 0 || len(got.Rooms) != 0 {
		t.Errorf("state = %+v", got)
	}
	if !strings.Contains(rec.Body.String(), `"hints":[]`) || !strings.Contains(rec.Body.String(), `"rooms":[]`) {
		t.Errorf("lists are not empty arrays: %s", rec.Body)
	}
	for _, secret := range []string{fakeHAToken, e.ha.server.URL, "/api/states"} {
		if strings.Contains(rec.Body.String(), secret) {
			t.Errorf("error body leaks %q", secret)
		}
	}
}

func TestMonitorGoesOffWhileNobodyIsHome(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.runHA(t)
	e.ha.mode.Store(haModeAway)

	status := func() DisplayStatus {
		return decode[DisplayStatus](t, e.do(http.MethodGet, "/api/v1/display/status", nil, o))
	}
	kioskOn := func() bool { return decode[KioskState](t, e.do(http.MethodGet, kioskPath, nil, opts{})).PowerOn }

	// Setting off: absence changes nothing.
	up := e.goodHAUpdate()
	e.do(http.MethodPut, haPath, up, o)
	e.waitHAFetch(t)
	if st := status(); !st.PowerOn || st.Reason != "always" || !kioskOn() {
		t.Fatalf("setting off: %+v", st)
	}

	// Setting on and nobody home: off, for the admin and for the kiosk agent.
	up.DisplayOffWhenAway = true
	e.do(http.MethodPut, haPath, up, o)
	e.waitHAFetch(t)
	if st := status(); st.PowerOn || st.Reason != "absent" || kioskOn() {
		t.Fatalf("away: %+v", st)
	}

	// Switching the setting off wakes the monitor again.
	up.DisplayOffWhenAway = false
	e.do(http.MethodPut, haPath, up, o)
	e.waitHAFetch(t)
	if st := status(); !st.PowerOn || st.Reason != "always" || !kioskOn() {
		t.Fatalf("setting switched off: %+v", st)
	}

	// An unreachable Home Assistant never switches the monitor off.
	up.DisplayOffWhenAway = true
	e.ha.server.Close()
	e.do(http.MethodPut, haPath, up, o)
	e.waitHAFetch(t)
	if e.haSvc.Last().OK {
		t.Fatal("the fetch of a closed server succeeded")
	}
	if st := status(); !st.PowerOn || !kioskOn() {
		t.Fatalf("unreachable: %+v", st)
	}
}

func TestDashboardHomeAssistantTranslatesOptionalFields(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeRich)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)

	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	got := decode[DashboardHomeAssistant](t, rec)
	if got.Error != nil || len(got.Hints) != 3 {
		t.Fatalf("state = %+v", got)
	}
	wantHints := []HomeAssistantHint{
		{Type: "rauch", Level: 3, Text: "Rauchmelder Keller"},
		{Type: "raumfuellung", Level: 2, Text: "Unbekannter Hinweis"},
		{Type: "toner", Level: 1, Text: "Toner Schwarz 0 %"},
	}
	if !reflect.DeepEqual(got.Hints, wantHints) {
		t.Errorf("hints = %+v", got.Hints)
	}
	var statuses []string
	for _, r := range got.Rooms {
		s := "-"
		if r.Status != nil {
			s = string(*r.Status)
		}
		statuses = append(statuses, r.Name+":"+s)
	}
	if want := []string{"Bad:window", "Küche:boost", "Flur:fault", "Büro:-"}; !reflect.DeepEqual(statuses, want) {
		t.Errorf("room statuses = %v, want %v", statuses, want)
	}
	if ov := got.Oven; ov == nil || ov.State != "on" || ov.Temperature == nil || *ov.Temperature != 180 {
		t.Errorf("oven = %+v", got.Oven)
	}
	if want := e.clock.now().Add(-10 * time.Minute); got.DoorbellAt == nil || !got.DoorbellAt.Equal(want) {
		t.Errorf("doorbellAt = %v, want %v", got.DoorbellAt, want)
	}
	if strings.Contains(rec.Body.String(), `"status":"-"`) || strings.Contains(rec.Body.String(), `"status":null`) {
		t.Errorf("a room without status carries one: %s", rec.Body)
	}
}

func TestDashboardHomeAssistantDeliversHeatingFields(t *testing.T) {
	e := newTestEnv(t)
	o := authed(t, e)
	e.ha.mode.Store(haModeHeating)
	e.runHA(t)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)

	rec := e.do(http.MethodGet, dashHAPath, nil, opts{})
	got := decode[DashboardHomeAssistant](t, rec)
	if got.Heating == nil || got.Heating.Presence == nil || *got.Heating.Presence != HomeAssistantHeatingPresenceAway {
		t.Fatalf("heating = %+v", got.Heating)
	}
	until := time.Date(2026, 12, 6, 19, 30, 0, 0, time.UTC)
	mode := func(m HomeAssistantRoomMode) *HomeAssistantRoomMode { return &m }
	status := func(s HomeAssistantRoomStatus) *HomeAssistantRoomStatus { return &s }
	f := func(v float64) *float64 { return &v }
	want := []HomeAssistantRoom{
		{Name: "Wohnzimmer", Current: f(21), Target: f(22), Mode: mode(HomeAssistantRoomModeManual), OverrideUntil: &until, Heating: true},
		{Name: "Bad", Current: f(20), Target: f(22), Mode: mode(HomeAssistantRoomModeOff)},
		{Name: "Küche", Current: f(21), Target: f(21), Status: status(HomeAssistantRoomStatus("window")), Window: true},
		{Name: "Büro", Current: f(22), Target: f(22), Mode: mode(HomeAssistantRoomModeAuto), Boost: true, Fault: true},
	}
	if len(got.Rooms) != len(want) {
		t.Fatalf("rooms = %+v", got.Rooms)
	}
	for i := range want {
		g := got.Rooms[i]
		if g.OverrideUntil != nil && want[i].OverrideUntil != nil {
			if !g.OverrideUntil.Equal(*want[i].OverrideUntil) {
				t.Errorf("room %d overrideUntil = %v", i, g.OverrideUntil)
			}
			g.OverrideUntil = want[i].OverrideUntil
		}
		if !reflect.DeepEqual(g, want[i]) {
			t.Errorf("room %d = %+v, want %+v", i, g, want[i])
		}
	}
	// Booleans are always on the wire; mode, overrideUntil and heating only when set.
	var raw struct {
		Rooms []map[string]any `json:"rooms"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	for _, r := range raw.Rooms {
		for _, k := range []string{"heating", "boost", "window", "fault"} {
			if _, ok := r[k]; !ok {
				t.Errorf("room %v lacks %q", r["name"], k)
			}
		}
	}
	if _, ok := raw.Rooms[2]["mode"]; ok {
		t.Errorf("room without mode carries one: %v", raw.Rooms[2])
	}
	if _, ok := raw.Rooms[1]["overrideUntil"]; ok {
		t.Errorf("room without end carries overrideUntil: %v", raw.Rooms[1])
	}

	// An older sensor: no heating object, so no heating key at all.
	e.ha.mode.Store(haModeRich)
	e.do(http.MethodPut, haPath, e.goodHAUpdate(), o)
	e.waitHAFetch(t)
	rec = e.do(http.MethodGet, dashHAPath, nil, opts{})
	if strings.Contains(rec.Body.String(), `"heating":{`) || strings.Contains(rec.Body.String(), `"presence"`) {
		t.Errorf("older sensor delivers heating: %s", rec.Body)
	}
}
