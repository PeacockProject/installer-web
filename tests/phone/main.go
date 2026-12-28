// Ephemeral loopback servers speak the phone protocols for the browser test.
package main

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"golang.org/x/crypto/ssh"
	"io"
	"math/big"
	"net"
	"net/http"
	"sync/atomic"
	"time"
)

func main() {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	cert, _ := x509.CreateCertificate(rand.Reader, template, template, pub, priv)
	cfg := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{cert}, PrivateKey: priv}}}
	host, _ := ssh.NewSignerFromKey(priv)
	sc := &ssh.ServerConfig{NoClientAuth: true}
	sc.AddHostKey(host)
	ports := []int{}
	for _, mode := range []string{"prp", "oobe"} {
		l, e := net.Listen("tcp4", "127.0.0.1:0")
		if e != nil {
			panic(e)
		}
		ports = append(ports, l.Addr().(*net.TCPAddr).Port)
		go func() {
			for {
				c, e := l.Accept()
				if e != nil {
					return
				}
				if mode == "prp" {
					go recovery(c, sc)
				} else {
					go setup(c, cfg)
				}
			}
		}()
	}
	b, _ := json.Marshal(ports)
	fmt.Println(string(b))
	select {}
}

const ticket = "0123456789abcdef0123456789abcdef"

var downloaded atomic.Bool

func packageTunnel(s net.Conn) {
	s.SetDeadline(time.Now().Add(20 * time.Second))
	fmt.Fprint(s, "GET http://http.kali.org/kali/pool/test.deb HTTP/1.1\r\nHost: http.kali.org\r\nRange: bytes=4096-\r\n\r\n")
	res, err := http.ReadResponse(bufio.NewReader(s), nil)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != 206 || res.Header.Get("Content-Range") != "bytes 4096-2101247/2101248" || !bytes.Equal(data, bytes.Repeat([]byte{0x00, 0xff}, 1<<20)) {
		panic(fmt.Sprintf("package response %s, %d bytes, %v", res.Status, len(data), err))
	}
	downloaded.Store(true)
}

func setup(c net.Conn, cfg *tls.Config) {
	defer c.Close()
	fmt.Fprint(c, "Peacock-OOBE/1\n")
	s := tls.Server(c, cfg)
	defer s.Close()
	in := json.NewDecoder(s)
	var pin map[string]string
	if in.Decode(&pin) != nil {
		return
	}
	if pin["tunnel"] == ticket {
		packageTunnel(s)
		return
	}
	if pin["pin"] != "123456" {
		return
	}
	sharing := false
	for {
		if !sharing {
			fmt.Fprintln(s, `{"Page":{"revision":1,"title":"Network","internet":true,"progress":-1}}`)
		} else if !downloaded.Load() {
			fmt.Fprintln(s, `{"Tunnels":["`+ticket+`"],"Page":{"revision":1,"title":"Progress","description":"Choose a desktop","fields":[],"progress":50}}`)
		} else {
			fmt.Fprintln(s, `{"Page":{"revision":2,"title":"All done","fields":[],"progress":-1,"action":"finish","label":"Start PeacockOS"}}`)
		}
		var q struct {
			Action   string
			Revision int
		}
		if in.Decode(&q) != nil || (downloaded.Load() && q.Action == "finish" && q.Revision == 2) {
			return
		}
		if q.Action == "internet" {
			sharing = true
		}
	}
}
func recovery(c net.Conn, cfg *ssh.ServerConfig) {
	defer c.Close()
	_, channels, requests, e := ssh.NewServerConn(c, cfg)
	if e != nil {
		return
	}
	go ssh.DiscardRequests(requests)
	for channel := range channels {
		ch, reqs, e := channel.Accept()
		if e != nil {
			return
		}
		for req := range reqs {
			if req.Type != "exec" {
				req.Reply(false, nil)
				continue
			}
			req.Reply(true, nil)
			d := json.NewDecoder(ch)
			for {
				var m struct{ ID, Method string }
				if d.Decode(&m) != nil {
					return
				}
				fmt.Fprintf(ch, "{\"type\":\"res\",\"id\":%q,\"ok\":true,\"result\":{\"proto\":1,\"device\":{\"name\":\"Browser test phone\",\"port\":\"xiaomi-daisy\"}}}\n", m.ID)
			}
		}
	}
}
