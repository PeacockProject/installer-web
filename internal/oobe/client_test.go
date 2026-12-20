package oobe

import (
	"context"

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
