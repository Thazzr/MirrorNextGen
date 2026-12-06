package homeassistant

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
)

const (
	// coverPrefix is the only part of Home Assistant the mirror fetches
	// pictures from.
	coverPrefix = "/api/media_player_proxy/"
	// maxCover bounds a picture; the cache holds up to four of them.
	maxCover = 2 << 20
)

// coverTimeout bounds the whole fetch, whatever client is injected. A
// variable so a test can shorten it.
var coverTimeout = 5 * time.Second

// CoverImage is a fetched cover picture.
type CoverImage struct {
	Data        []byte
	ContentType string // media type without parameters, always image/*
}

// Cover errors carry fixed texts: neither the address, the path (it holds a
// token) nor the bearer token may appear in one.
var (
	ErrCoverPath      = errors.New("home assistant cover: invalid path")
	ErrCoverRequest   = errors.New("home assistant cover: request failed")
	ErrCoverTimeout   = errors.New("home assistant cover: timeout")
	ErrCoverNotImage  = errors.New("home assistant cover: not an image")
	ErrCoverTooLarge  = errors.New("home assistant cover: too large")
	ErrCoverNotConfig = errors.New("home assistant cover: not configured")
)

// ValidCoverPath reports whether p is a picture path the mirror may fetch
// with its token: a path below /api/media_player_proxy/ with no scheme or
// host, no ".." segment (also not percent-encoded), and no backslash, "#",
// whitespace or control character anywhere. The query part stays as it is.
func ValidCoverPath(p string) bool {
	if len(p) > maxCoverPath || !strings.HasPrefix(p, coverPrefix) {
		return false
	}
	bad := func(r rune) bool { return r == '\\' || r == '#' || unicode.IsSpace(r) || unicode.IsControl(r) }
	if strings.ContainsFunc(p, bad) {
		return false
	}
	pathPart, _, _ := strings.Cut(p, "?")
	decoded, err := url.PathUnescape(pathPart)
	if err != nil || strings.ContainsFunc(decoded, bad) {
		return false
	}
	for _, s := range []string{pathPart, decoded} {
		for seg := range strings.SplitSeq(s, "/") {
			if seg == ".." {
				return false
			}
		}
	}
	return true
}

// Cover fetches a picture from Home Assistant. path is the relative path
// from the data (checked here again); the query goes out byte for byte.
func (c *Client) Cover(ctx context.Context, cfg Config, path string) (CoverImage, error) {
	if !ValidCoverPath(path) {
		return CoverImage{}, ErrCoverPath
	}
	ctx, cancel := context.WithTimeout(ctx, coverTimeout)
	defer cancel()
	base, err := url.Parse(cfg.URL)
	if err != nil || base.Host == "" {
		return CoverImage{}, ErrCoverRequest
	}
	_, query, _ := strings.Cut(path, "?")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(cfg.URL, "/")+path, nil)
	if err != nil {
		return CoverImage{}, ErrCoverRequest
	}
	if req.URL.Host != base.Host || req.URL.Scheme != base.Scheme || req.URL.RawQuery != query {
		return CoverImage{}, ErrCoverPath
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	resp, err := c.http.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return CoverImage{}, ErrCoverTimeout
		}
		var ue *url.Error
		if errors.As(err, &ue) && ue.Timeout() {
			return CoverImage{}, ErrCoverTimeout
		}
		return CoverImage{}, ErrCoverRequest
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return CoverImage{}, fmt.Errorf("home assistant cover: status %d", resp.StatusCode)
	}
	mt, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || !strings.HasPrefix(mt, "image/") {
		return CoverImage{}, ErrCoverNotImage
	}
	if resp.ContentLength > maxCover {
		return CoverImage{}, ErrCoverTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxCover+1))
	if err != nil {
		return CoverImage{}, ErrCoverRequest
	}
	if len(data) > maxCover {
		return CoverImage{}, ErrCoverTooLarge
	}
	return CoverImage{Data: data, ContentType: mt}, nil
}
