package update

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/creativeprojects/go-selfupdate"
)

const (
	repoOwner = "nerveband"
	repoName  = "cloak-agent"
)

// Upgrade installs the full platform archive, including the locked daemon tree.
// repair reinstalls an equal version; an older upstream release is never selected.
func Upgrade(currentVersion string, repair bool) (bool, error) {
	version, changed, err := upgrade(currentVersion, repair)
	if err == nil {
		if changed {
			fmt.Printf("Installed complete release %s. Existing sessions retain their original daemon; start a new session to use this release.\n", version)
		} else {
			fmt.Printf("Already up to date (latest: %s)\n", version)
		}
	}
	return changed, err
}

func upgrade(currentVersion string, repair bool) (string, bool, error) {
	if currentVersion == "dev" {
		return "", false, fmt.Errorf("development builds must be installed from their source checkout")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	updater, err := newUpdater()
	if err != nil {
		return "", false, err
	}
	latest, found, err := updater.DetectLatest(ctx, selfupdate.NewRepositorySlug(repoOwner, repoName))
	if err != nil {
		return "", false, err
	}
	if !found {
		return "", false, fmt.Errorf("no release found")
	}
	if latest.LessThan(currentVersion) || (latest.Equal(currentVersion) && !repair) {
		return latest.Version(), false, nil
	}
	if filepath.Base(latest.AssetName) != latest.AssetName {
		return "", false, fmt.Errorf("invalid release asset name")
	}
	for _, address := range []string{latest.AssetURL, latest.ValidationAssetURL} {
		parsed, err := url.Parse(address)
		if err != nil || parsed.Scheme != "https" || parsed.Host != "github.com" {
			return "", false, fmt.Errorf("invalid GitHub release asset URL")
		}
	}
	dir, err := os.MkdirTemp("", "cloak-agent-upgrade-")
	if err != nil {
		return "", false, err
	}
	defer os.RemoveAll(dir)
	archive := filepath.Join(dir, latest.AssetName)
	manifest := filepath.Join(dir, "checksums.txt")
	if err = download(ctx, latest.ValidationAssetURL, manifest, 1<<20); err != nil {
		return "", false, err
	}
	if err = download(ctx, latest.AssetURL, archive, maxArchiveBytes); err != nil {
		return "", false, err
	}
	if err = verifyChecksum(archive, manifest, latest.AssetName); err != nil {
		return "", false, err
	}
	bundle := filepath.Join(dir, "bundle")
	if err = os.Mkdir(bundle, 0700); err != nil {
		return "", false, err
	}
	if err = extractBundle(archive, bundle); err != nil {
		return "", false, err
	}
	root, err := appDir()
	if err != nil {
		return "", false, err
	}
	if err = InstallBundle(ctx, bundle, root, latest.Version()); err != nil {
		return "", false, err
	}
	return latest.Version(), true, nil
}

func newUpdater() (*selfupdate.Updater, error) {
	source, err := selfupdate.NewGitHubSource(selfupdate.GitHubConfig{})
	if err != nil {
		return nil, err
	}
	return selfupdate.NewUpdater(selfupdate.Config{
		Source:    source,
		Validator: &selfupdate.ChecksumValidator{UniqueFilename: "checksums.txt"},
	})
}

func appDir() (string, error) {
	if root := os.Getenv("CLOAK_AGENT_INSTALL_DIR"); root != "" {
		return filepath.Abs(root)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("cannot determine home directory: %w", err)
	}
	return filepath.Join(home, ".cloak-agent"), nil
}
