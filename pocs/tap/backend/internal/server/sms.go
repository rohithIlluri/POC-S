package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// SMSSender delivers a sign-in code to a phone.
type SMSSender interface {
	Send(ctx context.Context, phone, text string) error
}

// Twilio sends SMS through Twilio's Messages API. From is a phone number
// or a Messaging Service SID (MG…).
type Twilio struct {
	AccountSID string
	AuthToken  string
	From       string
	BaseURL    string // tests point this at a fake; empty means api.twilio.com
	HTTP       *http.Client
}

func (t Twilio) Send(ctx context.Context, phone, text string) error {
	base := t.BaseURL
	if base == "" {
		base = "https://api.twilio.com"
	}
	form := url.Values{"To": {phone}, "Body": {text}}
	if strings.HasPrefix(t.From, "MG") {
		form.Set("MessagingServiceSid", t.From)
	} else {
		form.Set("From", t.From)
	}
	endpoint := fmt.Sprintf("%s/2010-04-01/Accounts/%s/Messages.json", base, url.PathEscape(t.AccountSID))
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.SetBasicAuth(t.AccountSID, t.AuthToken)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	hc := t.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return fmt.Errorf("twilio: %s: %s", res.Status, body)
	}
	return nil
}

// TwilioFromEnv returns a Twilio sender when all three settings are present.
func TwilioFromEnv(getenv func(string) string) (SMSSender, error) {
	sid, tok, from := getenv("TWILIO_ACCOUNT_SID"), getenv("TWILIO_AUTH_TOKEN"), getenv("TWILIO_FROM")
	switch {
	case sid == "" && tok == "" && from == "":
		return nil, nil
	case sid == "" || tok == "" || from == "":
		return nil, errors.New("set all of TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM, or none")
	}
	return Twilio{AccountSID: sid, AuthToken: tok, From: from}, nil
}
