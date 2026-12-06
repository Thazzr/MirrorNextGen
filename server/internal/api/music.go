package api

import (
	"bytes"
	"context"
	"errors"
	"net/http"

	"github.com/thazzr/mirrornextgen/server/internal/homeassistant"
	"github.com/thazzr/mirrornextgen/server/internal/music"
	"github.com/thazzr/mirrornextgen/server/internal/settings"
)

func toMusicSettings(m settings.MusicSettings) MusicSettings {
	return MusicSettings{MaxHeight: m.MaxHeight, PausedHideMinutes: m.PausedHideMinutes}
}

// GetMusicSettings returns the music settings.
func (s *Server) GetMusicSettings(_ context.Context, _ GetMusicSettingsRequestObject) (GetMusicSettingsResponseObject, error) {
	return GetMusicSettings200JSONResponse(toMusicSettings(s.settings.Get().Music)), nil
}

// UpdateMusicSettings validates and stores the music settings.
func (s *Server) UpdateMusicSettings(_ context.Context, request UpdateMusicSettingsRequestObject) (UpdateMusicSettingsResponseObject, error) {
	b := request.Body
	stored, errs, err := s.settings.UpdateMusic(settings.MusicSettings{MaxHeight: b.MaxHeight, PausedHideMinutes: b.PausedHideMinutes})
	if err != nil {
		return nil, err
	}
	if errs != nil {
		return UpdateMusicSettings400ApplicationProblemPlusJSONResponse{BadRequestApplicationProblemPlusJSONResponse(badRequest(errs))}, nil
	}
	return UpdateMusicSettings200JSONResponse(toMusicSettings(stored)), nil
}

// optText turns "" into an absent field.
func optText(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// GetDashboardMusic gives the dashboard what plays. The cover paths of Home
// Assistant stay here: the response carries only opaque ids.
func (s *Server) GetDashboardMusic(_ context.Context, _ GetDashboardMusicRequestObject) (GetDashboardMusicResponseObject, error) {
	cfg := s.settings.Get()
	out := GetDashboardMusic200JSONResponse{
		MaxHeight:      cfg.Music.MaxHeight,
		RefreshSeconds: cfg.HomeAssistant.RefreshSeconds,
		Items:          []MusicItem{},
	}
	var shown []homeassistant.Playback
	if s.homeassistant != nil && cfg.HomeAssistant.Configured() {
		v := homeassistant.ViewOf(s.homeassistant.Last(), s.now())
		switch {
		case v.Error != "":
			out.Error = &v.Error
		case v.Data != nil:
			shown = music.Visible(v.Data.Music, s.now(), cfg.Music.PausedHideMinutes)
		}
	}
	// Tell the cache what is shown now, also when that is nothing, so old
	// pictures go.
	var coverPaths []string
	for _, p := range shown {
		if homeassistant.ValidCoverPath(p.Cover) {
			coverPaths = append(coverPaths, p.Cover)
		}
	}
	ids := s.musicCovers.Register(coverPaths)
	next := 0
	for _, p := range shown {
		item := MusicItem{
			Rooms:      append([]string{}, p.Rooms...),
			Title:      p.Title,
			Artist:     optText(p.Artist),
			Album:      optText(p.Album),
			Source:     optText(p.Source),
			State:      MusicItemState(p.State),
			Kind:       MusicItemKind(p.Kind),
			Since:      p.Since,
			Duration:   p.Duration,
			Position:   p.Position,
			PositionAt: p.PositionAt,
		}
		if homeassistant.ValidCoverPath(p.Cover) {
			id := ids[next]
			next++
			item.HasCover, item.CoverId = true, &id
		}
		out.Items = append(out.Items, item)
	}
	return out, nil
}

// GetMusicCover serves a cover from the cache. Every failure is a plain 404:
// the dashboard falls back to a placeholder, and the reason goes to the log
// without the path (it holds a token) or the address.
func (s *Server) GetMusicCover(ctx context.Context, request GetMusicCoverRequestObject) (GetMusicCoverResponseObject, error) {
	notFound := GetMusicCover404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, ""))}
	img, err := s.musicCovers.Get(ctx, request.CoverId)
	if err != nil {
		if !errors.Is(err, music.ErrNotFound) {
			s.logger.Warn("music cover fetch failed", "error", err.Error())
		}
		return notFound, nil
	}
	csp, sniff, cache := iconCSP, "nosniff", "private, max-age=300"
	headers := GetMusicCover200ResponseHeaders{ContentSecurityPolicy: &csp, XContentTypeOptions: &sniff, CacheControl: &cache}
	body, n := bytes.NewReader(img.Data), int64(len(img.Data))
	switch img.ContentType {
	case "image/jpeg":
		return GetMusicCover200ImagejpegResponse{Body: body, ContentLength: n, Headers: headers}, nil
	case "image/png":
		return GetMusicCover200ImagepngResponse{Body: body, ContentLength: n, Headers: headers}, nil
	case "image/webp":
		return GetMusicCover200ImagewebpResponse{Body: body, ContentLength: n, Headers: headers}, nil
	case "image/gif":
		return GetMusicCover200ImagegifResponse{Body: body, ContentLength: n, Headers: headers}, nil
	}
	// Other image types (SVG in particular) are not served.
	s.logger.Warn("music cover has an unsupported type", "type", img.ContentType)
	return notFound, nil
}
