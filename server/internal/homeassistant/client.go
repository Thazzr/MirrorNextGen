package homeassistant

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

// maxBody bounds the response read.
const maxBody = 1 << 20

// Config is the part of the settings the service needs.
type Config struct {
	URL, Token, EntityID string
	DisplayOffWhenAway   bool
	RefreshSeconds       int
}

// Configured reports whether Home Assistant is queried.
func (c Config) Configured() bool { return c.URL != "" && c.Token != "" }

// Client fetches the sensor state.
type Client struct{ http *http.Client }

// NewClient returns a Client; a nil h means a client with a 5 s timeout. The
// client never follows redirects, so the token cannot reach another target.
func NewClient(h *http.Client) *Client {
	if h == nil {
		h = &http.Client{Timeout: 5 * time.Second}
	}
	cp := *h
	cp.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{http: &cp}
}

// Fetch reads and parses the sensor. Every error is an *Error.
func (c *Client) Fetch(ctx context.Context, cfg Config, now time.Time) (State, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.URL+"/api/states/"+cfg.EntityID, nil)
	if err != nil {
		// The cause would print the URL.
		return State{}, &Error{Kind: KindUnreachable, Message: MsgUnreachable, cause: errors.New("build request")}
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err // url.Error would print the request URL
		}
		return State{}, &Error{Kind: KindUnreachable, Message: MsgUnreachable, cause: err}
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return State{}, &Error{Kind: KindUnauthorized, Message: MsgUnauthorized}
	case http.StatusNotFound:
		return State{}, &Error{Kind: KindNotFound, Message: MsgNotFound(cfg.EntityID)}
	default:
		return State{}, &Error{Kind: KindUnreachable, Message: MsgStatus(resp.StatusCode),
			cause: fmt.Errorf("unexpected status %d", resp.StatusCode)}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return State{}, &Error{Kind: KindUnreachable, Message: MsgUnreachable, cause: fmt.Errorf("read body: %w", err)}
	}
	st, err := Parse(body, now)
	if err != nil {
		var e *Error
		if errors.As(err, &e) {
			return st, e
		}
		return st, invalid(MsgInvalid)
	}
	return st, nil
}
