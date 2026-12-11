package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"

	"milli/internal/settings"
)

// TOTP (RFC 6238) as every authenticator app does it by default: HMAC-SHA-1, a new 6-digit
// code every 30 seconds.

const (
	totpDigits      = 6
	totpPeriod      = 30 // seconds
	totpSecretBytes = 20 // 160 bits, as RFC 4226 recommends
	// totpSkew: codes from this many 30-second steps before or after now are accepted too,
	// for a phone whose clock is a little off.
	totpSkew = 1
)

var base32NoPad = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewTOTPKey makes a new random key.
func NewTOTPKey() (*settings.TOTPKey, error) {
	secret := make([]byte, totpSecretBytes)
	if _, err := rand.Read(secret); err != nil {
		return nil, fmt.Errorf("make a TOTP key: %w", err)
	}
	return &settings.TOTPKey{Secret: base32NoPad.EncodeToString(secret)}, nil
}

// totpCode is the code for one 30-second step (RFC 4226's HOTP with the step as counter);
// digits is 6 except in the RFC's own test vectors, which have 8.
func totpCode(secret []byte, step int64, digits int) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	mac := hmac.New(sha1.New, secret)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	n := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	mod := uint32(1_000_000)
	if digits == 8 {
		mod = 100_000_000
	}
	return fmt.Sprintf("%0*d", digits, n%mod)
}

// VerifyTOTP checks a code typed at now and returns the step it belongs to. A step at or
// before after is refused: each code works once. Spaces and dashes in the code are
// ignored.
func VerifyTOTP(key *settings.TOTPKey, code string, now time.Time, after int64) (step int64, ok bool) {
	if key == nil {
		return 0, false
	}
	secret, err := base32NoPad.DecodeString(strings.ToUpper(strings.TrimRight(key.Secret, "=")))
	if err != nil || len(secret) == 0 {
		return 0, false
	}
	code = strings.NewReplacer(" ", "", "-", "").Replace(code)
	if len(code) != totpDigits {
		return 0, false
	}
	current := now.Unix() / totpPeriod
	for s := current - totpSkew; s <= current+totpSkew; s++ {
		// Every step is checked, so the time taken doesn't say which one matched.
		if subtle.ConstantTimeCompare([]byte(totpCode(secret, s, totpDigits)), []byte(code)) == 1 && s > after && !ok {
			step, ok = s, true
		}
	}
	return step, ok
}

// TOTPURI is the otpauth:// link an authenticator app reads from the QR code. account
// names this Milli in the app's list (e.g. "milli@my-server").
func TOTPURI(key *settings.TOTPKey, account string) string {
	q := url.Values{}
	q.Set("secret", key.Secret)
	q.Set("issuer", "Milli")
	q.Set("algorithm", "SHA1")
	q.Set("digits", fmt.Sprint(totpDigits))
	q.Set("period", fmt.Sprint(totpPeriod))
	label := url.PathEscape("Milli:" + account)
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// FormatTOTPKey shows a key in groups of four, to type into an app by hand.
func FormatTOTPKey(key *settings.TOTPKey) string {
	var groups []string
	for s := key.Secret; s != ""; {
		n := min(4, len(s))
		groups = append(groups, s[:n])
		s = s[n:]
	}
	return strings.Join(groups, " ")
}

// CodeAt is the code an authenticator app shows for key at t (for tests and checks).
func CodeAt(key *settings.TOTPKey, t time.Time) string {
	secret, err := base32NoPad.DecodeString(strings.ToUpper(strings.TrimRight(key.Secret, "=")))
	if err != nil {
		return ""
	}
	return totpCode(secret, t.Unix()/totpPeriod, totpDigits)
}
