package prp

// package.go — desktop-side package forwarding.
//
// When prp-install asks for its base package set over the ask channel, prpd
// turns that into a "packages.request". The desktop resolves the requested
// names against the device's signed feather repository index, pulls the
// dependency closure, verifies every archive (sha256 + minisign signature),
// and streams a tar archive to the device via `prpd receive-packages <id>`.
//
// Tar layout (top-level, matching prp-install's local package directory):
//
//	<archive>.feather
//	<archive>.feather.sig
//	order.txt          dependency order (deps first), one filename per line
//
import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"

	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/pelletier/go-toml/v2"

	"github.com/PeacockProject/installer-web/internal/catalog"
)

const (
	maxFeatherIndexBytes = 16 << 20
	maxFeatherSigBytes   = 1 << 20
	maxFeatherPkgBytes   = 8 << 30 // sanity ceiling per archive
)

// featherIndex is the subset of a feather repo index.toml we consume.
type featherIndex struct {
	Packages []featherPackage `toml:"package"`
}

type featherPackage struct {
	Name      string   `toml:"name"`
	Version   string   `toml:"version"`
	Arch      string   `toml:"arch"`
	Archive   string   `toml:"archive"`
	SHA256    string   `toml:"sha256"`
	Size      int64    `toml:"size"`
	Depends   []string `toml:"depends"`
	Provides  []string `toml:"provides"`
	Conflicts []string `toml:"conflicts"`
}

func parseFeatherIndex(data []byte) (*featherIndex, error) {
	var idx featherIndex
	if err := toml.Unmarshal(data, &idx); err != nil {
		return nil, fmt.Errorf("parse feather index: %w", err)
	}
	for i := range idx.Packages {
		p := &idx.Packages[i]
		if p.Name == "" || p.Version == "" || p.Archive == "" {
			return nil, fmt.Errorf("feather index: package %d missing name/version/archive", i)
		}
		if err := validateArchiveRelPath(p.Archive); err != nil {
			return nil, fmt.Errorf("feather index: package %s: %w", p.Name, err)
		}
	}
	return &idx, nil
}

func validateArchiveRelPath(rel string) error {
	if rel == "" || strings.Contains(rel, "\\") || strings.HasPrefix(rel, "/") {
		return fmt.Errorf("unsafe archive path %q", rel)
	}
	clean := path.Clean(rel)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return fmt.Errorf("unsafe archive path %q", rel)
	}
	return nil
}

// PackageFetcher downloads/verifies package sets and uploads them to prpd.
type PackageFetcher struct {
	BaseURL    string
	Key        *catalog.PublicKey
	HTTPClient *http.Client
}

func (f *PackageFetcher) httpClient() *http.Client {
	if f.HTTPClient != nil {
		return f.HTTPClient
	}
	return &http.Client{Timeout: 60 * time.Second}
}

func (f *PackageFetcher) ForwardRequest(ctx context.Context, transport Transport, req PackagesRequest, progress func(ResourceEvent)) (PackagesResult, error) {
	if transport == nil {
		return PackagesResult{OK: false, Error: "no PRP transport for package upload"}, nil
	}
	emit := func(ev ResourceEvent) {
		if progress != nil {
			progress(ev)
		}
	}
	arch := req.Arch
	if arch == "" {
		arch = "aarch64"
	}
	if arch != "aarch64" && arch != "armv7" && arch != "x86_64" {
		return PackagesResult{}, errors.New("unknown package architecture")
	}
	repoURL := f.BaseURL + arch
	if !regexp.MustCompile("^[a-zA-Z0-9._-]{1,128}$").MatchString(req.RequestID) {
		return PackagesResult{}, errors.New("invalid request id")
	}
	if req.RequestID == "" {
		err := errors.New("packages.request missing requestId")
		return PackagesResult{OK: false, Error: err.Error()}, err
	}
	if len(req.Packages) == 0 {
		return PackagesResult{OK: false, Error: "device requested no packages"}, nil
	}

	emit(ResourceEvent{
		Status:  "resolving",
		Total:   len(req.Packages),
		Message: fmt.Sprintf("Resolving %d package(s) from the signed mirror index", len(req.Packages)),
	})
	repo, err := f.loadIndex(ctx, repoURL)
	if err != nil {
		emit(ResourceEvent{Status: "error", Error: err.Error(), Message: err.Error()})
		return PackagesResult{OK: false, Error: err.Error()}, err
	}
	selected, err := resolveFeatherPackages(repo, req.Packages, arch)
	if err != nil {
		emit(ResourceEvent{Status: "error", Error: err.Error(), Message: err.Error()})
		return PackagesResult{OK: false, Error: err.Error()}, err
	}
	if len(selected) == 0 {
		err := errors.New("package resolution produced an empty set")
		return PackagesResult{OK: false, Error: err.Error()}, err
	}

	var stdout, stderr bytes.Buffer
	cmd := ReceiveCommand + req.RequestID
	tarFile, writer := io.Pipe()
	defer tarFile.Close()
	go func() { writer.CloseWithError(f.pack(ctx, writer, repoURL, selected, emit)) }()
	if err := transport.Exec(ctx, cmd, tarFile, &stdout, &stderr); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return PackagesResult{}, fmt.Errorf("package upload failed: %w: %s", err, msg)
		}
		return PackagesResult{}, fmt.Errorf("package upload failed: %w", err)
	}
	dest := strings.TrimSpace(stdout.String())
	if dest == "" {
		return PackagesResult{}, errors.New("package upload failed: device did not report a destination path")
	}
	if i := strings.IndexByte(dest, '\n'); i >= 0 {
		dest = strings.TrimSpace(dest[:i])
	}
	if !strings.HasPrefix(dest, "/") {
		return PackagesResult{}, fmt.Errorf("package upload failed: unexpected destination path %q", dest)
	}
	return PackagesResult{OK: true, Source: "upload", Path: dest}, nil
}

func (f *PackageFetcher) signed(ctx context.Context, u string, max int64) ([]byte, []byte, error) {
	b, e := f.fetchBytes(ctx, u, max)
	if e != nil {
		return nil, nil, e
	}
	sig, e := f.fetchBytes(ctx, u+".sig", maxFeatherSigBytes)
	if e != nil {
		return nil, nil, e
	}
	parsed, e := catalog.ParseSignature(string(sig))
	if e != nil {
		return nil, nil, e
	}
	return b, sig, f.Key.VerifyBytes(b, parsed)
}
func (f *PackageFetcher) loadIndex(ctx context.Context, u string) (*featherIndex, error) {
	b, _, e := f.signed(ctx, u+"/index.toml", maxFeatherIndexBytes)
	if e != nil {
		return nil, e
	}
	return parseFeatherIndex(b)
}
func (f *PackageFetcher) pack(ctx context.Context, w io.Writer, u string, selected []featherPackage, emit func(ResourceEvent)) error {
	tw := tar.NewWriter(w)
	var order strings.Builder
	for i, p := range selected {
		name := path.Base(p.Archive)
		emit(ResourceEvent{Status: "downloading", Name: name, Index: i + 1, Total: len(selected), Percent: i * 100 / len(selected), Message: "Verifying " + name})
		b, sig, e := f.signed(ctx, u+"/"+p.Archive, 256<<20)
		if e != nil {
			return e
		}
		if (p.Size > 0 && int64(len(b)) != p.Size) || fmt.Sprintf("%x", sha256.Sum256(b)) != p.SHA256 {
			return fmt.Errorf("invalid archive %s", name)
		}
		emit(ResourceEvent{Status: "uploading", Name: name, Index: i + 1, Total: len(selected), Percent: i * 100 / len(selected), Message: "Sending " + name})
		if e = addBytesToTar(tw, b, name); e != nil {
			return e
		}
		if e = addBytesToTar(tw, sig, name+".sig"); e != nil {
			return e
		}
		order.WriteString(name + "\n")
	}
	if e := addBytesToTar(tw, []byte(order.String()), "order.txt"); e != nil {
		return e
	}
	return tw.Close()
}
func addBytesToTar(tw *tar.Writer, data []byte, name string) error {
	hdr := &tar.Header{
		Name:     name,
		Mode:     0o644,
		Size:     int64(len(data)),
		Typeflag: tar.TypeReg,
		ModTime:  time.Now(),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

// fetchBytes downloads a small URL (index/signature) into memory.
func (f *PackageFetcher) fetchBytes(ctx context.Context, rawURL string, limit int64) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("unsupported URL scheme %q", u.Scheme)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "peacock-gui/prp-packages")
	resp, err := f.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %s", resp.Status)
	}
	reader := io.LimitReader(resp.Body, limit+1)
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("response exceeds %d bytes", limit)
	}
	return data, nil
}

func resolveFeatherPackages(idx *featherIndex, requested []PackageRequestItem, arch string) ([]featherPackage, error) {
	if idx == nil {
		return nil, errors.New("empty package index")
	}
	archOK := func(p *featherPackage) bool {
		if arch == "" || p.Arch == "" || strings.EqualFold(p.Arch, "any") {
			return true
		}
		return strings.EqualFold(p.Arch, arch)
	}
	bestByName := func(name string, version string) *featherPackage {
		var best *featherPackage
		for i := range idx.Packages {
			p := &idx.Packages[i]
			if p.Name != name || !archOK(p) {
				continue
			}
			if version != "" {
				if p.Version != version {
					continue
				}
			}
			if best == nil || compareFeatherVersions(p.Version, best.Version) > 0 {
				best = p
			}
		}
		return best
	}
	bestByProvides := func(capName string) *featherPackage {
		var best *featherPackage
		for i := range idx.Packages {
			p := &idx.Packages[i]
			if !archOK(p) {
				continue
			}
			provided := false
			for _, prov := range p.Provides {
				if bareDepName(prov) == capName {
					provided = true
					break
				}
			}
			if !provided {
				continue
			}
			if best == nil || compareFeatherVersions(p.Version, best.Version) > 0 {
				best = p
			}
		}
		return best
	}

	var out []featherPackage
	done := make(map[string]bool)
	visiting := make(map[string]bool)
	var resolveOne func(spec, pinnedVersion string) error
	resolveOne = func(spec, pinnedVersion string) error {
		name := bareDepName(spec)
		if name == "" {
			return nil
		}
		if done[name] || visiting[name] {
			return nil
		}
		p := bestByName(name, pinnedVersion)
		if p == nil {
			p = bestByProvides(name)
		}
		if p == nil {
			if pinnedVersion != "" {
				return fmt.Errorf("package %s version %s not found in the signed index", name, pinnedVersion)
			}
			return fmt.Errorf("package %s not found in the signed index", name)
		}
		visiting[name] = true
		for _, dep := range p.Depends {
			if err := resolveOne(dep, ""); err != nil {
				return err
			}
		}
		delete(visiting, name)
		done[name] = true
		done[p.Name] = true
		out = append(out, *p)
		return nil
	}
	for _, req := range requested {
		if err := resolveOne(req.Name, strings.TrimSpace(req.Version)); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// bareDepName mirrors feather's dep_name: strip version constraints at the
// first space or comparison operator.
func bareDepName(spec string) string {
	spec = strings.TrimSpace(spec)
	if i := strings.IndexAny(spec, " \t><=!"); i >= 0 {
		spec = spec[:i]
	}
	return spec
}

// compareFeatherVersions compares dotted versions numerically when both
// segments are all digits, lexically otherwise, with shorter versions smaller.
func compareFeatherVersions(a, b string) int {
	as := strings.Split(a, ".")
	bs := strings.Split(b, ".")
	n := len(as)
	if len(bs) > n {
		n = len(bs)
	}
	for i := 0; i < n; i++ {
		var sa, sb string
		if i < len(as) {
			sa = as[i]
		}
		if i < len(bs) {
			sb = bs[i]
		}
		ai, aerr := strconv.ParseInt(sa, 10, 64)
		bi, berr := strconv.ParseInt(sb, 10, 64)
		if aerr == nil && berr == nil {
			if ai != bi {
				if ai < bi {
					return -1
				}
				return 1
			}
			continue
		}
		if sa != sb {
			if sa < sb {
				return -1
			}
			return 1
		}
	}
	return 0
}
