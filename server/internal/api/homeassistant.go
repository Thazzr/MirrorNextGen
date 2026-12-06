package api

import (
	"context"
	"errors"

	"github.com/thazzr/mirrornextgen/server/internal/homeassistant"
	"github.com/thazzr/mirrornextgen/server/internal/settings"
)

const (
	msgHAMissingURL   = "Gib eine Adresse ein."
	msgHAMissingToken = "Gib ein Token ein."
	msgHAConnectedYes = "Verbunden – jemand ist zuhause."
	msgHAConnectedNo  = "Verbunden – niemand ist zuhause."
)

func toHomeAssistantSettings(h settings.HomeAssistantSettings) HomeAssistantSettings {
	// The token stays on the server; only its presence is reported.
	return HomeAssistantSettings{
		Url:                h.URL,
		HasToken:           h.Token != "",
		EntityId:           h.EntityID,
		DisplayOffWhenAway: h.DisplayOffWhenAway,
		RefreshSeconds:     h.RefreshSeconds,
		HotWaterMin:        h.HotWaterMin,
		HotWaterMax:        h.HotWaterMax,
	}
}

func toHomeAssistantUpdate(b HomeAssistantSettingsUpdate) settings.HomeAssistantUpdate {
	return settings.HomeAssistantUpdate{
		URL:                b.Url,
		Token:              deref(b.Token),
		ClearToken:         deref(b.ClearToken),
		EntityID:           b.EntityId,
		DisplayOffWhenAway: b.DisplayOffWhenAway,
		RefreshSeconds:     b.RefreshSeconds,
		HotWaterMin:        b.HotWaterMin,
		HotWaterMax:        b.HotWaterMax,
	}
}

// GetHomeAssistantSettings returns the Home Assistant settings without the token.
func (s *Server) GetHomeAssistantSettings(_ context.Context, _ GetHomeAssistantSettingsRequestObject) (GetHomeAssistantSettingsResponseObject, error) {
	return GetHomeAssistantSettings200JSONResponse(toHomeAssistantSettings(s.settings.Get().HomeAssistant)), nil
}

// UpdateHomeAssistantSettings stores new settings and has the poller start
// over with them.
func (s *Server) UpdateHomeAssistantSettings(_ context.Context, request UpdateHomeAssistantSettingsRequestObject) (UpdateHomeAssistantSettingsResponseObject, error) {
	stored, errs, err := s.settings.UpdateHomeAssistant(toHomeAssistantUpdate(*request.Body))
	if err != nil {
		return nil, err
	}
	if errs != nil {
		return UpdateHomeAssistantSettings400ApplicationProblemPlusJSONResponse{BadRequestApplicationProblemPlusJSONResponse(badRequest(errs))}, nil
	}
	if s.homeassistant != nil {
		s.homeassistant.Apply()
	}
	return UpdateHomeAssistantSettings200JSONResponse(toHomeAssistantSettings(stored)), nil
}

// TestHomeAssistant fetches the sensor once with the sent values. It stores
// nothing and leaves the poller's state alone.
func (s *Server) TestHomeAssistant(ctx context.Context, request TestHomeAssistantRequestObject) (TestHomeAssistantResponseObject, error) {
	draft, errs := s.settings.DraftHomeAssistant(toHomeAssistantUpdate(*request.Body))
	if errs == nil {
		errs = map[string]string{}
		if draft.URL == "" {
			errs["url"] = msgHAMissingURL
		}
		if draft.Token == "" {
			errs["token"] = msgHAMissingToken
		}
		if len(errs) == 0 {
			errs = nil
		}
	}
	if errs != nil {
		return TestHomeAssistant400ApplicationProblemPlusJSONResponse{BadRequestApplicationProblemPlusJSONResponse(badRequest(errs))}, nil
	}
	st, err := s.homeassistant.Test(ctx, homeassistant.Config{
		URL:                draft.URL,
		Token:              draft.Token,
		EntityID:           draft.EntityID,
		DisplayOffWhenAway: draft.DisplayOffWhenAway,
		RefreshSeconds:     draft.RefreshSeconds,
	})
	if err != nil {
		var e *homeassistant.Error
		if !errors.As(err, &e) {
			e = &homeassistant.Error{Kind: homeassistant.KindInvalid, Message: homeassistant.MsgInvalid}
		}
		kind := HomeAssistantTestResultErrorKind(e.Kind)
		return TestHomeAssistant200JSONResponse{Ok: false, ErrorKind: &kind, Message: e.Message}, nil
	}
	present := !st.Away
	msg := msgHAConnectedYes
	if !present {
		msg = msgHAConnectedNo
	}
	return TestHomeAssistant200JSONResponse{Ok: true, Present: &present, Message: msg}, nil
}

// GetDashboardHomeAssistant gives the dashboard what Home Assistant reported.
func (s *Server) GetDashboardHomeAssistant(_ context.Context, _ GetDashboardHomeAssistantRequestObject) (GetDashboardHomeAssistantResponseObject, error) {
	out := GetDashboardHomeAssistant200JSONResponse{Hints: []HomeAssistantHint{}, Rooms: []HomeAssistantRoom{}}
	if s.homeassistant == nil || !s.settings.Get().HomeAssistant.Configured() {
		return out, nil
	}
	out.Configured = true
	v := homeassistant.ViewOf(s.homeassistant.Last(), s.now())
	if v.Error != "" {
		out.Error = &v.Error
	}
	d := v.Data
	if d == nil {
		return out, nil
	}
	at := v.UpdatedAt
	out.UpdatedAt = &at
	for _, h := range d.Hints {
		out.Hints = append(out.Hints, HomeAssistantHint{Type: h.Type, Level: h.Level, Text: h.Text})
	}
	if k := d.Dishwasher; k != nil {
		out.Dishwasher = &HomeAssistantDishwasher{State: HomeAssistantDishwasherState(k.State), EndsAt: k.EndsAt, Progress: k.Progress}
	}
	if o := d.Oven; o != nil {
		out.Oven = &HomeAssistantOven{State: HomeAssistantOvenState(o.State), Temperature: o.Temperature}
	}
	out.DoorbellAt = d.Doorbell
	for _, r := range d.Rooms {
		room := HomeAssistantRoom{
			Name: r.Name, Current: r.Current, Target: r.Target, OverrideUntil: r.OverrideUntil,
			Heating: r.Heating, Boost: r.Boost, Window: r.Window, Fault: r.Fault,
		}
		if r.Mode != "" {
			m := HomeAssistantRoomMode(r.Mode)
			room.Mode = &m
		}
		if r.Status != "" {
			st := HomeAssistantRoomStatus(r.Status)
			room.Status = &st
		}
		out.Rooms = append(out.Rooms, room)
	}
	if w := d.HotWater; w != nil {
		out.HotWater = &HomeAssistantHotWater{Ready: w.Ready, Temperature: w.Temperature}
		if w.Temperature != nil {
			// The stored scale applies at once, without a new fetch.
			ha := s.settings.Get().HomeAssistant
			level := homeassistant.HotWaterLevel(*w.Temperature, ha.HotWaterMin, ha.HotWaterMax)
			out.HotWater.Level = &level
		}
	}
	if d.HeatingPresence != "" {
		p := HomeAssistantHeatingPresence(d.HeatingPresence)
		out.Heating = &HomeAssistantHeating{Presence: &p}
	}
	return out, nil
}
