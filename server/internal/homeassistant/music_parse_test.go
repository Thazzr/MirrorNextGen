package homeassistant

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

const realCover = "/api/media_player_proxy/media_player.kuche_kuche?token=abc123&cache=https://is1-ssl.mzstatic.com/image/thumb/Music/x/{w}x{h}bb.{f}"

const realMusic = `{"raeume":["Küche","Bad","Schlafzimmer","Garten"],"titel":"Where There's A Will",
"kuenstler":"The Rolling Stones","album":"Foreign Tongues, Loose Lips","quelle":"AirMusic","zustand":"spielt",
"seit":"2026-12-06T18:21:38.363413+00:00","dauer":288,"position":65,"position_stand":"2026-12-06T18:24:01.167185+00:00",
"bild":"` + realCover + `","art":"titel"}`

func music(t *testing.T, inner string) []Playback {
	t.Helper()
	st, err := Parse(attrs(`,"musik":`+inner), testNow)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return st.Data.Music
}

func fp(f float64) *float64 { return &f }

func TestParseMusicRealExample(t *testing.T) {
	got := music(t, `[`+realMusic+`]`)
	if len(got) != 1 {
		t.Fatalf("got %d items", len(got))
	}
	since := time.Date(2026, 12, 6, 18, 21, 38, 363413000, time.UTC)
	at := time.Date(2026, 12, 6, 18, 24, 1, 167185000, time.UTC)
	want := Playback{
		Rooms: []string{"Küche", "Bad", "Schlafzimmer", "Garten"}, Title: "Where There's A Will",
		Artist: "The Rolling Stones", Album: "Foreign Tongues, Loose Lips", Source: "AirMusic",
		State: PlayPlaying, Kind: KindTrack, Since: &since, Duration: fp(288), Position: fp(65), PositionAt: &at, Cover: realCover,
	}
	g := got[0]
	if !g.Since.Equal(since) || !g.PositionAt.Equal(at) {
		t.Errorf("times = %v %v", g.Since, g.PositionAt)
	}
	g.Since, g.PositionAt, want.Since, want.PositionAt = nil, nil, nil, nil
	if !reflect.DeepEqual(g, want) {
		t.Errorf("got  %+v\nwant %+v", g, want)
	}
}

func TestParseMusic(t *testing.T) {
	tests := []struct {
		name  string
		inner string
		check func(t *testing.T, got []Playback)
	}{
		{"empty list", `[]`, func(t *testing.T, got []Playback) {
			if len(got) != 0 {
				t.Errorf("got %+v", got)
			}
		}},
		{"musik is no array", `{"titel":"x"}`, func(t *testing.T, got []Playback) {
			if got != nil {
				t.Errorf("got %+v", got)
			}
		}},
		{"musik is null", `null`, func(t *testing.T, got []Playback) {
			if got != nil {
				t.Errorf("got %+v", got)
			}
		}},
		{"optional fields missing", `[{"zustand":"pausiert"}]`, func(t *testing.T, got []Playback) {
			want := Playback{State: PlayPaused, Kind: KindTrack}
			if len(got) != 1 || !reflect.DeepEqual(got[0], want) {
				t.Errorf("got %+v", got)
			}
		}},
		{"unknown state is skipped", `[{"zustand":"stumm","titel":"a"},{"zustand":"spielt","titel":"b"},{"titel":"c"},"x",7,null]`, func(t *testing.T, got []Playback) {
			if len(got) != 1 || got[0].Title != "b" {
				t.Errorf("got %+v", got)
			}
		}},
		{"live forces no duration and position", `[{"zustand":"spielt","art":"live","dauer":200,"position":5,"position_stand":"2026-12-06T18:24:01Z"}]`, func(t *testing.T, got []Playback) {
			g := got[0]
			if g.Kind != KindLive || g.Duration != nil || g.Position != nil || g.PositionAt != nil {
				t.Errorf("got %+v", g)
			}
		}},
		{"unknown art is a track", `[{"zustand":"spielt","art":"radio","dauer":200}]`, func(t *testing.T, got []Playback) {
			if got[0].Kind != KindTrack || got[0].Duration == nil || *got[0].Duration != 200 {
				t.Errorf("got %+v", got[0])
			}
		}},
		{"wrong types drop singly", `[{"zustand":"spielt","raeume":"Küche","titel":5,"kuenstler":["a"],"album":true,"quelle":{},
			"seit":12,"dauer":"288","position":null,"position_stand":"gestern","bild":7}]`, func(t *testing.T, got []Playback) {
			want := Playback{State: PlayPlaying, Kind: KindTrack}
			if len(got) != 1 || !reflect.DeepEqual(got[0], want) {
				t.Errorf("got %+v", got)
			}
		}},
		{"numbers must be finite and not negative", `[{"zustand":"spielt","dauer":-1,"position":1e999}]`, func(t *testing.T, got []Playback) {
			if got[0].Duration != nil || got[0].Position != nil {
				t.Errorf("got %+v", got[0])
			}
		}},
		{"zero is a valid number", `[{"zustand":"spielt","dauer":0,"position":0}]`, func(t *testing.T, got []Playback) {
			if got[0].Duration == nil || got[0].Position == nil {
				t.Errorf("got %+v", got[0])
			}
		}},
		{"texts are trimmed and rooms filtered", `[{"zustand":"spielt","titel":"  Lied  ","raeume":["Küche","","  ",5,null," Bad "]}]`, func(t *testing.T, got []Playback) {
			if got[0].Title != "Lied" || !reflect.DeepEqual(got[0].Rooms, []string{"Küche", "Bad"}) {
				t.Errorf("got %+v", got[0])
			}
		}},
		{"rooms limited to 10", `[{"zustand":"spielt","raeume":["1","2","3","4","5","6","7","8","9","10","11","12"]}]`, func(t *testing.T, got []Playback) {
			if len(got[0].Rooms) != 10 || got[0].Rooms[9] != "10" {
				t.Errorf("rooms = %v", got[0].Rooms)
			}
		}},
		{"long texts are cut by runes", `[{"zustand":"spielt","titel":"` + strings.Repeat("ä", 300) + `"}]`, func(t *testing.T, got []Playback) {
			if n := len([]rune(got[0].Title)); n != 200 {
				t.Errorf("title has %d runes", n)
			}
		}},
		{"limited to 20 items", `[` + strings.TrimSuffix(strings.Repeat(`{"zustand":"spielt"},`, 25), ",") + `]`, func(t *testing.T, got []Playback) {
			if len(got) != 20 {
				t.Errorf("got %d items", len(got))
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) { tt.check(t, music(t, tt.inner)) })
	}
}

func TestParseWithoutMusicField(t *testing.T) {
	st, err := Parse(fixture(t, "state_ok.json"), testNow)
	if err != nil || st.Data.Music != nil {
		t.Errorf("music = %+v, err = %v", st.Data.Music, err)
	}
}

func TestParseMusicCoverLength(t *testing.T) {
	pathOf := func(n int) string { return coverPrefix + strings.Repeat("a", n-len(coverPrefix)) }
	tests := []struct {
		name      string
		in        string
		wantLen   int
		wantValid bool
	}{
		{"2000 stays and is valid", pathOf(2000), 2000, true},
		{"2001 stays 2001 and is invalid", pathOf(2001), 2001, false},
		{"much longer is cut to 2001 and invalid", pathOf(5000), 2001, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := music(t, `[{"zustand":"spielt","bild":"`+tt.in+`"}]`)
			if len(got) != 1 || len(got[0].Cover) != tt.wantLen || ValidCoverPath(got[0].Cover) != tt.wantValid {
				t.Errorf("cover has %d chars, valid %v", len(got[0].Cover), ValidCoverPath(got[0].Cover))
			}
			if tt.wantLen == 2000 && got[0].Cover != tt.in {
				t.Error("a path of 2000 characters was changed")
			}
		})
	}
}
