package auth

import (
	"fmt"
	"strings"

	"rsc.io/qr"
)

// qrQuietZone is the white border around the code (in modules) that scanners need.
const qrQuietZone = 2

// QRCode draws text as a QR code for a terminal: two rows of modules per line of text,
// with the upper half block (▀) coloured for the upper module and its background for the
// lower one. The colours are set explicitly (black on bright white), so the code reads the
// same on a dark or a light terminal.
func QRCode(text string) (string, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return "", fmt.Errorf("make the QR code: %w", err)
	}
	size := code.Size + 2*qrQuietZone
	black := func(x, y int) bool {
		x, y = x-qrQuietZone, y-qrQuietZone
		return x >= 0 && y >= 0 && x < code.Size && y < code.Size && code.Black(x, y)
	}
	// Foreground (upper module) and background (lower module) colours.
	fg := map[bool]string{true: "30", false: "97"}
	bg := map[bool]string{true: "40", false: "107"}
	var b strings.Builder
	for y := 0; y < size; y += 2 {
		for x := range size {
			fmt.Fprintf(&b, "\x1b[%s;%sm▀", fg[black(x, y)], bg[black(x, y+1)])
		}
		b.WriteString("\x1b[0m\n")
	}
	return b.String(), nil
}
