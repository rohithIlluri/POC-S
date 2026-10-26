// Package whoopble speaks the WHOOP 4.0 strap's own Bluetooth protocol,
// enough to stream live heart rate and beat-to-beat (RR) intervals straight
// from the strap — no WHOOP app, account or membership involved.
//
// The format was worked out from the packet captures published in
// "Reverse Engineering Whoop 4.0 for fun and FREEDOM"
// (github.com/bWanShiTong/reverse-engineering-whoop-post). Both checksums
// below were derived from those captures, and the tests check every
// decoder against them byte for byte. No code from other WHOOP projects is
// included.
//
// Frame layout (all integers little-endian):
//
//	0xAA | length u16 | crc8(length bytes) | body … | crc32(body) u32
//
// length counts the body plus the 4-byte CRC-32. The header CRC is
// CRC-8/SMBUS (poly 0x07, init 0); the trailer is standard CRC-32 (IEEE).
// The body starts with a packet type; commands to the strap are
//
//	0x23 | sequence | command | payload … | zero padding to a multiple of 4 bytes
//
// Safety: the only commands this package can build are RealtimeHR on/off,
// which change nothing on the strap that outlives the connection, and
// SetClock, which sets only the strap's clock. The generic builder is
// unexported, and it refuses (panics on) every opcode in blockedCommands, so
// nothing can construct the strap's erase, trim, reboot, firmware or
// persistent-setting commands.
//
// Write every command to the strap WITH response (a normal GATT write). The
// strap ignored write-without-response commands in captures and answered the
// same command once it was written with response.
package whoopble

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"time"
)

// GATT identifiers of the WHOOP custom service.
const (
	ServiceUUID         = "61080001-8d6d-82b8-614a-1c8cb0f8dcc6"
	CmdToStrapUUID      = "61080002-8d6d-82b8-614a-1c8cb0f8dcc6"
	CmdFromStrapUUID    = "61080003-8d6d-82b8-614a-1c8cb0f8dcc6"
	EventsFromStrapUUID = "61080004-8d6d-82b8-614a-1c8cb0f8dcc6"
	DataFromStrapUUID   = "61080005-8d6d-82b8-614a-1c8cb0f8dcc6"
)

const sof = 0xAA

// Packet types (first body byte).
const (
	TypeCommand         = 0x23
	TypeCommandResponse = 0x24 // the strap's answer to a command
	TypeRealtime        = 0x28 // 1 Hz live heart rate + RR while realtime is on
	TypeHistory         = 0x2F // 1 Hz stored records during a history sync
	TypeEvent           = 0x30 // housekeeping: battery, wrist, charging, clock lost…
	TypeConsoleLog      = 0x32 // firmware console text; a real strap's first history burst was all of these
	TypeMetadata        = 0x31 // e.g. end-of-batch markers during a sync
)

// Commands (third body byte of a TypeCommand packet) this package builds.
const (
	CmdToggleRealtimeHR = 0x03 // payload 01 = start, 00 = stop; not persisted
	CmdSetClock         = 0x0A // payload u32 seconds, u32 sub-second ticks (WHOOP 4.0)
)

// blockedCommands are opcodes that erase, reboot, reflash, lock or persistently
// reconfigure the strap. They come from the opcode names in the official
// Android app. command refuses to build any of them.
var blockedCommands = map[byte]string{
	0x0F: "forget bonds",
	25:   "force trim (flash erase)",
	29:   "reboot",
	32:   "power cycle",
	33:   "set read pointer",
	36:   "start firmware load",
	37:   "load firmware data",
	38:   "process firmware image",
	45:   "enter BLE DFU",
	83:   "verify firmware image",
	142:  "start firmware load (new)",
	143:  "load firmware data (new)",
	144:  "process firmware image (new)",
	155:  "start certificate transfer",
	156:  "load certificate",
	157:  "verify certificate",
	158:  "process certificate",
	159:  "lock device",
	66:   "set alarm",
	69:   "disable alarm",
	39:   "set LED drive",
	41:   "set TIA gain",
	43:   "set bias offset",
	52:   "set data-path type",
	53:   "force data-path type",
	77:   "set advertising name",
	140:  "set advertising name",
	115:  "device config key exchange",
	116:  "send device config",
	117:  "feature flag key exchange",
	118:  "send feature flag",
	119:  "set device config value",
	120:  "set feature flag value",
	131:  "set research packet",
	153:  "toggle persistent R20",
	154:  "toggle persistent R21",
}

// IsBlocked reports whether cmd is an opcode this package will never build.
func IsBlocked(cmd byte) bool {
	_, ok := blockedCommands[cmd]
	return ok
}

// ErrShort means more bytes are needed before a frame can be read.
var ErrShort = errors.New("whoopble: incomplete frame")

// CRC8 is CRC-8/SMBUS (poly 0x07, init 0, no reflection), used on the two
// length bytes of the header.
func CRC8(data []byte) byte {
	var c byte
	for _, b := range data {
		c ^= b
		for i := 0; i < 8; i++ {
			if c&0x80 != 0 {
				c = c<<1 ^ 0x07
			} else {
				c <<= 1
			}
		}
	}
	return c
}

// Frame wraps a body in the header and trailer.
func Frame(body []byte) []byte {
	out := make([]byte, 4, 4+len(body)+4)
	out[0] = sof
	binary.LittleEndian.PutUint16(out[1:3], uint16(len(body)+4))
	out[3] = CRC8(out[1:3])
	out = append(out, body...)
	return binary.LittleEndian.AppendUint32(out, crc32.ChecksumIEEE(body))
}

// command builds a framed command packet. It is unexported on purpose:
// outside this package, only the safe builders below can produce commands.
// The strap doesn't check the sequence number, but callers should still
// increment it like the app does.
func command(seq byte, cmd byte, payload ...byte) []byte {
	if why, blocked := blockedCommands[cmd]; blocked {
		panic(fmt.Sprintf("whoopble: refusing to build command %#x (%s)", cmd, why))
	}
	body := append([]byte{TypeCommand, seq, cmd}, payload...)
	// The official app pads every command body with zeros to a multiple of 4
	// bytes. A strap silently ignores a misaligned one (a 3-byte history start
	// got no answer at all in a real capture), so this is not optional.
	for len(body)%4 != 0 {
		body = append(body, 0)
	}
	return Frame(body)
}

// ClockTicksPerSecond is the strap clock's sub-second resolution: the
// sub-second field of every timestamp counts 1/32768 s.
const ClockTicksPerSecond = 32768

// SetClock sets the strap's clock to t. A strap that has lost its clock
// counts from 1971-01-01 since power-on (it reports an RTC-lost event), so
// stored history carries wrong timestamps until this is sent. The payload
// layout comes from the official app's code and has not yet been sent to a
// strap: check the next capture for a success response before relying on it.
func SetClock(seq byte, t time.Time) []byte {
	var p [8]byte
	binary.LittleEndian.PutUint32(p[0:4], uint32(t.Unix()))
	binary.LittleEndian.PutUint32(p[4:8], uint32(int64(t.Nanosecond())*ClockTicksPerSecond/1e9))
	return command(seq, CmdSetClock, p[:]...)
}

// RealtimeHR starts (on) or stops the 1 Hz realtime heart-rate stream.
func RealtimeHR(seq byte, on bool) []byte {
	var v byte
	if on {
		v = 1
	}
	return command(seq, CmdToggleRealtimeHR, v)
}

// Parse validates one complete frame and returns its body. A frame that is
// merely incomplete returns ErrShort.
func Parse(frame []byte) ([]byte, error) {
	if len(frame) < 4 {
		return nil, ErrShort
	}
	if frame[0] != sof {
		return nil, fmt.Errorf("whoopble: bad start byte %#x", frame[0])
	}
	if CRC8(frame[1:3]) != frame[3] {
		return nil, errors.New("whoopble: header checksum mismatch")
	}
	n := int(binary.LittleEndian.Uint16(frame[1:3]))
	if n < 5 {
		return nil, fmt.Errorf("whoopble: implausible length %d", n)
	}
	if len(frame) < 4+n {
		return nil, ErrShort
	}
	body := frame[4 : 4+n-4]
	if crc32.ChecksumIEEE(body) != binary.LittleEndian.Uint32(frame[4+n-4:4+n]) {
		return nil, errors.New("whoopble: body checksum mismatch")
	}
	return body, nil
}

// Reassembler turns a stream of BLE notifications — which can split a frame
// across several notifications, or carry several frames in one — into
// validated frame bodies. Garbage between frames is skipped.
type Reassembler struct {
	buf     []byte
	Dropped int // frames discarded for bad checksums
}

// Write adds notification bytes and returns any bodies now complete.
func (r *Reassembler) Write(p []byte) [][]byte {
	r.buf = append(r.buf, p...)
	var out [][]byte
	for {
		i := indexByte(r.buf, sof)
		if i < 0 {
			r.buf = r.buf[:0]
			return out
		}
		r.buf = r.buf[i:]
		body, err := Parse(r.buf)
		switch {
		case errors.Is(err, ErrShort):
			return out
		case err != nil:
			r.Dropped++
			r.buf = r.buf[1:] // resync on the next start byte
		default:
			out = append(out, append([]byte(nil), body...))
			r.buf = r.buf[4+len(body)+4:]
		}
	}
}

func indexByte(b []byte, c byte) int {
	for i, v := range b {
		if v == c {
			return i
		}
	}
	return -1
}

// Sample is one second of heart data from the strap.
type Sample struct {
	Time time.Time
	HR   int
	RR   []int // beat-to-beat intervals in ms, 0–4 per second
	// OffWrist is true when a realtime packet says the strap is not on a body
	// (heart rate is then meaningless). History records carry no such flag
	// that we have decoded, so it stays false for them.
	OffWrist bool
	Location uint8 // where it is worn, see the Location constants; 0 = unknown
}

// Where the strap is worn (realtime packet byte [19], from the official app's
// location table; the app also supports its garments).
const (
	LocationUnknown   = 0
	LocationWrist     = 1
	LocationBicep     = 2
	LocationCalf      = 3
	LocationSideTorso = 4
	LocationGlute     = 5
	LocationAnkle     = 7
)

const (
	minRRms = 300
	maxRRms = 2000
)

// rr reads count u16 intervals starting at off, keeping plausible ones.
func rr(body []byte, countOff, valuesOff, slots int) []int {
	if len(body) <= countOff {
		return nil
	}
	n := int(body[countOff])
	if n > slots {
		return nil // a corrupted count; don't trust any of it
	}
	var out []int
	for i := 0; i < n; i++ {
		o := valuesOff + 2*i
		if o+2 > len(body) {
			break
		}
		if v := int(binary.LittleEndian.Uint16(body[o:])); v >= minRRms && v <= maxRRms {
			out = append(out, v)
		}
	}
	return out
}

// DecodeRealtime reads a TypeRealtime body (20 bytes in captures from a
// WHOOP 4.0; [1] was always 0x02):
//
//	[0] 0x28 [1] revision [2:6] unix seconds [6:8] sub-second [8] HR [9] RR count
//	[10:18] 4 × RR u16 ms [18] on-wrist flag (0 = off wrist) [19] location (1 = wrist)
//
// The last two bytes were 01 01 in every capture, worn on a wrist. The official
// app reads [18] == 0 as "off wrist" and [19] as the worn location; the
// off-wrist side has not been seen on a real strap yet.
//
// Beat-to-beat intervals are sparse in the realtime stream: one capture got
// RR in only about 13% of beats, in a few bursts. Don't expect a complete RR
// series from realtime; history records hold more.
func DecodeRealtime(body []byte) (Sample, bool) {
	if len(body) < 18 || body[0] != TypeRealtime {
		return Sample{}, false
	}
	smp := Sample{
		Time: time.Unix(int64(binary.LittleEndian.Uint32(body[2:6])), 0),
		HR:   int(body[8]),
		RR:   rr(body, 9, 10, 4),
	}
	if len(body) >= 20 {
		smp.OffWrist = body[18] == 0
		smp.Location = body[19]
	}
	return smp, true
}

// HasHeartLayout reports whether a TypeHistory record is one of the layouts
// whose HR byte position has been checked against real data: version 12 / kind 7
// (the public sample records) and version 24 / kinds 5 and 7 (this strap's own
// records; kind 7 was written between events 7 and 8, an hour that
// was probably a charge, and has the same fields: gravity length 1.02, RR x HR / 60000 =
// 0.999). The strap also sends other 0x2F records (version 25 / kind 0, an
// 84-byte frame of sensor samples every ~20 minutes) whose byte 17 is not a
// heart rate; reading it as one wrote values like 3 and 255 over real samples.
// Anything else is kept raw and never decoded as heart rate.
func HasHeartLayout(body []byte) bool {
	if len(body) < 3 {
		return false
	}
	switch [2]byte{body[1], body[2]} {
	case [2]byte{12, 7}, [2]byte{24, 5}, [2]byte{24, 7}:
		return true
	}
	return false
}

// DecodeHistory reads the heart-rate part of a TypeHistory record (the rest
// of the 88-byte body holds sensor data that isn't decoded here; in the
// published sample records, three little-endian float32s at [36:48] look like
// a gravity vector in g, magnitude about 1.04). It refuses records whose
// layout has not been verified (see HasHeartLayout):
//
//	[0] 0x2F [1] ? [2] record kind [3:7] record number [7:11] unix seconds [11:17] ? [17] HR [18] RR count [19:27] 4 × RR u16 ms
func DecodeHistory(body []byte) (rec Sample, number uint32, ok bool) {
	if len(body) < 27 || body[0] != TypeHistory || !HasHeartLayout(body) {
		return Sample{}, 0, false
	}
	// Version-24 records carry a sub-second counter beside the whole seconds, and the strap writes about 1.04
	// records a second, so some seconds hold two. Keyed by whole seconds the second one overwrote the first
	// (about 3.9% of records); the exact time keeps both. Other layouts have no such counter.
	t := time.Unix(int64(binary.LittleEndian.Uint32(body[7:11])), 0)
	if body[1] == 24 && len(body) >= 13 {
		t = exactTime(body[7:11], body[11:13])
	}
	return Sample{
		Time: t,
		HR:   int(body[17]),
		RR:   rr(body, 18, 19, 4),
	}, binary.LittleEndian.Uint32(body[3:7]), true
}
