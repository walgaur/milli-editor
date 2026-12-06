package tray

import (
	"bytes"
	_ "embed"
	"image"
	"image/color"
	"image/png"
	"math"
	"sync"
)

// The top-bar icon: Milli's mark (an m and a text cursor) in white, the cursor in the state's
// colour. Made from SVG by scripts/make-icons.sh.
var (
	//go:embed icons/tray-running.png
	iconRunning []byte
	//go:embed icons/tray-stopped.png
	iconStopped []byte
	//go:embed icons/tray-error.png
	iconError []byte
	//go:embed icons/tray-busy.png
	iconBusy []byte
)

// menuIcons are drawn on first use (not for every milli command): the status dots, in the
// same colours as the icon's cursor, and a program's Stop square. Stopped is grey and
// darker than the green, so the two differ in lightness, not just hue.
var menuIcons = sync.OnceValue(func() map[string][]byte {
	return map[string][]byte{
		"running": dotPNG(0x3f, 0xb9, 0x50),    // green
		"stopped": dotPNG(0x6e, 0x76, 0x81),    // grey
		"error":   dotPNG(0xf2, 0x61, 0x5f),    // red: failed to start
		"busy":    dotPNG(0xe3, 0xb3, 0x41),    // amber: starting or stopping
		"stop":    squarePNG(0xf2, 0x61, 0x5f), // red: a running program's Stop
	}
})

// dot is the status dot for a look's name.
func dot(name string) []byte { return menuIcons()[name] }

// icon is a menu icon by name ("stop").
func icon(name string) []byte { return menuIcons()[name] }

// dotPNG draws a small filled circle (the menu's status dot) as a PNG, with a soft edge.
func dotPNG(r, g, b uint8) []byte {
	const size = 16
	const radius = 5.0
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	c := float64(size) / 2
	for y := range size {
		for x := range size {
			d := math.Hypot(float64(x)+0.5-c, float64(y)+0.5-c)
			alpha := math.Max(0, math.Min(1, radius+0.5-d)) // 1 inside, fading over a pixel
			img.SetNRGBA(x, y, color.NRGBA{R: r, G: g, B: b, A: uint8(alpha * 255)})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

// squarePNG draws a small rounded square (a stop icon) as a PNG.
func squarePNG(r, g, b uint8) []byte {
	const size = 16
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	const lo, hi, corner = 3.5, 12.5, 1.5
	for y := range size {
		for x := range size {
			px, py := float64(x)+0.5, float64(y)+0.5
			// Distance outside a rounded rectangle, for a soft edge.
			dx := math.Max(math.Max(lo+corner-px, px-(hi-corner)), 0)
			dy := math.Max(math.Max(lo+corner-py, py-(hi-corner)), 0)
			d := math.Hypot(dx, dy) - corner
			alpha := math.Max(0, math.Min(1, 0.5-d))
			img.SetNRGBA(x, y, color.NRGBA{R: r, G: g, B: b, A: uint8(alpha * 255)})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}
