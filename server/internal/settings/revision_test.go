package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRevision(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	s, err := Load(dir, quiet)
	if err != nil {
		t.Fatal(err)
	}
	start := s.Revision()
	if start == "" {
		t.Fatal("empty revision")
	}
	if s.Revision() != start {
		t.Error("revision changed without a write")
	}

	weather := WeatherUpdate{Location: "Zwickau", APIKey: "geheimer-schluessel", ShowIcons: true, RefreshMinutes: 30}
	if _, errs, err := s.UpdateWeather(weather); err != nil || errs != nil {
		t.Fatalf("update: %v %v", err, errs)
	}
	changed := s.Revision()
	if changed == start {
		t.Error("revision did not change after a real change")
	}
	for _, secret := range []string{"geheimer-schluessel", "Zwickau"} {
		if strings.Contains(changed, secret) {
			t.Errorf("revision %q leaks %q", changed, secret)
		}
	}

	// Same values again: the file is written, the content is equal.
	if _, errs, err := s.UpdateWeather(weather); err != nil || errs != nil {
		t.Fatalf("repeat: %v %v", err, errs)
	}
	if s.Revision() != changed {
		t.Error("revision changed for unchanged content")
	}

	// Field error.
	bad := weather
	bad.RefreshMinutes = -5
	if _, errs, err := s.UpdateWeather(bad); err != nil || errs == nil {
		t.Fatalf("want field errors, got %v %v", err, errs)
	}
	if s.Revision() != changed {
		t.Error("revision changed after a field error")
	}

	// Field error raised by the merge itself (before validation runs).
	conflict := weather
	conflict.APIKey, conflict.ClearAPIKey = "neuer-schluessel", true
	if _, errs, err := s.UpdateWeather(conflict); err != nil || errs["apiKey"] == "" {
		t.Fatalf("want a merge conflict error, got %v %v", err, errs)
	}
	if s.Revision() != changed {
		t.Error("revision changed after a merge field error")
	}

	// Write failure: removing the directory makes it fail even for root.
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	other := weather
	other.Location = "Leipzig"
	if _, errs, err := s.UpdateWeather(other); err == nil || errs != nil {
		t.Fatalf("want a write error, got %v %v", err, errs)
	}
	if s.Revision() != changed {
		t.Error("revision changed after a failed write")
	}
}

func TestRevisionDiffersPerLoad(t *testing.T) {
	dir := t.TempDir()
	a, err := Load(dir, quiet)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Load(dir, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if a.Revision() == b.Revision() {
		t.Errorf("two loads share revision %q", a.Revision())
	}
}
