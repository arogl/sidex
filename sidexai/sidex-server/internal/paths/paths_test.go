package paths

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceSlug(t *testing.T) {
	if filepath.Separator != '/' {
		t.Skip("POSIX path literals; see TestSlugFromAbs and TestWorkspaceSlugHasNoInvalidChars for Windows")
	}
	tests := []struct {
		input string
		want  string
	}{
		{"/Users/bob/code/myapp", "Users-bob-code-myapp"},
		{"/home/alice/projects/web", "home-alice-projects-web"},
		{"/tmp/test", "tmp-test"},
	}

	for _, tt := range tests {
		got := WorkspaceSlug(tt.input)
		if got != tt.want {
			t.Errorf("WorkspaceSlug(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

// slugFromAbs takes the volume and separator as arguments, so the Windows cases
// run on every platform.
func TestSlugFromAbs(t *testing.T) {
	tests := []struct {
		name, abs, volume, sep, want string
	}{
		{"posix", "/Users/bob/code/myapp", "", "/", "Users-bob-code-myapp"},
		{"posix root", "/", "", "/", ""},
		{"windows drive", `C:\Users\bob\myapp`, "C:", `\`, "C-Users-bob-myapp"},
		{"windows lowercase drive", `e:\tmp\fake-project`, "e:", `\`, "e-tmp-fake-project"},
		{"windows drive root", `C:\`, "C:", `\`, "C"},
		{"windows unc", `\\server\share\proj`, `\\server\share`, `\`, "server-share-proj"},
		{"windows other drive differs", `D:\Users\bob\myapp`, "D:", `\`, "D-Users-bob-myapp"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := slugFromAbs(tt.abs, tt.volume, tt.sep)
			if got != tt.want {
				t.Errorf("slugFromAbs(%q, %q, %q) = %q, want %q", tt.abs, tt.volume, tt.sep, got, tt.want)
			}
			if strings.ContainsAny(got, `:\/`) {
				t.Errorf("slug %q contains a character that is invalid in a Windows directory name", got)
			}
		})
	}
}

// The slug becomes one directory name, so it must never contain a separator or
// a colon on the platform the tests run on.
func TestWorkspaceSlugHasNoInvalidChars(t *testing.T) {
	for _, in := range []string{t.TempDir(), "/tmp/test", `relative/dir`} {
		got := WorkspaceSlug(in)
		if strings.ContainsAny(got, `:\/`) {
			t.Errorf("WorkspaceSlug(%q) = %q contains an invalid directory name character", in, got)
		}
	}
}

func TestProjectDir(t *testing.T) {
	_ = os.Setenv("SIDEX_HOME", "/tmp/test-sidex-home")
	defer func() { _ = os.Unsetenv("SIDEX_HOME") }()

	const workspace = "/Users/bob/code/myapp"
	got := ProjectDir(workspace)
	want := filepath.Join("/tmp/test-sidex-home", "projects", WorkspaceSlug(workspace))
	if got != want {
		t.Errorf("ProjectDir = %q, want %q", got, want)
	}
}

func TestProjectMemoryMD(t *testing.T) {
	_ = os.Setenv("SIDEX_HOME", "/tmp/test-sidex-home")
	defer func() { _ = os.Unsetenv("SIDEX_HOME") }()

	const workspace = "/Users/bob/code/myapp"
	got := ProjectMemoryMD(workspace)
	want := filepath.Join("/tmp/test-sidex-home", "projects", WorkspaceSlug(workspace), "memory.md")
	if got != want {
		t.Errorf("ProjectMemoryMD = %q, want %q", got, want)
	}
}

func TestSidexHomeDefault(t *testing.T) {
	_ = os.Unsetenv("SIDEX_HOME")
	home, _ := os.UserHomeDir()
	got := SidexHome()
	want := filepath.Join(home, ".sidex")
	if got != want {
		t.Errorf("SidexHome() = %q, want %q", got, want)
	}
}

func TestSidexHomeOverride(t *testing.T) {
	_ = os.Setenv("SIDEX_HOME", "/custom/path")
	defer func() { _ = os.Unsetenv("SIDEX_HOME") }()

	got := SidexHome()
	if got != "/custom/path" {
		t.Errorf("SidexHome() = %q, want /custom/path", got)
	}
}
