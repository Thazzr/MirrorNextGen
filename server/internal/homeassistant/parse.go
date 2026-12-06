// Package homeassistant reads the mirror's sensor from Home Assistant: one
// state object whose attributes carry everything the "Zuhause" module shows
// and whether anybody is home. The package depends on no other internal
// package. The token is sent to the configured host and nowhere else, and
// neither it nor the request path appears in an error or a log line.
package homeassistant

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

// Limits of the parsed data; the widget has no room for more.
const (
	maxHints      = 10
	maxRooms      = 20
	maxHintText   = 200
	maxRoomName   = 60
	doorbellValid = 60 * time.Minute
	// Limits of the music list.
	maxPlaybacks    = 20
	maxPlayRooms    = 10
	maxPlayText     = 200
	maxPlaySource   = 60
	maxPlayRoomName = 60
	maxCoverPath    = 2000
	// supportedVersion is the only data contract version the mirror reads.
	supportedVersion = 1
)

// Kind classifies a failed fetch.
type Kind string

// Kinds of Error.
const (
	KindUnreachable  Kind = "unreachable"
	KindUnauthorized Kind = "unauthorized"
	KindNotFound     Kind = "not_found"
	KindInvalid      Kind = "invalid"
)

// German messages for the interface.
const (
	MsgUnreachable  = "Home Assistant ist nicht erreichbar."
	MsgUnauthorized = "Home Assistant lehnt das Token ab."
	MsgInvalid      = "Home Assistant liefert keine brauchbaren Daten."
	MsgStale        = "Keine aktuellen Daten von Home Assistant."
)

// MsgStatus is the message for an unexpected HTTP status.
func MsgStatus(code int) string { return fmt.Sprintf("Home Assistant antwortet mit Status %d.", code) }

// MsgNotFound is the message for a missing sensor.
func MsgNotFound(entityID string) string {
	return fmt.Sprintf("Home Assistant kennt den Sensor „%s“ nicht.", entityID)
}

// MsgVersion is the message for a data version the mirror does not know.
func MsgVersion(v int) string {
	return fmt.Sprintf("Der Sensor liefert Version %d, der Spiegel versteht nur Version 1.", v)
}

// Error is a failed fetch. Message is German, for the interface; Error() is
// English and holds neither token nor URL path.
type Error struct {
	Kind    Kind
	Message string
	cause   error
}

func (e *Error) Error() string {
	if e.cause != nil {
		return fmt.Sprintf("home assistant %s: %v", e.Kind, e.cause)
	}
	return "home assistant " + string(e.Kind)
}

func (e *Error) Unwrap() error { return e.cause }

// Hint is a notice; Level is 1 info, 2 important, 3 alarm.
type Hint struct {
	Type  string
	Level int
	Text  string
}

// Dishwasher state is "running" or "done".
type Dishwasher struct {
	State    string
	EndsAt   *time.Time
	Progress *int
}

// Oven state is "on" or "hot".
type Oven struct {
	State       string
	Temperature *float64
}

// Room is one heated room; Status is "", "window", "boost" or "fault" (the
// older single field, still filled). Window, Boost and Fault merge the newer
// flags with Status, so an older sensor looks as before.
type Room struct {
	Name            string
	Current, Target *float64
	Status          string
	// Mode is "", "auto", "manual" or "off".
	Mode string
	// OverrideUntil is the end of a manual change, whatever the mode.
	OverrideUntil *time.Time
	Heating       bool
	Boost         bool
	Window        bool
	Fault         bool
}

// HotWaterLevel maps the tank temperature onto 0…1 for a scale that is empty
// at min and full at max. A scale without range gives 0.
func HotWaterLevel(temperature float64, min, max int) float64 {
	if max <= min {
		return 0
	}
	return math.Min(1, math.Max(0, (temperature-float64(min))/float64(max-min)))
}

// HotWater is the hot water state.
type HotWater struct {
	Temperature *float64
	Ready       bool
}

// Data is what the dashboard shows.
type Data struct {
	Hints      []Hint
	Dishwasher *Dishwasher
	Oven       *Oven
	Doorbell   *time.Time
	Rooms      []Room
	HotWater   *HotWater
	// HeatingPresence is "", "home", "away", "guest" or "off".
	HeatingPresence string
	// Music is what plays right now, as Home Assistant sorted and grouped it.
	Music []Playback
}

// PlayState is the state of a playback.
type PlayState string

// States of a Playback.
const (
	PlayPlaying PlayState = "playing"
	PlayPaused  PlayState = "paused"
)

// PlayKind tells a track with a length from a live stream.
type PlayKind string

// Kinds of a Playback.
const (
	KindTrack PlayKind = "track"
	KindLive  PlayKind = "live"
)

// Playback is one item of the music list: a group of rooms playing the same.
type Playback struct {
	Rooms                        []string
	Title, Artist, Album, Source string
	State                        PlayState
	Kind                         PlayKind
	// Since is when the playback entered its state (earliest of a group).
	Since *time.Time
	// Duration and Position are seconds; Position is valid at PositionAt.
	// All three are nil for a live stream.
	Duration, Position *float64
	PositionAt         *time.Time
	// Cover is Home Assistant's relative picture path, unchecked. It holds a
	// token, so it must never leave the server (see ValidCoverPath).
	Cover string
}

// State is a parsed response.
type State struct {
	Version int
	Away    bool
	Data    Data
}

func invalid(msg string) *Error { return &Error{Kind: KindInvalid, Message: msg} }

// Parse reads a Home Assistant state object. It is lenient per field: a
// field of the wrong type is dropped and the rest stays. Only a body that
// is no object, lacks attributes or version, or has an unknown version is
// invalid (State.Version is set in the last case).
func Parse(body []byte, now time.Time) (State, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(body, &top); err != nil || top == nil {
		return State{}, invalid(MsgInvalid)
	}
	var attrs map[string]json.RawMessage
	if err := json.Unmarshal(top["attributes"], &attrs); err != nil || attrs == nil {
		return State{}, invalid(MsgInvalid)
	}
	ver, ok := asInt(attrs["version"])
	if !ok {
		return State{}, invalid(MsgInvalid)
	}
	st := State{Version: ver}
	if ver != supportedVersion {
		return st, invalid(MsgVersion(ver))
	}
	if b, ok := asBool(attrs["anwesend"]); ok && !b {
		st.Away = true
	}
	st.Data = Data{
		Hints:      parseHints(attrs["hinweise"]),
		Dishwasher: parseDishwasher(object(attrs["kueche"])["geschirrspueler"]),
		Oven:       parseOven(object(attrs["kueche"])["backofen"]),
		Doorbell:   parseDoorbell(attrs["klingel"], now),
		Rooms:      parseRooms(attrs["raeume"]),
		HotWater:   parseHotWater(attrs["warmwasser"]),

		HeatingPresence: parseHeatingPresence(attrs["heizung"]),
		Music:           parseMusic(attrs["musik"]),
	}
	return st, nil
}

func object(raw json.RawMessage) map[string]json.RawMessage {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return nil
	}
	return m
}

func asText(raw json.RawMessage) (string, bool) {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return "", false
	}
	return s, true
}

func asFloat(raw json.RawMessage) (float64, bool) {
	var f float64
	if len(raw) == 0 || raw[0] == 'n' || json.Unmarshal(raw, &f) != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func asInt(raw json.RawMessage) (int, bool) {
	f, ok := asFloat(raw)
	if !ok || f != math.Trunc(f) || math.Abs(f) > 1<<31 {
		return 0, false
	}
	return int(f), true
}

func asBool(raw json.RawMessage) (bool, bool) {
	var b bool
	if json.Unmarshal(raw, &b) != nil {
		return false, false
	}
	return b, len(raw) > 0 && raw[0] != 'n'
}

func floatPtr(raw json.RawMessage) *float64 {
	if f, ok := asFloat(raw); ok {
		return &f
	}
	return nil
}

func timePtr(raw json.RawMessage) *time.Time {
	s, ok := asText(raw)
	if !ok {
		return nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return nil
	}
	return &t
}

func truncateRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func parseHints(raw json.RawMessage) []Hint {
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	var out []Hint
	for _, it := range items {
		if len(out) == maxHints {
			break
		}
		o := object(it)
		if o == nil {
			continue
		}
		text, _ := asText(o["text"])
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		typ, _ := asText(o["typ"])
		level, ok := asInt(o["stufe"])
		if !ok || level < 1 || level > 3 {
			level = 1
		}
		out = append(out, Hint{Type: strings.ToLower(strings.TrimSpace(typ)), Level: level, Text: truncateRunes(text, maxHintText)})
	}
	return out
}

func parseDishwasher(raw json.RawMessage) *Dishwasher {
	o := object(raw)
	zustand, _ := asText(o["zustand"])
	d := &Dishwasher{}
	switch zustand {
	case "laeuft":
		d.State = "running"
	case "fertig":
		d.State = "done"
	default:
		return nil
	}
	d.EndsAt = timePtr(o["ende"])
	if f, ok := asFloat(o["fortschritt"]); ok {
		p := int(math.Min(100, math.Max(0, math.Round(f))))
		d.Progress = &p
	}
	return d
}

func parseOven(raw json.RawMessage) *Oven {
	o := object(raw)
	zustand, _ := asText(o["zustand"])
	ov := &Oven{}
	switch zustand {
	case "an":
		ov.State = "on"
	case "heiss", "heiß":
		ov.State = "hot"
	default:
		return nil
	}
	ov.Temperature = floatPtr(o["temperatur"])
	return ov
}

func parseDoorbell(raw json.RawMessage, now time.Time) *time.Time {
	t := timePtr(raw)
	if t == nil || now.Sub(*t) > doorbellValid {
		return nil
	}
	return t
}

func parseRooms(raw json.RawMessage) []Room {
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	var out []Room
	for _, it := range items {
		if len(out) == maxRooms {
			break
		}
		o := object(it)
		if o == nil {
			continue
		}
		name, _ := asText(o["name"])
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		r := Room{Name: truncateRunes(name, maxRoomName), Current: floatPtr(o["ist"]), Target: floatPtr(o["soll"])}
		status, _ := asText(o["status"])
		switch status {
		case "fenster":
			r.Status = "window"
		case "boost":
			r.Status = "boost"
		case "stoerung":
			r.Status = "fault"
		}
		switch modus, _ := asText(o["modus"]); modus {
		case "auto":
			r.Mode = "auto"
		case "manuell":
			r.Mode = "manual"
		case "aus":
			r.Mode = "off"
		}
		r.OverrideUntil = timePtr(o["override_bis"])
		r.Heating, _ = asBool(o["heizt"])
		r.Boost, _ = asBool(o["boost"])
		r.Window, _ = asBool(o["fenster"])
		r.Fault, _ = asBool(o["stoerung"])
		r.Boost = r.Boost || r.Status == "boost"
		r.Window = r.Window || r.Status == "window"
		r.Fault = r.Fault || r.Status == "fault"
		out = append(out, r)
	}
	return out
}

func parseHeatingPresence(raw json.RawMessage) string {
	switch a, _ := asText(object(raw)["anwesenheit"]); a {
	case "zuhause":
		return "home"
	case "weg":
		return "away"
	case "gast":
		return "guest"
	case "aus":
		return "off"
	}
	return ""
}

func parseHotWater(raw json.RawMessage) *HotWater {
	o := object(raw)
	if o == nil {
		return nil
	}
	ready, ok := asBool(o["bereit"])
	if !ok {
		ready = true // a missing flag must not raise a false alarm
	}
	return &HotWater{Temperature: floatPtr(o["temperatur"]), Ready: ready}
}

// text reads a trimmed, shortened string; anything else is "".
func text(raw json.RawMessage, n int) string {
	s, _ := asText(raw)
	return truncateRunes(strings.TrimSpace(s), n)
}

// nonNegative reads a finite number >= 0.
func nonNegative(raw json.RawMessage) *float64 {
	if f := floatPtr(raw); f != nil && *f >= 0 {
		return f
	}
	return nil
}

func parseMusic(raw json.RawMessage) []Playback {
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	var out []Playback
	for _, it := range items {
		if len(out) == maxPlaybacks {
			break
		}
		o := object(it)
		if o == nil {
			continue
		}
		p := Playback{
			Title:  text(o["titel"], maxPlayText),
			Artist: text(o["kuenstler"], maxPlayText),
			Album:  text(o["album"], maxPlayText),
			Source: text(o["quelle"], maxPlaySource),
			Kind:   KindTrack,
			Since:  timePtr(o["seit"]),
			Cover:  text(o["bild"], maxCoverPath+1), // one more than allowed, so that a longer path stays invalid
		}
		switch z, _ := asText(o["zustand"]); z {
		case "spielt":
			p.State = PlayPlaying
		case "pausiert":
			p.State = PlayPaused
		default:
			continue
		}
		var rooms []json.RawMessage
		_ = json.Unmarshal(o["raeume"], &rooms)
		for _, r := range rooms {
			if len(p.Rooms) == maxPlayRooms {
				break
			}
			if name := text(r, maxPlayRoomName); name != "" {
				p.Rooms = append(p.Rooms, name)
			}
		}
		if art, _ := asText(o["art"]); art == "live" {
			p.Kind = KindLive
		} else {
			p.Duration, p.Position, p.PositionAt = nonNegative(o["dauer"]), nonNegative(o["position"]), timePtr(o["position_stand"])
		}
		out = append(out, p)
	}
	return out
}
