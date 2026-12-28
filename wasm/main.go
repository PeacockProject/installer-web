//go:build js && wasm

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/PeacockProject/installer-web/internal/oobe"
	"github.com/PeacockProject/installer-web/internal/prp"
	"io"
	"net"
	"reflect"
	"strings"
	"sync"
	"syscall/js"
)

type App struct {
	prpMu, promptMu, oobeMu sync.Mutex
	prpClient               *prp.Client
	prpSnapshot             *prp.Snapshot
	prompts                 map[string]chan prp.PromptAnswer
	oobeClient              *oobe.Client
}

func origin() string                   { return js.Global().Get("location").Get("origin").String() }
func (a *App) setup() bool             { return js.Global().Get("usbMode").String() == "oobe" }
func (a *App) emit(name, value string) { js.Global().Call("peacockEmit", name, value) }
func checkPin(pin string) error {
	if !js.Global().Call("peacockPin", pin).Bool() {
		return errors.New("recovery SSH key changed during this connection")
	}
	return nil
}
func await(p js.Value) (js.Value, error) {
	type result struct {
		v   js.Value
		err error
	}
	ch := make(chan result, 1)
	ok := js.FuncOf(func(_ js.Value, args []js.Value) any { ch <- result{args[0], nil}; return nil })
	fail := js.FuncOf(func(_ js.Value, args []js.Value) any {
		ch <- result{js.Undefined(), errors.New(args[0].String())}
		return nil
	})
	defer ok.Release()
	defer fail.Release()
	p.Call("then", ok, fail)
	r := <-ch
	return r.v, r.err
}

// Pull from the browser only as fast as the phone accepts data.
func openPackage(ctx context.Context, method, url string, fields map[string]any) (io.ReadCloser, error) {
	if js.Global().Get("peacockPackage").IsUndefined() {
		return nil, nil
	}
	s, err := await(js.Global().Call("peacockPackage", method, url, fields))
	if err != nil || s.IsNull() {
		return nil, err
	}
	r, w := io.Pipe()
	go func() {
		defer w.Close()
		defer s.Call("close")
		stop := context.AfterFunc(ctx, func() { r.CloseWithError(ctx.Err()); s.Call("close") })
		defer stop()
		for {
			msg, err := await(s.Call("read"))
			if err != nil {
				w.CloseWithError(err)
				return
			}
			if msg.IsNull() {
				return
			}
			data := make([]byte, msg.Get("byteLength").Int())
			js.CopyBytesToGo(data, msg)
			if _, err = w.Write(data); err != nil {
				return
			}
		}
	}()
	return r, nil
}

func dial(ctx context.Context, network, addr string) (net.Conn, error) {
	s, err := await(js.Global().Call("peacockOpen", network, addr))
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		s.Call("close")
		return nil, ctx.Err()
	}
	a, b := net.Pipe()
	go func() {
		defer b.Close()
		for {
			msg, e := await(s.Call("read"))
			if e != nil || msg.IsNull() {
				return
			}
			data := make([]byte, msg.Get("byteLength").Int())
			js.CopyBytesToGo(data, msg)
			if _, err := b.Write(data); err != nil {
				return
			}
		}
	}()
	go func() {
		defer b.Close()
		defer s.Call("close")
		buf := make([]byte, 16376)
		for {
			n, e := b.Read(buf)
			if e != nil {
				return
			}
			data := js.Global().Get("Uint8Array").New(n)
			js.CopyBytesToJS(data, buf[:n])
			if _, e := await(s.Call("write", data)); e != nil {
				return
			}
		}
	}()
	return a, nil
}
func (a *App) call(name, params string) (any, error) {
	if !strings.HasPrefix(name, "PRP") && !strings.HasPrefix(name, "OOBE") {
		return nil, errors.New("unknown operation")
	}
	m := reflect.ValueOf(a).MethodByName(name)
	var args []json.RawMessage
	if !m.IsValid() || json.Unmarshal([]byte(params), &args) != nil || len(args) != m.Type().NumIn() {
		return nil, fmt.Errorf("invalid call %s", name)
	}
	in := make([]reflect.Value, len(args))
	for i, v := range args {
		x := reflect.New(m.Type().In(i))
		if e := json.Unmarshal(v, x.Interface()); e != nil {
			return nil, e
		}
		in[i] = x.Elem()
	}
	out := m.Call(in)
	for _, r := range out {
		if e, ok := r.Interface().(error); ok {
			return nil, e
		}
	}
	if len(out) > 0 {
		return out[0].Interface(), nil
	}
	return nil, nil
}
func main() {
	a := &App{prompts: make(map[string]chan prp.PromptAnswer)}
	prp.DialStream = dial
	prp.OpenPackage = openPackage
	js.Global().Set("peacockCall", js.FuncOf(func(_ js.Value, args []js.Value) any {
		go func() {
			v, e := a.call(args[0].String(), args[1].String())
			if e != nil {
				args[3].Invoke(e.Error())
				return
			}
			b, e := json.Marshal(v)
			if e != nil {
				args[3].Invoke(e.Error())
				return
			}
			args[2].Invoke(string(b))
		}()
		return nil
	}))
	select {}
}
