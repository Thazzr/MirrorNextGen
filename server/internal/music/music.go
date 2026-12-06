// Package music decides which playbacks the dashboard shows and keeps their
// cover pictures for as long as they are shown. What plays comes from the
// Home Assistant sensor (package homeassistant); this package holds no
// token and talks to no one itself.
package music

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"github.com/thazzr/mirrornextgen/server/internal/homeassistant"
)

// MaxItems is how many playbacks the dashboard has room for.
const MaxItems = 4

// ErrNotFound means no shown playback has a cover with this id.
var ErrNotFound = errors.New("music: unknown cover id")

// Visible picks what the dashboard shows. Playing items always stay; paused
// ones go once they have been paused for longer than pausedHideMinutes (0
// removes them all; a paused item without a start time stays otherwise).
// At most MaxItems remain, in the order Home Assistant delivered.
func Visible(items []homeassistant.Playback, now time.Time, pausedHideMinutes int) []homeassistant.Playback {
	limit := time.Duration(pausedHideMinutes) * time.Minute
	out := make([]homeassistant.Playback, 0, MaxItems)
	for _, it := range items {
		if it.State == homeassistant.PlayPaused {
			if pausedHideMinutes == 0 || (it.Since != nil && now.Sub(*it.Since) > limit) {
				continue
			}
		}
		out = append(out, it)
		if len(out) == MaxItems {
			break
		}
	}
	return out
}

// CoverID is the public name of a cover: the hash of Home Assistant's path,
// which itself carries a token and never leaves the server.
func CoverID(path string) string {
	sum := sha256.Sum256([]byte(path))
	return hex.EncodeToString(sum[:])
}

// Loader fetches the picture behind a path.
type Loader func(ctx context.Context, path string) (homeassistant.CoverImage, error)

// Cache keeps the covers of the shown playbacks: it knows the id -> path
// pairs of the latest dashboard poll and drops a picture once its id is no
// longer shown, so a picture lives as long as its title (at most MaxItems).
type Cache struct {
	load Loader

	mu     sync.Mutex
	paths  map[string]string
	images map[string]homeassistant.CoverImage
}

// NewCache returns a Cache that loads misses with load.
func NewCache(load Loader) *Cache {
	return &Cache{load: load, paths: map[string]string{}, images: map[string]homeassistant.CoverImage{}}
}

// Register replaces the known covers by those of paths and returns their ids
// in the same order. Pictures of other ids are dropped.
func (c *Cache) Register(paths []string) []string {
	ids := make([]string, len(paths))
	known := make(map[string]string, len(paths))
	for i, p := range paths {
		ids[i] = CoverID(p)
		known[ids[i]] = p
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.paths = known
	for id := range c.images {
		if _, ok := known[id]; !ok {
			delete(c.images, id)
		}
	}
	return ids
}

// Get returns the cover with this id: from the cache, else loaded and kept.
// An unknown id is ErrNotFound; a failed load is not cached.
func (c *Cache) Get(ctx context.Context, id string) (homeassistant.CoverImage, error) {
	c.mu.Lock()
	path, ok := c.paths[id]
	img, cached := c.images[id]
	c.mu.Unlock()
	switch {
	case !ok:
		return homeassistant.CoverImage{}, ErrNotFound
	case cached:
		return img, nil
	}
	img, err := c.load(ctx, path)
	if err != nil {
		return homeassistant.CoverImage{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	// A poll may have dropped the id while the picture was on its way.
	if c.paths[id] == path {
		c.images[id] = img
	}
	return img, nil
}
