package homeassistant

import (
	"testing"
	"time"
)

func TestPresent(t *testing.T) {
	away := func(age, interval time.Duration) Result {
		return Result{OK: true, Version: 1, Away: true, FetchedAt: testNow.Add(-age), Interval: interval}
	}
	tests := []struct {
		name string
		last Result
		want bool
	}{
		{"fresh away", away(5*time.Second, 30*time.Second), false},
		{"fresh home", Result{OK: true, Version: 1, FetchedAt: testNow, Interval: 30 * time.Second}, true},
		{"away 2 min", away(2*time.Minute, 30*time.Second), false},
		{"away 2 min 1 s", away(2*time.Minute+time.Second, 30*time.Second), true},
		{"interval 300 s, 4 min", away(4*time.Minute, 300*time.Second), false},
		{"interval 300 s, 10 min 1 s", away(10*time.Minute+time.Second, 300*time.Second), true},
		{"last fetch failed", Result{OK: false, Version: 1, Away: true, FetchedAt: testNow, Interval: 30 * time.Second}, true},
		{"version 2", Result{OK: true, Version: 2, Away: true, FetchedAt: testNow, Interval: 30 * time.Second}, true},
		{"never fetched", Result{}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Present(tt.last, testNow); got != tt.want {
				t.Errorf("Present = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestViewOf(t *testing.T) {
	data := &Data{Hints: []Hint{{"a", 1, "t"}}}
	fail := &Error{Kind: KindUnauthorized, Message: MsgUnauthorized}
	iv := 30 * time.Second
	tests := []struct {
		name string
		last Result
		data bool
		err  string
		at   time.Time
	}{
		{"fresh", Result{OK: true, Data: data, DataAt: testNow.Add(-10 * time.Second), Interval: iv}, true, "", testNow.Add(-10 * time.Second)},
		{"failed but data fresh", Result{Err: fail, Data: data, DataAt: testNow.Add(-time.Minute), Interval: iv}, true, "", testNow.Add(-time.Minute)},
		{"stale with error", Result{Err: fail, Data: data, DataAt: testNow.Add(-3 * time.Minute), Interval: iv}, false, MsgUnauthorized, time.Time{}},
		{"stale without error", Result{OK: true, Data: data, DataAt: testNow.Add(-3 * time.Minute), Interval: iv}, false, MsgStale, time.Time{}},
		{"error without data", Result{Err: fail, Interval: iv}, false, MsgUnauthorized, time.Time{}},
		{"never fetched", Result{}, false, "", time.Time{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			v := ViewOf(tt.last, testNow)
			if (v.Data != nil) != tt.data || v.Error != tt.err || !v.UpdatedAt.Equal(tt.at) {
				t.Errorf("view = %+v", v)
			}
		})
	}
}
