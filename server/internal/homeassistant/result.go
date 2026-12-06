package homeassistant

import "time"

// Result is the state after the last fetch.
type Result struct {
	FetchedAt time.Time     // end of the last fetch; zero = never
	Interval  time.Duration // polling interval at that time
	OK        bool
	Version   int
	Away      bool
	Err       *Error // set when !OK
	// Data is the last good data; it may stem from an earlier fetch.
	Data   *Data
	DataAt time.Time // when Data was fetched
}

// maxAge is how long a fetch counts as current: twice the interval, at
// least 2 minutes (at the default 30 s exactly 2 minutes). A shorter limit
// would make every result stale between two fetches of a long interval.
func maxAge(interval time.Duration) time.Duration {
	return max(2*time.Minute, 2*interval)
}

// Present reports whether somebody counts as home. It is false only for a
// current, successful, version-1 result that says "away"; an unreachable
// Home Assistant, bad data or a stale result keep the monitor on.
func Present(last Result, now time.Time) bool {
	if last.OK && last.Version == supportedVersion && last.Away &&
		now.Sub(last.FetchedAt) <= maxAge(last.Interval) {
		return false
	}
	return true
}

// View is what the dashboard gets.
type View struct {
	Data      *Data
	UpdatedAt time.Time
	Error     string
}

// ViewOf decides what the dashboard shows (a function named View would clash
// with the type). Data stays visible while it is current, so a single failed
// fetch does not empty the widget.
func ViewOf(last Result, now time.Time) View {
	switch {
	case last.Data != nil && now.Sub(last.DataAt) <= maxAge(last.Interval):
		return View{Data: last.Data, UpdatedAt: last.DataAt}
	case last.Err != nil:
		return View{Error: last.Err.Message}
	case last.Data != nil:
		return View{Error: MsgStale}
	}
	return View{}
}
