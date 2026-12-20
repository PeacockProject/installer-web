package prp

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxProxyHeaderBytes = 64 * 1024

var (
	errProxyHeadTooLarge = errors.New("proxy request headers too large")
	errProxyHeadMissing  = errors.New("proxy request has no request line")
)

// The phone uses HTTP proxy framing on authenticated SSH or TLS streams.
type ProxyServer struct {
	dial func(network, addr string) (net.Conn, error)
}

func (p *ProxyServer) handle(client net.Conn) {
	_ = client.SetReadDeadline(time.Now().Add(30 * time.Second))
	br := bufio.NewReaderSize(client, 16*1024)
	lines, err := readProxyHead(br)
	if err != nil {
		writeProxyError(client, http.StatusBadRequest, "Bad Request")
		return
	}
	fields := strings.Fields(lines[0])
	if len(fields) != 3 || !strings.HasPrefix(fields[2], "HTTP/") {
		writeProxyError(client, http.StatusBadRequest, "Bad Request")
		return
	}
	method, target, proto := fields[0], fields[1], fields[2]
	headers := lines[1:]

	if method == "CONNECT" {
		p.handleConnect(client, br, target)
		return
	}
	p.handleHTTP(client, br, method, target, proto, headers)
}

func (p *ProxyServer) handleConnect(client net.Conn, br *bufio.Reader, target string) {
	host, port, err := net.SplitHostPort(target)
	if err != nil || host == "" || port == "" {
		writeProxyError(client, http.StatusBadRequest, "Bad CONNECT target")
		return
	}
	upstream, err := p.dial("tcp", net.JoinHostPort(host, port))
	if err != nil {
		writeProxyError(client, http.StatusBadGateway, "Bad Gateway")
		return
	}
	defer upstream.Close()
	_ = client.SetReadDeadline(time.Time{})
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	tunnel(client, br, upstream)
}

func (p *ProxyServer) handleHTTP(client net.Conn, br *bufio.Reader, method, target, proto string, headers []string) {
	u, err := url.Parse(target)
	if err != nil {
		writeProxyError(client, http.StatusBadRequest, "Bad URL")
		return
	}
	if u.Scheme == "" {
		host := headerValue(headers, "Host")
		if host == "" {
			writeProxyError(client, http.StatusBadRequest, "Missing Host header")
			return
		}
		u, err = url.Parse("http://" + host + target)
		if err != nil {
			writeProxyError(client, http.StatusBadRequest, "Bad URL")
			return
		}
	}
	if !strings.EqualFold(u.Scheme, "http") {
		writeProxyError(client, http.StatusBadRequest, "Only http:// URLs and CONNECT are supported")
		return
	}
	if u.Hostname() == "" {
		writeProxyError(client, http.StatusBadRequest, "Missing host")
		return
	}
	port := u.Port()
	if port == "" {
		port = "80"
	}
	upstream, err := p.dial("tcp", net.JoinHostPort(u.Hostname(), port))
	if err != nil {
		writeProxyError(client, http.StatusBadGateway, "Bad Gateway")
		return
	}
	defer upstream.Close()

	var reqHead strings.Builder
	reqHead.WriteString(method)
	reqHead.WriteByte(' ')
	reqHead.WriteString(u.RequestURI())
	reqHead.WriteByte(' ')
	reqHead.WriteString(proto)
	reqHead.WriteString("\r\n")
	for _, line := range headers {
		name := line
		if i := strings.IndexByte(line, ':'); i >= 0 {
			name = strings.TrimSpace(line[:i])
		}
		switch strings.ToLower(name) {
		case "proxy-connection", "proxy-authorization":
			continue
		}
		reqHead.WriteString(line)
		reqHead.WriteString("\r\n")
	}
	reqHead.WriteString("\r\n")
	if _, err := io.WriteString(upstream, reqHead.String()); err != nil {
		writeProxyError(client, http.StatusBadGateway, "Bad Gateway")
		return
	}
	_ = client.SetReadDeadline(time.Time{})
	tunnel(client, br, upstream)
}

func readProxyHead(br *bufio.Reader) ([]string, error) {
	var lines []string
	total := 0
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			if errors.Is(err, io.EOF) && len(lines) == 0 {
				return nil, errProxyHeadMissing
			}
			return nil, err
		}
		total += len(line)
		if total > maxProxyHeaderBytes {
			return nil, errProxyHeadTooLarge
		}
		trimmed := strings.TrimRight(line, "\r\n")
		if trimmed == "" {
			if len(lines) == 0 {
				continue
			}
			return lines, nil
		}
		lines = append(lines, trimmed)
		if len(lines) > 256 {
			return nil, errProxyHeadTooLarge
		}
	}
}

func headerValue(lines []string, name string) string {
	for _, line := range lines {
		i := strings.IndexByte(line, ':')
		if i < 0 {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(line[:i]), name) {
			return strings.TrimSpace(line[i+1:])
		}
	}
	return ""
}

func writeProxyError(w io.Writer, status int, msg string) {
	body := msg + "\n"
	_, _ = fmt.Fprintf(w, "HTTP/1.1 %d %s\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
		status, http.StatusText(status), len(body), body)
}

func tunnel(client net.Conn, reader io.Reader, upstream net.Conn) {
	done := make(chan struct{}, 2)
	go func() { io.Copy(upstream, reader); done <- struct{}{} }()
	go func() { io.Copy(client, upstream); done <- struct{}{} }()
	<-done
}

// DialStream routes web requests through the installer mirror relay.
var DialStream func(context.Context, string, string) (net.Conn, error)

func ServeInternet(ctx context.Context, stream net.Conn) {
	p := ProxyServer{dial: func(_, addr string) (net.Conn, error) { return DialStream(ctx, "relay", addr) }}
	p.handle(stream)
}
