// Ephemeral loopback servers speak the phone protocols for the browser test.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"golang.org/x/crypto/ssh"
	"math/big"
	"net"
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
func setup(c net.Conn, cfg *tls.Config) {
	defer c.Close()
	fmt.Fprint(c, "Peacock-OOBE/1\n")
	s := tls.Server(c, cfg)
	defer s.Close()
	in := json.NewDecoder(s)
	var pin map[string]string
	if in.Decode(&pin) != nil || pin["pin"] != "123456" {
		return
	}
	for i := 0; ; i++ {
		if i < 7 {
			fmt.Fprintln(s, `{"Page":{"revision":1,"title":"Progress","description":"Choose a desktop","fields":[],"progress":50}}`)
		} else {
			fmt.Fprintln(s, `{"Page":{"revision":2,"title":"All done","fields":[],"progress":-1,"action":"finish","label":"Start PeacockOS"}}`)
		}
		var q struct {
			Action   string
			Revision int
		}
		if in.Decode(&q) != nil || (i >= 7 && q.Action == "finish" && q.Revision == 2) {
			return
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
