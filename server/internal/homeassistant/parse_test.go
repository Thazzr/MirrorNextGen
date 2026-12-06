package homeassistant

import (
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

func attrs(inner string) []byte {
	return []byte(`{"state":"2","attributes":{"version":1` + inner + `}}`)
}

func TestParseFixture(t *testing.T) {
	st, err := Parse(fixture(t, "state_ok.json"), testNow)
	if err != nil {
		t.Fatal(err)
	}
	d := st.Data
	if st.Away || len(d.Hints) != 1 || d.Hints[0] != (Hint{"toner", 1, "Toner Schwarz 0 %"}) {
		t.Errorf("state = %+v", st)
	}
	end := time.Date(2026, 12, 6, 13, 27, 56, 0, time.UTC)
	if d.Dishwasher == nil || !d.Dishwasher.EndsAt.Equal(end) || d.Oven != nil || d.Doorbell != nil {
		t.Errorf("kitchen = %+v %+v %v", d.Dishwasher, d.Oven, d.Doorbell)
	}
	if len(d.Rooms) != 2 || *d.Rooms[1].Current != 21.2 || *d.Rooms[1].Target != 18 || d.Rooms[1].Status != "" {
		t.Errorf("rooms = %+v", d.Rooms)
	}
	if d.HotWater == nil || *d.HotWater.Temperature != 47 || !d.HotWater.Ready {
		t.Errorf("hot water = %+v", d.HotWater)
	}
}

func TestParseInvalid(t *testing.T) {
	tests := []struct {
		name    string
		body    string
		version int
		message string
	}{
		{"not json", `{`, 0, MsgInvalid},
		{"array", `[]`, 0, MsgInvalid},
		{"null", `null`, 0, MsgInvalid},
		{"no attributes", `{"state":"2"}`, 0, MsgInvalid},
		{"attributes not object", `{"attributes":[1]}`, 0, MsgInvalid},
		{"attributes null", `{"attributes":null}`, 0, MsgInvalid},
		{"no version", `{"attributes":{}}`, 0, MsgInvalid},
		{"version text", `{"attributes":{"version":"1"}}`, 0, MsgInvalid},
		{"version fraction", `{"attributes":{"version":1.5}}`, 0, MsgInvalid},
		{"version 2", `{"attributes":{"version":2}}`, 2, MsgVersion(2)},
		{"version 0", `{"attributes":{"version":0}}`, 0, MsgVersion(0)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st, err := Parse([]byte(tt.body), testNow)
			var e *Error
			if !errors.As(err, &e) || e.Kind != KindInvalid || e.Message != tt.message {
				t.Fatalf("err = %v", err)
			}
			if st.Version != tt.version {
				t.Errorf("Version = %d", st.Version)
			}
		})
	}
}

func TestParseAway(t *testing.T) {
	tests := []struct {
		inner string
		away  bool
	}{
		{``, false},
		{`,"anwesend":true`, false},
		{`,"anwesend":false`, true},
		{`,"anwesend":null`, false},
		{`,"anwesend":"false"`, false},
		{`,"anwesend":0`, false},
	}
	for _, tt := range tests {
		t.Run(tt.inner, func(t *testing.T) {
			st, err := Parse(attrs(tt.inner), testNow)
			if err != nil || st.Away != tt.away {
				t.Errorf("away = %v, err %v", st.Away, err)
			}
		})
	}
}

func TestParseHints(t *testing.T) {
	long := strings.Repeat("ä", 250)
	var many []string
	for i := 0; i < 12; i++ {
		many = append(many, `{"typ":"x","text":"h"}`)
	}
	tests := []struct {
		name  string
		inner string
		want  []Hint
		count int
	}{
		{"normalised", `,"hinweise":[{"typ":" Rauch ","stufe":3,"text":" Alarm "}]`, []Hint{{"rauch", 3, "Alarm"}}, 1},
		{"level 0", `,"hinweise":[{"typ":"a","stufe":0,"text":"t"}]`, []Hint{{"a", 1, "t"}}, 1},
		{"level 4", `,"hinweise":[{"typ":"a","stufe":4,"text":"t"}]`, []Hint{{"a", 1, "t"}}, 1},
		{"level text", `,"hinweise":[{"typ":"a","stufe":"2","text":"t"}]`, []Hint{{"a", 1, "t"}}, 1},
		{"empty type kept", `,"hinweise":[{"stufe":2,"text":"t"}]`, []Hint{{"", 2, "t"}}, 1},
		{"empty text dropped", `,"hinweise":[{"typ":"a","text":"  "},{"typ":"b","text":"ok"},{"typ":"c"},5]`, []Hint{{"b", 1, "ok"}}, 1},
		{"order kept", `,"hinweise":[{"text":"b"},{"text":"a"}]`, []Hint{{"", 1, "b"}, {"", 1, "a"}}, 2},
		{"wrong type", `,"hinweise":"x"`, nil, 0},
		{"max 10", `,"hinweise":[` + strings.Join(many, ",") + `]`, nil, 10},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st, err := Parse(attrs(tt.inner), testNow)
			if err != nil {
				t.Fatal(err)
			}
			got := st.Data.Hints
			if len(got) != tt.count {
				t.Fatalf("hints = %+v", got)
			}
			for i, w := range tt.want {
				if got[i] != w {
					t.Errorf("hint %d = %+v, want %+v", i, got[i], w)
				}
			}
		})
	}
	st, _ := Parse(attrs(`,"hinweise":[{"text":"`+long+`"}]`), testNow)
	if n := len([]rune(st.Data.Hints[0].Text)); n != 200 {
		t.Errorf("truncated to %d runes", n)
	}
}

func TestParseDishwasher(t *testing.T) {
	tests := []struct {
		name  string
		inner string
		state string // "" = nil
		ends  bool
		prog  int // -1 = nil
	}{
		{"running", `{"zustand":"laeuft","ende":"2026-12-06T13:27:56+00:00","fortschritt":24.6}`, "running", true, 25},
		{"done", `{"zustand":"fertig"}`, "done", false, -1},
		{"unknown", `{"zustand":"pause"}`, "", false, -1},
		{"null state", `{"zustand":null}`, "", false, -1},
		{"bad end", `{"zustand":"laeuft","ende":"gestern"}`, "running", false, -1},
		{"progress above", `{"zustand":"laeuft","fortschritt":140}`, "running", false, 100},
		{"progress below", `{"zustand":"laeuft","fortschritt":-5}`, "running", false, 0},
		{"progress text", `{"zustand":"laeuft","fortschritt":"50"}`, "running", false, -1},
		{"wrong type", `"laeuft"`, "", false, -1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st, _ := Parse(attrs(`,"kueche":{"geschirrspueler":`+tt.inner+`}`), testNow)
			d := st.Data.Dishwasher
			if tt.state == "" {
				if d != nil {
					t.Fatalf("dishwasher = %+v", d)
				}
				return
			}
			if d == nil || d.State != tt.state || (d.EndsAt != nil) != tt.ends {
				t.Fatalf("dishwasher = %+v", d)
			}
			if tt.prog < 0 && d.Progress != nil || tt.prog >= 0 && (d.Progress == nil || *d.Progress != tt.prog) {
				t.Errorf("progress = %v", d.Progress)
			}
		})
	}
}

func TestParseOven(t *testing.T) {
	tests := []struct {
		inner string
		state string
		temp  float64 // -1 = nil
	}{
		{`{"zustand":"an","temperatur":180}`, "on", 180},
		{`{"zustand":"heiss","temperatur":60.5}`, "hot", 60.5},
		{`{"zustand":"heiß"}`, "hot", -1},
		{`{"zustand":"aus"}`, "", -1},
		{`{"zustand":null,"temperatur":null}`, "", -1},
		{`{"zustand":"an","temperatur":"x"}`, "on", -1},
	}
	for _, tt := range tests {
		t.Run(tt.inner, func(t *testing.T) {
			st, _ := Parse(attrs(`,"kueche":{"backofen":`+tt.inner+`}`), testNow)
			o := st.Data.Oven
			if tt.state == "" {
				if o != nil {
					t.Fatalf("oven = %+v", o)
				}
				return
			}
			if o == nil || o.State != tt.state {
				t.Fatalf("oven = %+v", o)
			}
			if tt.temp < 0 && o.Temperature != nil || tt.temp >= 0 && (o.Temperature == nil || *o.Temperature != tt.temp) {
				t.Errorf("temperature = %v", o.Temperature)
			}
		})
	}
}

func TestParseDoorbell(t *testing.T) {
	ts := func(d time.Duration) string { return `,"klingel":"` + testNow.Add(-d).Format(time.RFC3339) + `"` }
	tests := []struct {
		name  string
		inner string
		set   bool
	}{
		{"59 min", ts(59 * time.Minute), true},
		{"60 min", ts(60 * time.Minute), true},
		{"61 min", ts(61 * time.Minute), false},
		{"null", `,"klingel":null`, false},
		{"invalid", `,"klingel":"gestern"`, false},
		{"wrong type", `,"klingel":5`, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st, _ := Parse(attrs(tt.inner), testNow)
			if (st.Data.Doorbell != nil) != tt.set {
				t.Errorf("doorbell = %v", st.Data.Doorbell)
			}
		})
	}
}

func TestParseRooms(t *testing.T) {
	st, _ := Parse(attrs(`,"raeume":[
		{"name":" Bad ","ist":null,"soll":"x","status":"fenster"},
		{"name":"Küche","ist":20,"soll":21,"status":"boost"},
		{"name":"Flur","status":"stoerung"},
		{"name":"Keller","status":"kaputt"},
		{"name":"  "},
		{"ist":1},
		"x"]`), testNow)
	r := st.Data.Rooms
	if len(r) != 4 {
		t.Fatalf("rooms = %+v", r)
	}
	if r[0].Name != "Bad" || r[0].Current != nil || r[0].Target != nil || r[0].Status != "window" {
		t.Errorf("room 0 = %+v", r[0])
	}
	if r[1].Status != "boost" || *r[1].Current != 20 || r[2].Status != "fault" || r[3].Status != "" {
		t.Errorf("rooms = %+v", r)
	}

	var parts []string
	for i := 0; i < 25; i++ {
		parts = append(parts, `{"name":"R"}`)
	}
	st, _ = Parse(attrs(`,"raeume":[`+strings.Join(parts, ",")+`,{"name":"`+strings.Repeat("x", 80)+`"}]`), testNow)
	if len(st.Data.Rooms) != 20 {
		t.Errorf("rooms = %d, want 20", len(st.Data.Rooms))
	}
	st, _ = Parse(attrs(`,"raeume":[{"name":"`+strings.Repeat("ö", 80)+`"}]`), testNow)
	if n := len([]rune(st.Data.Rooms[0].Name)); n != 60 {
		t.Errorf("name = %d runes", n)
	}
}

func TestParseHotWater(t *testing.T) {
	tests := []struct {
		name  string
		inner string
		want  *bool // nil = section dropped
		temp  bool
	}{
		{"not ready", `{"temperatur":40,"bereit":false}`, ptr(false), true},
		{"ready missing", `{"temperatur":40}`, ptr(true), true},
		{"ready wrong type", `{"bereit":"nein"}`, ptr(true), false},
		{"ready null", `{"bereit":null}`, ptr(true), false},
		{"not object", `"warm"`, nil, false},
		{"null", `null`, nil, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st, _ := Parse(attrs(`,"warmwasser":`+tt.inner), testNow)
			h := st.Data.HotWater
			if tt.want == nil {
				if h != nil {
					t.Fatalf("hot water = %+v", h)
				}
				return
			}
			if h == nil || h.Ready != *tt.want || (h.Temperature != nil) != tt.temp {
				t.Errorf("hot water = %+v", h)
			}
		})
	}
}

func ptr[T any](v T) *T { return &v }

func TestParseWrongSectionTypeKeepsRest(t *testing.T) {
	st, err := Parse(attrs(`,"unbekannt":{"x":1},"hinweise":7,"kueche":"x","raeume":{"a":1},"klingel":[],
		"warmwasser":{"temperatur":50,"bereit":true},"anwesend":false`), testNow)
	if err != nil {
		t.Fatal(err)
	}
	d := st.Data
	if len(d.Hints) != 0 || d.Dishwasher != nil || d.Oven != nil || len(d.Rooms) != 0 || d.Doorbell != nil {
		t.Errorf("data = %+v", d)
	}
	if d.HotWater == nil || *d.HotWater.Temperature != 50 || !st.Away {
		t.Errorf("rest lost: %+v away %v", d.HotWater, st.Away)
	}
}

func TestParseHeatingFields(t *testing.T) {
	until := time.Date(2026, 12, 6, 20, 30, 0, 0, time.FixedZone("", 3600))
	tests := []struct {
		name     string
		room     string
		want     Room
		presence string
	}{
		{
			name: "all new fields",
			room: `{"name":"Wohnzimmer","modus":"manuell","override_bis":"2026-12-06T20:30:00+01:00","heizt":true,"boost":true,"fenster":true,"stoerung":true}`,
			want: Room{Name: "Wohnzimmer", Mode: "manual", OverrideUntil: &until, Heating: true, Boost: true, Window: true, Fault: true},
		},
		{name: "older sensor", room: `{"name":"Bad"}`, want: Room{Name: "Bad"}},
		{name: "auto", room: `{"name":"Bad","modus":"auto"}`, want: Room{Name: "Bad", Mode: "auto"}},
		{name: "off", room: `{"name":"Bad","modus":"aus"}`, want: Room{Name: "Bad", Mode: "off"}},
		{name: "unknown mode", room: `{"name":"Bad","modus":"party"}`, want: Room{Name: "Bad"}},
		{name: "null values", room: `{"name":"Bad","modus":null,"override_bis":null,"heizt":null,"boost":null,"fenster":null,"stoerung":null}`, want: Room{Name: "Bad"}},
		{
			name: "wrong types drop singly",
			room: `{"name":"Bad","modus":3,"override_bis":"morgen","heizt":"ja","boost":1,"fenster":"true","stoerung":[]}`,
			want: Room{Name: "Bad"},
		},
		{name: "wrong type keeps the rest", room: `{"name":"Bad","modus":"aus","heizt":"ja","stoerung":true}`, want: Room{Name: "Bad", Mode: "off", Fault: true}},
		{name: "override without manual mode", room: `{"name":"Bad","modus":"auto","override_bis":"2026-12-06T20:30:00+01:00"}`, want: Room{Name: "Bad", Mode: "auto", OverrideUntil: &until}},
		{name: "old status window", room: `{"name":"Bad","status":"fenster"}`, want: Room{Name: "Bad", Status: "window", Window: true}},
		{name: "old status boost", room: `{"name":"Bad","status":"boost"}`, want: Room{Name: "Bad", Status: "boost", Boost: true}},
		{name: "old status fault", room: `{"name":"Bad","status":"stoerung"}`, want: Room{Name: "Bad", Status: "fault", Fault: true}},
		{name: "flag without status", room: `{"name":"Bad","boost":true,"status":null}`, want: Room{Name: "Bad", Boost: true}},
		{name: "status and flag merge", room: `{"name":"Bad","status":"fenster","stoerung":true}`, want: Room{Name: "Bad", Status: "window", Window: true, Fault: true}},
		{name: "false flag does not hide status", room: `{"name":"Bad","fenster":false,"status":"fenster"}`, want: Room{Name: "Bad", Status: "window", Window: true}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Parse(attrs(`,"raeume":[`+tc.room+`]`), testNow)
			if err != nil || len(st.Data.Rooms) != 1 {
				t.Fatalf("err = %v, rooms = %+v", err, st.Data.Rooms)
			}
			got := st.Data.Rooms[0]
			if got.OverrideUntil != nil && tc.want.OverrideUntil != nil {
				if !got.OverrideUntil.Equal(*tc.want.OverrideUntil) {
					t.Errorf("override = %v, want %v", got.OverrideUntil, tc.want.OverrideUntil)
				}
				got.OverrideUntil = tc.want.OverrideUntil
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("room = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestParseHeatingPresence(t *testing.T) {
	tests := []struct{ name, extra, want string }{
		{"home", `,"heizung":{"anwesenheit":"zuhause"}`, "home"},
		{"away", `,"heizung":{"anwesenheit":"weg"}`, "away"},
		{"guest", `,"heizung":{"anwesenheit":"gast"}`, "guest"},
		{"off", `,"heizung":{"anwesenheit":"aus"}`, "off"},
		{"unknown", `,"heizung":{"anwesenheit":"urlaub"}`, ""},
		{"null", `,"heizung":{"anwesenheit":null}`, ""},
		{"wrong type", `,"heizung":{"anwesenheit":1}`, ""},
		{"heating no object", `,"heizung":"weg"`, ""},
		{"missing", ``, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Parse(attrs(tc.extra), testNow)
			if err != nil {
				t.Fatal(err)
			}
			if st.Data.HeatingPresence != tc.want {
				t.Errorf("presence = %q, want %q", st.Data.HeatingPresence, tc.want)
			}
		})
	}
}

func TestHotWaterLevel(t *testing.T) {
	tests := []struct {
		name     string
		temp     float64
		min, max int
		want     float64
	}{
		{"below min", 10, 20, 60, 0},
		{"above max", 80, 20, 60, 1},
		{"middle", 40, 20, 60, 0.5},
		{"exactly min", 20, 20, 60, 0},
		{"exactly max", 60, 20, 60, 1},
		{"quarter", 30, 20, 60, 0.25},
		{"max equals min", 40, 40, 40, 0},
		{"max below min", 50, 60, 20, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := HotWaterLevel(tt.temp, tt.min, tt.max); got != tt.want {
				t.Errorf("HotWaterLevel(%v, %d, %d) = %v, want %v", tt.temp, tt.min, tt.max, got, tt.want)
			}
		})
	}
}
