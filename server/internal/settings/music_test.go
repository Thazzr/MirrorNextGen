package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMusicDefaults(t *testing.T) {
	if got := Defaults().Music; got != (MusicSettings{MaxHeight: 720, PausedHideMinutes: 15}) {
		t.Errorf("defaults = %+v", got)
	}
}

func TestValidateMusic(t *testing.T) {
	tests := []struct {
		name  string
		m     MusicSettings
		field string // "" = valid
	}{
		{"defaults", defaultMusic(), ""},
		{"maxHeight 319", MusicSettings{319, 15}, "music.maxHeight"},
		{"maxHeight 320", MusicSettings{320, 15}, ""},
		{"maxHeight 2560", MusicSettings{2560, 15}, ""},
		{"maxHeight 2561", MusicSettings{2561, 15}, "music.maxHeight"},
		{"hide -1", MusicSettings{720, -1}, "music.pausedHideMinutes"},
		{"hide 0", MusicSettings{720, 0}, ""},
		{"hide 240", MusicSettings{720, 240}, ""},
		{"hide 241", MusicSettings{720, 241}, "music.pausedHideMinutes"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := Defaults()
			s.Music = tt.m
			errs := s.Validate()
			if tt.field == "" {
				if errs != nil {
					t.Errorf("errors = %v", errs)
				}
				return
			}
			if len(errs) != 1 || errs[tt.field] == "" || !strings.HasSuffix(errs[tt.field], ".") {
				t.Errorf("errors = %v", errs)
			}
		})
	}
}

func TestOldFileWithoutMusicLoadsWithDefaults(t *testing.T) {
	dir := t.TempDir()
	old := `{"schemaVersion":1,"display":{"rotation":90},"layout":{"topLeft":["clock"],"topRight":[],"middle":[],"bottomLeft":[],"bottomRight":["wifi"]}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Load(dir, quiet)
	if err != nil {
		t.Fatal(err)
	}
	got := s.Get()
	if got.Music != defaultMusic() || got.Display.Rotation != 90 || len(got.Layout.TopLeft) != 1 || len(got.Layout.BottomRight) != 1 || len(got.Layout.TopRight) != 0 {
		t.Errorf("loaded %+v", got)
	}
}

func TestUpdateMusic(t *testing.T) {
	dir := t.TempDir()
	s, _ := Load(dir, quiet)
	stored, errs, err := s.UpdateMusic(MusicSettings{MaxHeight: 1000, PausedHideMinutes: 0})
	if err != nil || errs != nil || stored != (MusicSettings{1000, 0}) {
		t.Fatalf("stored = %+v, errs = %v, err = %v", stored, errs, err)
	}
	again, _ := Load(dir, quiet)
	if again.Get().Music != stored {
		t.Errorf("reloaded %+v", again.Get().Music)
	}
	_, errs, _ = s.UpdateMusic(MusicSettings{MaxHeight: 100, PausedHideMinutes: 5})
	if errs["maxHeight"] == "" || len(errs) != 1 {
		t.Errorf("errs = %v", errs)
	}
	if s.Get().Music != stored {
		t.Error("rejected update changed the settings")
	}
}

func TestSettingsEqualSeesMusic(t *testing.T) {
	a, b := Defaults(), Defaults()
	if !a.Equal(b) {
		t.Fatal("equal defaults differ")
	}
	b.Music.PausedHideMinutes++
	if a.Equal(b) {
		t.Error("settings that differ only in music are equal")
	}
	b = Defaults()
	b.Music.MaxHeight++
	if a.Equal(b) {
		t.Error("settings that differ only in music height are equal")
	}
}
