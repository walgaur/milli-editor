package tray

import "fyne.io/systray"

// menuCache remembers what each menu item shows, so only real changes reach the panel:
// the library tells the panel the whole menu changed on every setter call, and GNOME then
// rebuilds it, closing an open submenu. Only the draw goroutine uses it; a zero menuCache
// sends everything.
type menuCache struct {
	items     map[*systray.MenuItem]*itemView
	icon, tip string // the top-bar icon's
}

type itemView struct {
	title, tooltip, icon      string
	visible, enabled, checked bool
}

// view is what an item is known to show; known is false until it's been set.
func (c *menuCache) view(it *systray.MenuItem) (v *itemView, known bool) {
	if c.items == nil {
		c.items = map[*systray.MenuItem]*itemView{}
	}
	v, known = c.items[it]
	if !known {
		v = &itemView{}
		c.items[it] = v
	}
	return v, known
}

func (c *menuCache) setTitle(it *systray.MenuItem, title string) {
	if v, known := c.view(it); !known || v.title != title {
		v.title = title
		it.SetTitle(title)
	}
}

func (c *menuCache) setTooltip(it *systray.MenuItem, tip string) {
	if v, known := c.view(it); !known || v.tooltip != tip {
		v.tooltip = tip
		it.SetTooltip(tip)
	}
}

// setIcon sets an item's icon; name tells icons apart without comparing the images.
func (c *menuCache) setIcon(it *systray.MenuItem, name string, data []byte) {
	if v, known := c.view(it); !known || v.icon != name {
		v.icon = name
		it.SetIcon(data)
	}
}

func (c *menuCache) setVisible(it *systray.MenuItem, visible bool) {
	if v, known := c.view(it); !known || v.visible != visible {
		v.visible = visible
		if visible {
			it.Show()
		} else {
			it.Hide()
		}
	}
}

func (c *menuCache) setEnabled(it *systray.MenuItem, enabled bool) {
	if v, known := c.view(it); !known || v.enabled != enabled {
		v.enabled = enabled
		if enabled {
			it.Enable()
		} else {
			it.Disable()
		}
	}
}

func (c *menuCache) setChecked(it *systray.MenuItem, checked bool) {
	if v, known := c.view(it); !known || v.checked != checked {
		v.checked = checked
		if checked {
			it.Check()
		} else {
			it.Uncheck()
		}
	}
}

// setTray sets the top-bar icon and its tooltip.
func (c *menuCache) setTray(name string, data []byte, tip string) {
	if c.icon != name {
		c.icon = name
		systray.SetIcon(data)
	}
	if c.tip != tip {
		c.tip = tip
		systray.SetTooltip(tip)
	}
}
