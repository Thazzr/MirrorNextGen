package display

import (
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func newController(t *testing.T, s Schedule, c *clock) *Controller {
	t.Helper()
	return NewController(Options{Schedule: func() Schedule { return s }, Now: c.now, Location: berlin(t)})
}

func TestStatusAlwaysOn(t *testing.T) {
	c := &clock{local(t, "2026-11-14 12:00:00")}
	for _, s := range []Schedule{
		{Enabled: false, OffTime: "23:00", OnTime: "06:00"},
		{Enabled: true, OffTime: "07:00", OnTime: "07:00"},
	} {
		st := newController(t, s, c).Status()
		if !st.PowerOn || st.Reason != ReasonAlways || st.NextSwitchAt != nil {
			t.Errorf("%+v: status = %+v", s, st)
		}
		if st.TimeZone != "Europe/Berlin" || !st.Now.Equal(c.t) {
			t.Errorf("zone/now = %q %v", st.TimeZone, st.Now)
		}
	}
}

func TestStatusFollowsSchedule(t *testing.T) {
	s := Schedule{Enabled: true, OffTime: "23:00", OnTime: "06:00"}
	c := &clock{local(t, "2026-11-14 12:00:00")}
	ctl := newController(t, s, c)

	st := ctl.Status()
	if !st.PowerOn || st.Reason != ReasonSchedule || st.NextSwitchAt == nil || st.NextSwitchOn ||
		!st.NextSwitchAt.Equal(local(t, "2026-11-14 23:00:00")) {
		t.Errorf("daytime status = %+v", st)
	}
	c.t = local(t, "2026-11-15 01:00:00")
	st = ctl.Status()
	if st.PowerOn || st.Reason != ReasonSchedule || !st.NextSwitchOn || !st.NextSwitchAt.Equal(local(t, "2026-11-15 06:00:00")) {
		t.Errorf("night status = %+v", st)
	}
	if ctl.PowerOn() {
		t.Error("PowerOn() true at night")
	}
}

func TestTestOffExpiresAndExtends(t *testing.T) {
	c := &clock{local(t, "2026-11-14 12:00:00")}
	ctl := newController(t, Schedule{}, c)
	if !ctl.PowerOn() {
		t.Fatal("off before the test")
	}

	st := ctl.TestOff()
	if st.PowerOn || st.Reason != ReasonTest {
		t.Fatalf("status right after TestOff = %+v", st)
	}
	c.t = c.t.Add(9 * time.Second)
	if ctl.PowerOn() {
		t.Error("on again after 9 s")
	}
	// A second call restarts the ten seconds.
	ctl.TestOff()
	c.t = c.t.Add(9 * time.Second)
	if ctl.PowerOn() {
		t.Error("second call did not extend the override")
	}
	c.t = c.t.Add(time.Second) // 10 s after the second call
	st = ctl.Status()
	if !st.PowerOn || st.Reason != ReasonAlways {
		t.Errorf("status after expiry = %+v", st)
	}
}

func TestTestOffFallsBackToTheScheduleAfterwards(t *testing.T) {
	s := Schedule{Enabled: true, OffTime: "23:00", OnTime: "06:00"}
	c := &clock{local(t, "2026-11-15 01:00:00")} // schedule says off
	ctl := newController(t, s, c)
	ctl.TestOff()
	if st := ctl.Status(); st.PowerOn || st.Reason != ReasonTest {
		t.Fatalf("during the test: %+v", st)
	}
	c.t = c.t.Add(TestOffDuration)
	if st := ctl.Status(); st.PowerOn || st.Reason != ReasonSchedule {
		t.Errorf("after the test the schedule must apply again: %+v", st)
	}
}

func TestStatusAbsence(t *testing.T) {
	night := Schedule{Enabled: true, OffTime: "23:00", OnTime: "06:00"}
	tests := []struct {
		name       string
		sched      Schedule
		now        string
		absent     func() bool
		testOff    bool
		wantOn     bool
		wantReason Reason
		wantNext   string // "" = none
	}{
		{"absent without schedule", Schedule{}, "2026-11-14 12:00:00", func() bool { return true }, false, false, ReasonAbsent, ""},
		{"absent during schedule off", night, "2026-11-15 01:00:00", func() bool { return true }, false, false, ReasonSchedule, "2026-11-15 06:00:00"},
		{"absent while schedule says on", night, "2026-11-14 12:00:00", func() bool { return true }, false, false, ReasonAbsent, "2026-11-14 23:00:00"},
		{"test off beats absence", night, "2026-11-14 12:00:00", func() bool { return true }, true, false, ReasonTest, "2026-11-14 23:00:00"},
		{"not absent", night, "2026-11-14 12:00:00", func() bool { return false }, false, true, ReasonSchedule, "2026-11-14 23:00:00"},
		{"nil Absent", Schedule{}, "2026-11-14 12:00:00", nil, false, true, ReasonAlways, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := &clock{local(t, tt.now)}
			ctl := NewController(Options{Schedule: func() Schedule { return tt.sched }, Now: c.now, Location: berlin(t), Absent: tt.absent})
			if tt.testOff {
				ctl.TestOff()
			}
			st := ctl.Status()
			if st.PowerOn != tt.wantOn || st.Reason != tt.wantReason {
				t.Fatalf("status = on %v reason %q, want %v %q", st.PowerOn, st.Reason, tt.wantOn, tt.wantReason)
			}
			switch {
			case tt.wantNext == "" && st.NextSwitchAt != nil:
				t.Errorf("NextSwitchAt = %v, want none", st.NextSwitchAt)
			case tt.wantNext != "" && (st.NextSwitchAt == nil || !st.NextSwitchAt.Equal(local(t, tt.wantNext))):
				t.Errorf("NextSwitchAt = %v, want %s", st.NextSwitchAt, tt.wantNext)
			}
		})
	}
}

func TestAbsentIsNotAskedWhenMonitorIsAlreadyOff(t *testing.T) {
	c := &clock{local(t, "2026-11-15 01:00:00")}
	asked := false
	ctl := NewController(Options{
		Schedule: func() Schedule { return Schedule{Enabled: true, OffTime: "23:00", OnTime: "06:00"} },
		Now:      c.now, Location: berlin(t),
		Absent: func() bool { asked = true; return true },
	})
	ctl.Status()
	if asked {
		t.Error("Absent called although the schedule already switches off")
	}
}
