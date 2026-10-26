package whoopble

import "testing"

func TestBatterySOCRejectsALineCutShort(t *testing.T) {
	for _, line := range []string{"10, 1: SUPERVISOR: SOC report: 2", "10, 1: SUPERVISOR: SOC report: 46", "10, 1: SUPERVISOR: SOC report: 4.", "SUPERVISOR: SOC report: "} {
		if v, ok := BatterySOC(line); ok {
			t.Errorf("%q was read as %v", line, v)
		}
	}
	if v, ok := BatterySOC("10, 1: SUPERVISOR: SOC report: 46.21 10, 15135957: BL A"); !ok || v != 46.21 {
		t.Errorf("a full line gave %v %v", v, ok)
	}
	if v, ok := BatterySOC("SUPERVISOR: SOC report: 33.93"); !ok || v != 33.93 {
		t.Errorf("a line ending at the number gave %v %v", v, ok)
	}
}
