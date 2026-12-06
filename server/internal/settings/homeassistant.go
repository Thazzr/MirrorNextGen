package settings

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Messages of the Home Assistant field errors.
const (
	msgHAURL       = "Erlaubt ist eine Adresse mit http:// oder https:// und Rechner, ohne Pfad, z. B. http://10.10.20.10:8123."
	msgHAURLLength = "Höchstens 2000 Zeichen."
	msgHAToken     = "Das Token darf höchstens 1000 Zeichen und keine Leerzeichen enthalten."
	msgHAEntity    = "Erlaubt ist eine Sensor-ID wie sensor.spiegel (Kleinbuchstaben, Ziffern, Unterstrich)."
	msgHARefresh   = "Erlaubt sind 10 bis 300 Sekunden."
	msgHAReenter   = "Für eine neue Adresse gib das Token erneut ein."
)

const (
	// DefaultHomeAssistantEntity is the sensor the mirror reads while none is set.
	DefaultHomeAssistantEntity = "sensor.spiegel"
	maxHAToken                 = 1000
	maxHAEntity                = 255
	minHARefresh               = 10
	maxHARefresh               = 300
)

var haEntityPattern = regexp.MustCompile(`^sensor\.[a-z0-9_]+$`)

// HomeAssistantSettings configure the Home Assistant module. The token is a
// secret: stored here, never sent to a client.
type HomeAssistantSettings struct {
	// URL is scheme://host[:port] of Home Assistant; "" switches the module off.
	URL      string `json:"url"`
	Token    string `json:"token"`
	EntityID string `json:"entityId"`
	// DisplayOffWhenAway lets the monitor go off while nobody is home.
	DisplayOffWhenAway bool `json:"displayOffWhenAway"`
	RefreshSeconds     int  `json:"refreshSeconds"`
}

func defaultHomeAssistant() HomeAssistantSettings {
	return HomeAssistantSettings{EntityID: DefaultHomeAssistantEntity, RefreshSeconds: 30}
}

// Configured reports whether Home Assistant is queried: address and token set.
func (h HomeAssistantSettings) Configured() bool { return h.URL != "" && h.Token != "" }

func hasSpaceOrControl(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

// ValidHomeAssistantURL accepts an http(s) address with a host and nothing
// else: no credentials, path (except "/"), query or fragment. The server
// appends the API path itself.
func ValidHomeAssistantURL(raw string) bool {
	if hasSpaceOrControl(raw) || strings.ContainsAny(raw, "?#") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return false
	}
	switch u.Scheme { // url.Parse lower-cases the scheme
	case "http", "https":
	default:
		return false
	}
	return (u.Path == "" || u.Path == "/") && u.RawQuery == "" && u.Fragment == ""
}

func (h HomeAssistantSettings) validate(errs map[string]string) {
	switch {
	case h.URL == "":
	case len(h.URL) > maxURLLength:
		errs["homeassistant.url"] = msgHAURLLength
	case !ValidHomeAssistantURL(h.URL):
		errs["homeassistant.url"] = msgHAURL
	}
	// The token ends up in an HTTP header.
	if utf8.RuneCountInString(h.Token) > maxHAToken || hasSpaceOrControl(h.Token) {
		errs["homeassistant.token"] = msgHAToken
	}
	if len(h.EntityID) > maxHAEntity || !haEntityPattern.MatchString(h.EntityID) {
		errs["homeassistant.entityId"] = msgHAEntity
	}
	if h.RefreshSeconds < minHARefresh || h.RefreshSeconds > maxHARefresh {
		errs["homeassistant.refreshSeconds"] = msgHARefresh
	}
}

// HomeAssistantUpdate is a change of the Home Assistant section. An empty
// Token keeps the stored one; ClearToken deletes it.
type HomeAssistantUpdate struct {
	URL                string
	Token              string
	ClearToken         bool
	EntityID           string
	DisplayOffWhenAway bool
	RefreshSeconds     int
}

func (u HomeAssistantUpdate) apply(cur HomeAssistantSettings) (HomeAssistantSettings, map[string]string) {
	next := HomeAssistantSettings{
		URL:                strings.TrimSuffix(strings.TrimSpace(u.URL), "/"),
		Token:              cur.Token,
		EntityID:           strings.TrimSpace(u.EntityID),
		DisplayOffWhenAway: u.DisplayOffWhenAway,
		RefreshSeconds:     u.RefreshSeconds,
	}
	token := strings.TrimSpace(u.Token)
	switch {
	case u.ClearToken && token != "":
		return cur, map[string]string{"token": msgSecretConflict}
	case u.ClearToken:
		next.Token = ""
	case token != "":
		next.Token = token
	case cur.Token != "" && next.URL != "" && !strings.EqualFold(next.URL, cur.URL):
		// A stored token must never silently go to another host.
		return cur, map[string]string{"token": msgHAReenter}
	}
	return next, nil
}
