package oobe

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"time"

	"testing"
)

func TestActionMustMatchPhonePrompt(t *testing.T) {
	c := &Client{ctx: context.Background(), send: make(chan answer, 1), page: &Page{Revision: 4, Action: "next"}}
	for _, test := range []struct {
		rev    uint64
		action string
		values []string
	}{
		{3, "next", nil}, {4, "finish", nil}, {4, "back", nil}, {4, "internet", nil}, {4, "next", []string{"one\ntwo"}}, {4, "next", []string{"a\x00b"}},
	} {
		if err := c.Answer(test.rev, test.action, test.values); err == nil {
			t.Fatalf("accepted %+v", test)
		}
	}
	if err := c.Answer(4, "next", []string{"a"}); err != nil {
		t.Fatal(err)
	}
}

func TestFinishRequiresWriteAndExpectedClosure(t *testing.T) {
	const page = `{"page":{"revision":2,"action":"finish"}}`
	for _, tc := range []struct {
		name       string
		writeFails bool
		last       string
		ok         bool
	}{
		{"already disconnected", true, "", false},
		{"immediate close", false, "", true},
		{"last update", false, page, true},
		{"changed page", false, `{"page":{"revision":3,"action":"retry"}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			app, phone := net.Pipe()
			defer phone.Close()
			c := &Client{ctx: ctx, cancel: cancel, send: make(chan answer, 1), page: &Page{Revision: 2, Action: "finish"}}
			r := bufio.NewScanner(app)
			go func() {
				defer phone.Close()
				fmt.Fprintln(phone, page)
				if tc.writeFails {
					return
				}
				if bufio.NewScanner(phone).Scan() && tc.last != "" {
					fmt.Fprintln(phone, tc.last)
				}
			}()
			if !r.Scan() {
				t.Fatal("missing initial page")
			}
			go c.run(app, r)
			if err := c.Answer(2, "finish", nil); (err == nil) != tc.ok {
				t.Fatalf("finish returned %v", err)
			}
		})
	}
}
