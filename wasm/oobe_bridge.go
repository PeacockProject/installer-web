//go:build js && wasm

package main

import (
	"errors"

	"github.com/PeacockProject/installer-web/internal/oobe"
)

func (a *App) OOBEFingerprint() (string, error) {
	if !a.setup() {
		return "", errors.New("connect a phone running PeacockOS setup")
	}
	return oobe.Fingerprint(oobe.Address)
}

func (a *App) OOBEConnect(code string) error {
	ready := a.setup()
	if !ready {
		return errors.New("connect a phone running PeacockOS setup")
	}
	a.oobeMu.Lock()
	defer a.oobeMu.Unlock()
	if a.oobeClient != nil {
		a.oobeClient.Close()
	}
	c, err := oobe.Connect(oobe.Address, code)
	a.oobeClient = c
	return err
}

func (a *App) OOBEDisconnect() {
	a.oobeMu.Lock()
	defer a.oobeMu.Unlock()
	if a.oobeClient != nil {
		a.oobeClient.Close()
		a.oobeClient = nil
	}
}

func (a *App) OOBEPage() (*oobe.Page, error) {
	a.oobeMu.Lock()
	defer a.oobeMu.Unlock()
	if a.oobeClient == nil {
		return nil, nil
	}
	return a.oobeClient.Page()
}

func (a *App) OOBEAnswer(revision uint64, action string, values []string) error {
	a.oobeMu.Lock()
	defer a.oobeMu.Unlock()
	if a.oobeClient == nil {
		return errors.New("pair the phone first")
	}
	err := a.oobeClient.Answer(revision, action, values)
	if err == nil && action == "finish" {
		a.oobeClient = nil
	}
	return err
}
