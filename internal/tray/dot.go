package tray

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
)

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
