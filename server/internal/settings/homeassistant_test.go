package settings

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestHomeAssistantDefaults(t *testing.T) {
	want := HomeAssistantSettings{EntityID: "sensor.spiegel", RefreshSeconds: 30}
	if got := Defaults().HomeAssistant; got != want {
		t.Errorf("defaults = %+v, want %+v", got, want)
	}
	if errs := Defaults().Validate(); errs != nil {
		t.Errorf("defaults invalid: %v", errs)
	}
	if Defaults().HomeAssistant.Configured() {
		t.Error("defaults count as configured")
	}
}

func TestHomeAssistantConfigured(t *testing.T) {
	tests := []struct {
		h    HomeAssistantSettings
		want bool
	}{
		{HomeAssistantSettings{URL: "http://h", Token: "t"}, true},
		{HomeAssistantSettings{URL: "http://h"}, false},
		{HomeAssistantSettings{Token: "t"}, false},
	}
	for _, tt := range tests {
		if got := tt.h.Configured(); got != tt.want {
			t.Errorf("%+v: %v", tt.h, got)
		}
	}
}

func TestValidHomeAssistantURL(t *testing.T) {
	tests := []struct {
		raw string
		ok  bool
	}{
		{"http://10.10.20.10:8123", true},
		{"https://ha.example.org", true},
		{"HTTP://Host:8123", true},
		{"http://h:8123/", true},
		{"http://h:8123/x", false},
		{"http://h?x=1", false},
		{"http://h?", false},
		{"http://h#frag", false},
		{"http://h#", false},
		{"http://user:pw@h", false},
		{"http://user@h", false},
		{"ftp://h", false},
		{"h:8123", false},
		{"http://", false},
		{"http://:8123", false},
		{"http://h h", false},
		{"http://h\t", false},
		{"http://h\n", false},
		{"", false},
	}
	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			if got := ValidHomeAssistantURL(tt.raw); got != tt.ok {
				t.Errorf("ValidHomeAssistantURL(%q) = %v", tt.raw, got)
			}
		})
	}
}

func TestValidateHomeAssistant(t *testing.T) {
	ok := func(mod func(*HomeAssistantSettings)) HomeAssistantSettings {
		h := defaultHomeAssistant()
		mod(&h)
		return h
	}
	tests := []struct {
		name  string
		h     HomeAssistantSettings
		field string
		msg   string
	}{
		{"defaults", defaultHomeAssistant(), "", ""},
		{"valid url", ok(func(h *HomeAssistantSettings) { h.URL = "http://10.10.20.10:8123" }), "", ""},
		{"url path", ok(func(h *HomeAssistantSettings) { h.URL = "http://h/x" }), "homeassistant.url", msgHAURL},
		{"url ftp", ok(func(h *HomeAssistantSettings) { h.URL = "ftp://h" }), "homeassistant.url", msgHAURL},
		{"url credentials", ok(func(h *HomeAssistantSettings) { h.URL = "http://u:pw@h" }), "homeassistant.url", msgHAURL},
		{"url too long", ok(func(h *HomeAssistantSettings) { h.URL = "http://" + strings.Repeat("a", 2000) }), "homeassistant.url", msgHAURLLength},
		{"token ok", ok(func(h *HomeAssistantSettings) { h.Token = strings.Repeat("x", 1000) }), "", ""},
		{"token too long", ok(func(h *HomeAssistantSettings) { h.Token = strings.Repeat("x", 1001) }), "homeassistant.token", msgHAToken},
		{"token space", ok(func(h *HomeAssistantSettings) { h.Token = "a b" }), "homeassistant.token", msgHAToken},
		{"token newline", ok(func(h *HomeAssistantSettings) { h.Token = "a\nb" }), "homeassistant.token", msgHAToken},
		{"entity upper", ok(func(h *HomeAssistantSettings) { h.EntityID = "sensor.Spiegel" }), "homeassistant.entityId", msgHAEntity},
		{"entity light", ok(func(h *HomeAssistantSettings) { h.EntityID = "light.x" }), "homeassistant.entityId", msgHAEntity},
		{"entity empty name", ok(func(h *HomeAssistantSettings) { h.EntityID = "sensor." }), "homeassistant.entityId", msgHAEntity},
		{"entity empty", ok(func(h *HomeAssistantSettings) { h.EntityID = "" }), "homeassistant.entityId", msgHAEntity},
		{"entity too long", ok(func(h *HomeAssistantSettings) { h.EntityID = "sensor." + strings.Repeat("a", 250) }), "homeassistant.entityId", msgHAEntity},
		{"entity digits", ok(func(h *HomeAssistantSettings) { h.EntityID = "sensor.a_1" }), "", ""},
		{"refresh 9", ok(func(h *HomeAssistantSettings) { h.RefreshSeconds = 9 }), "homeassistant.refreshSeconds", msgHARefresh},
		{"refresh 10", ok(func(h *HomeAssistantSettings) { h.RefreshSeconds = 10 }), "", ""},
		{"refresh 300", ok(func(h *HomeAssistantSettings) { h.RefreshSeconds = 300 }), "", ""},
		{"refresh 301", ok(func(h *HomeAssistantSettings) { h.RefreshSeconds = 301 }), "homeassistant.refreshSeconds", msgHARefresh},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			errs := map[string]string{}
			tt.h.validate(errs)
			if tt.field == "" {
				if len(errs) != 0 {
					t.Errorf("unexpected errors %v", errs)
				}
				return
			}
			if len(errs) != 1 || errs[tt.field] != tt.msg {
				t.Errorf("errors = %v, want %s: %s", errs, tt.field, tt.msg)
			}
		})
	}
}

func TestHomeAssistantUpdateApply(t *testing.T) {
	stored := HomeAssistantSettings{URL: "http://ha:8123", Token: "tok", EntityID: "sensor.spiegel", RefreshSeconds: 30}
	tests := []struct {
		name    string
		cur     HomeAssistantSettings
		u       HomeAssistantUpdate
		wantURL string
		wantTok string
		errs    map[string]string
	}{
		{"empty token keeps", stored, HomeAssistantUpdate{URL: "http://ha:8123"}, "http://ha:8123", "tok", nil},
		{"new token", stored, HomeAssistantUpdate{URL: "http://ha:8123", Token: " new "}, "http://ha:8123", "new", nil},
		{"clear", stored, HomeAssistantUpdate{URL: "http://ha:8123", ClearToken: true}, "http://ha:8123", "", nil},
		{"clear and new", stored, HomeAssistantUpdate{URL: "http://ha:8123", ClearToken: true, Token: "x"}, "", "", map[string]string{"token": msgSecretConflict}},
		{"new url without token", stored, HomeAssistantUpdate{URL: "http://other:8123"}, "", "", map[string]string{"token": msgHAReenter}},
		{"new url with token", stored, HomeAssistantUpdate{URL: "http://other:8123", Token: "n"}, "http://other:8123", "n", nil},
		{"new url and clear", stored, HomeAssistantUpdate{URL: "http://other:8123", ClearToken: true}, "http://other:8123", "", nil},
		{"same url other case", stored, HomeAssistantUpdate{URL: "HTTP://HA:8123"}, "HTTP://HA:8123", "tok", nil},
		{"same url trailing slash", stored, HomeAssistantUpdate{URL: " http://ha:8123/ "}, "http://ha:8123", "tok", nil},
		{"empty url keeps token", stored, HomeAssistantUpdate{URL: ""}, "", "tok", nil},
		{"no stored token", HomeAssistantSettings{URL: "http://ha:8123"}, HomeAssistantUpdate{URL: "http://other"}, "http://other", "", nil},
		{"first setup", defaultHomeAssistant(), HomeAssistantUpdate{URL: "http://ha:8123/", Token: "t"}, "http://ha:8123", "t", nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, errs := tt.u.apply(tt.cur)
			if !reflect.DeepEqual(errs, tt.errs) {
				t.Fatalf("errs = %v, want %v", errs, tt.errs)
			}
			if errs != nil {
				if got != tt.cur {
					t.Errorf("errors changed the section: %+v", got)
				}
				return
			}
			if got.URL != tt.wantURL || got.Token != tt.wantTok {
				t.Errorf("got url %q token %q, want %q %q", got.URL, got.Token, tt.wantURL, tt.wantTok)
			}
		})
	}
}

func TestHomeAssistantUpdateTrimsEntityAndPersists(t *testing.T) {
	dir := t.TempDir()
	s, _ := Load(dir, quiet)
	got, errs, err := s.UpdateHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123/", Token: "tok", EntityID: " sensor.x ", DisplayOffWhenAway: true, RefreshSeconds: 60})
	if err != nil || errs != nil {
		t.Fatal(errs, err)
	}
	want := HomeAssistantSettings{URL: "http://ha:8123", Token: "tok", EntityID: "sensor.x", DisplayOffWhenAway: true, RefreshSeconds: 60}
	if got != want {
		t.Fatalf("stored %+v", got)
	}
	if s2, _ := Load(dir, quiet); s2.Get().HomeAssistant != want {
		t.Errorf("reloaded %+v", s2.Get().HomeAssistant)
	}
	// Field errors carry no section prefix and store nothing.
	_, errs, _ = s.UpdateHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123/x", Token: "tok", EntityID: "sensor.x", RefreshSeconds: 60})
	if errs["url"] != msgHAURL {
		t.Errorf("errs = %v", errs)
	}
	// A new address without a token is refused and the old one stays.
	_, errs, _ = s.UpdateHomeAssistant(HomeAssistantUpdate{URL: "http://evil:8123", EntityID: "sensor.x", RefreshSeconds: 60})
	if errs["token"] != msgHAReenter || s.Get().HomeAssistant != want {
		t.Errorf("errs = %v, stored %+v", errs, s.Get().HomeAssistant)
	}
}

func TestDraftHomeAssistantStoresNothing(t *testing.T) {
	s, _ := Load(t.TempDir(), quiet)
	if _, _, err := s.UpdateHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123", Token: "tok", EntityID: "sensor.spiegel", RefreshSeconds: 30}); err != nil {
		t.Fatal(err)
	}
	before := s.Get().HomeAssistant

	got, errs := s.DraftHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123/", EntityID: "sensor.neu", RefreshSeconds: 45})
	if errs != nil || got.Token != "tok" || got.EntityID != "sensor.neu" || got.URL != "http://ha:8123" {
		t.Errorf("draft = %+v, %v", got, errs)
	}
	if s.Get().HomeAssistant != before {
		t.Error("draft changed the stored section")
	}
	if _, errs = s.DraftHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123/x", Token: "tok", EntityID: "sensor.spiegel", RefreshSeconds: 30}); errs["url"] != msgHAURL {
		t.Errorf("errs = %v", errs)
	}
	if _, errs = s.DraftHomeAssistant(HomeAssistantUpdate{URL: "http://other", EntityID: "sensor.spiegel", RefreshSeconds: 30}); errs["token"] != msgHAReenter {
		t.Errorf("errs = %v", errs)
	}
	if _, errs = s.DraftHomeAssistant(HomeAssistantUpdate{URL: "http://ha:8123", ClearToken: true, Token: "x", EntityID: "sensor.spiegel", RefreshSeconds: 30}); errs["token"] != msgSecretConflict {
		t.Errorf("errs = %v", errs)
	}
}

func TestHomeAssistantSectionIsPartOfEqual(t *testing.T) {
	a, b := Defaults(), Defaults()
	if !a.Equal(b) {
		t.Fatal("defaults differ")
	}
	b.HomeAssistant.RefreshSeconds = 60
	if a.Equal(b) {
		t.Error("Equal ignores the homeassistant section")
	}
}

func TestFileWithoutHomeAssistantSectionGetsDefaults(t *testing.T) {
	dir := t.TempDir()
	content := `{"schemaVersion":1,"display":{"rotation":90,"output":"","testPattern":false}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := load(dir, quiet, fixedNow)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Get().HomeAssistant; got != defaultHomeAssistant() {
		t.Errorf("section = %+v", got)
	}
}

func TestStoredLayoutWithoutHomeAssistantIsKept(t *testing.T) {
	dir := t.TempDir()
	content := `{"schemaVersion":1,"layout":{"topLeft":["clock"],"topRight":[],"middle":[],"bottomLeft":["bring"],"bottomRight":[]}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := load(dir, quiet, fixedNow)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Get().Layout.BottomLeft; !reflect.DeepEqual(got, []string{"bring"}) {
		t.Errorf("bottomLeft = %v", got)
	}
}

func TestLayoutAcceptsHomeAssistantKeyAndDefaultPlacesItAboveBring(t *testing.T) {
	d := Defaults()
	if got := d.Layout.BottomLeft; !reflect.DeepEqual(got, []string{"homeassistant", "bring"}) {
		t.Errorf("default bottomLeft = %v", got)
	}
	l := d.Layout
	l.BottomLeft = []string{"bring"}
	l.Middle = []string{"homeassistant"}
	d.Layout = l
	if errs := d.Validate(); errs != nil {
		t.Errorf("layout with homeassistant rejected: %v", errs)
	}
	if !d.ModuleAvailable("homeassistant") {
		t.Error("module not available")
	}
}
