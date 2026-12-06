package settings

// Messages of the music field errors.
const (
	msgMusicMaxHeight = "Erlaubt sind 320 bis 2560 Pixel."
	msgMusicHide      = "Erlaubt sind 0 bis 240 Minuten."
)

const (
	minMusicHeight       = 320
	maxMusicHeight       = 2560
	maxMusicPausedMinute = 240
)

// MusicSettings configure the music module. What plays comes from the Home
// Assistant sensor, so there is nothing secret here.
type MusicSettings struct {
	// MaxHeight is the highest height of the module in CSS pixels; it fills
	// the width of its region and is square, at most this high.
	MaxHeight int `json:"maxHeight"`
	// PausedHideMinutes is how long paused playback stays; 0 hides it at once.
	PausedHideMinutes int `json:"pausedHideMinutes"`
}

func defaultMusic() MusicSettings {
	return MusicSettings{MaxHeight: 720, PausedHideMinutes: 15}
}

func (m MusicSettings) validate(errs map[string]string) {
	if m.MaxHeight < minMusicHeight || m.MaxHeight > maxMusicHeight {
		errs["music.maxHeight"] = msgMusicMaxHeight
	}
	if m.PausedHideMinutes < 0 || m.PausedHideMinutes > maxMusicPausedMinute {
		errs["music.pausedHideMinutes"] = msgMusicHide
	}
}
