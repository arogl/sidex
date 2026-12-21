use super::{get_int, get_str, get_str_or, resolve_path, Args};
use crate::ToolContext;
use anyhow::{bail, Result};
use std::io::Read;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_OUTPUT_BYTES: usize = 100_000;

/// The shell commands run in on Windows, found the way VS Code finds its default terminal shell: PowerShell 7
/// first, then the Windows PowerShell that ships with the system, and `cmd` when neither is there.
#[cfg(any(windows, test))]
#[derive(Debug, Clone, PartialEq, Eq)]
enum WindowsShell {
    /// PowerShell 7 (`pwsh.exe`).
    Pwsh(std::path::PathBuf),
    /// Windows PowerShell 5.1 (`powershell.exe`).
    WindowsPowerShell(std::path::PathBuf),
    Cmd,
}

#[cfg(any(windows, test))]
impl WindowsShell {
    /// How the shell is named to the model when a command fails, so it can adjust its syntax.
    fn label(&self) -> &'static str {
        match self {
            Self::Pwsh(_) => "PowerShell 7",
            Self::WindowsPowerShell(_) => "Windows PowerShell 5.1",
            Self::Cmd => "cmd",
        }
    }
}

#[cfg(any(windows, test))]
impl WindowsShell {
    /// The short name the shell goes by in a prompt: what the model is told it is running in.
    fn short_name(&self) -> &'static str {
        match self {
            Self::Pwsh(_) => "pwsh",
            Self::WindowsPowerShell(_) => "powershell",
            Self::Cmd => "cmd",
        }
    }
}

/// A shell and the arguments that make it run one command line.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
struct ShellInvocation {
    program: String,
    args: Vec<String>,
}

/// The first file called `name` in the directories of `path_var` (the value of `PATH`).
#[cfg(any(windows, test))]
fn find_in_path(name: &str, path_var: Option<&std::ffi::OsStr>) -> Option<std::path::PathBuf> {
    std::env::split_paths(path_var?)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

/// Where PowerShell 7 is installed, best first: the versions under each Program Files folder (the highest
/// version number first), the .NET global tool folder, Scoop, and last the preview builds. The Microsoft Store
/// install puts a `pwsh.exe` alias in a folder that is on the `PATH`, so the `PATH` search covers it.
#[cfg(any(windows, test))]
fn pwsh_install_locations(
    env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;

    let mut program_files: Vec<PathBuf> = Vec::new();
    for var in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(dir) = env(var).map(PathBuf::from) {
            if !program_files.contains(&dir) {
                program_files.push(dir);
            }
        }
    }

    // `7`, `7-preview` and so on, split into the release folders and the preview ones.
    let mut releases: Vec<(u32, PathBuf)> = Vec::new();
    let mut previews: Vec<(u32, PathBuf)> = Vec::new();
    for base in &program_files {
        let Ok(entries) = std::fs::read_dir(base.join("PowerShell")) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let digits: String = name.chars().take_while(char::is_ascii_digit).collect();
            let Ok(version) = digits.parse::<u32>() else {
                continue;
            };
            let exe = entry.path().join("pwsh.exe");
            match &name[digits.len()..] {
                "" => releases.push((version, exe)),
                "-preview" => previews.push((version, exe)),
                _ => {}
            }
        }
    }
    releases.sort_by(|a, b| b.0.cmp(&a.0));
    previews.sort_by(|a, b| b.0.cmp(&a.0));

    let home = env("USERPROFILE").map(PathBuf::from);
    let mut found: Vec<PathBuf> = releases.into_iter().map(|(_, exe)| exe).collect();
    if let Some(home) = &home {
        found.push(home.join(".dotnet").join("tools").join("pwsh.exe"));
    }
    let scoop = env("SCOOP")
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join("scoop")));
    if let Some(scoop) = scoop {
        found.push(
            scoop
                .join("apps")
                .join("pwsh")
                .join("current")
                .join("pwsh.exe"),
        );
    }
    found.extend(previews.into_iter().map(|(_, exe)| exe));
    found
}

/// Picks the shell the way VS Code does for its default terminal profile. PowerShell 7 is looked for in the
/// `PATH` first (a folder only the user or an administrator controls) and then in its usual install locations.
#[cfg(any(windows, test))]
fn detect_windows_shell(env: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> WindowsShell {
    use std::path::PathBuf;

    if let Some(pwsh) = find_in_path("pwsh.exe", env("PATH").as_deref()) {
        return WindowsShell::Pwsh(pwsh);
    }
    if let Some(pwsh) = pwsh_install_locations(env)
        .into_iter()
        .find(|p| p.is_file())
    {
        return WindowsShell::Pwsh(pwsh);
    }
    // A 32-bit process on 64-bit Windows would be redirected away from the 64-bit PowerShell.
    let system32 = if env("PROCESSOR_ARCHITEW6432").is_some() {
        "Sysnative"
    } else {
        "System32"
    };
    if let Some(windir) = env("windir").or_else(|| env("SystemRoot")) {
        let powershell = PathBuf::from(windir)
            .join(system32)
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if powershell.is_file() {
            return WindowsShell::WindowsPowerShell(powershell);
        }
    }
    WindowsShell::Cmd
}

/// How to run `command` in `shell`.
///
/// `-Command` reports 0 or 1 whatever a native program returned, so the command is followed by a line that
/// passes the last native exit code on; the agent reports it as `exit code: N`.
#[cfg(any(windows, test))]
fn windows_shell_invocation(shell: &WindowsShell, command: &str) -> ShellInvocation {
    match shell {
        WindowsShell::Pwsh(path) | WindowsShell::WindowsPowerShell(path) => ShellInvocation {
            program: path.to_string_lossy().into_owned(),
            args: vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-Command".into(),
                format!("{command}\nif ($LASTEXITCODE) {{ exit $LASTEXITCODE }}"),
            ],
        },
        WindowsShell::Cmd => ShellInvocation {
            program: "cmd".into(),
            args: vec!["/C".into(), command.into()],
        },
    }
}

/// Added to the output of a failed command on Windows. The model writes `sh` by habit and cannot see which
/// shell ran its command, so the failure says.
#[cfg(any(windows, test))]
fn windows_shell_hint(shell: &WindowsShell) -> String {
    format!(
        "\n(this command ran in {} on Windows, not in sh; use that shell's syntax)",
        shell.label()
    )
}

/// The shell the shell tool runs commands in, by its short name (`pwsh`, `powershell`, `cmd` on Windows, `sh` elsewhere).
pub fn shell_name() -> &'static str {
    #[cfg(windows)]
    {
        detect_windows_shell(&|name| std::env::var_os(name)).short_name()
    }
    #[cfg(not(windows))]
    {
        "sh"
    }
}

/// Whether the shell tool runs commands in PowerShell here (for tests that have to pick their syntax).
#[cfg(all(windows, test))]
pub(crate) fn runs_in_powershell() -> bool {
    !matches!(
        detect_windows_shell(&|name| std::env::var_os(name)),
        WindowsShell::Cmd
    )
}

/// The command to run, and the hint to add when it fails (empty where commands run in `sh`).
fn build_shell_command(command: &str) -> (Command, String) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let shell = detect_windows_shell(&|name| std::env::var_os(name));
        let invocation = windows_shell_invocation(&shell, command);
        let mut cmd = Command::new(invocation.program);
        cmd.args(invocation.args).creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        (cmd, windows_shell_hint(&shell))
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", command]);
        (cmd, String::new())
    }
}

/// Truncate `s` to at most `max_bytes` bytes on a valid UTF-8 char boundary.
fn truncate_utf8(s: &mut String, max_bytes: usize) {
    if s.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
}

pub fn run(args: &Args, ctx: &ToolContext) -> Result<String> {
    let command = get_str(args, "command");
    if command.is_empty() {
        bail!("command is required");
    }
    let timeout_sec = get_int(args, "timeout", 30).clamp(1, 300) as u64;
    let work_dir = resolve_path(ctx, get_str_or(args, "working_directory", &ctx.cwd));

    if !std::path::Path::new(&work_dir).is_dir() {
        bail!("working_directory {work_dir:?} does not exist");
    }

    let (mut shell_command, failure_hint) = build_shell_command(command);
    let mut child = shell_command
        .current_dir(&work_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| anyhow::anyhow!("failed to spawn: {e}"))?;

    // Drain stdout and stderr concurrently so commands emitting more than the
    // OS pipe buffer do not deadlock while we wait for exit.
    let stdout_handle = child.stdout.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });

    let timeout = Duration::from_secs(timeout_sec);
    let start = Instant::now();
    let mut poll_delay = Duration::from_millis(2);

    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    // Kill while we still own the unreaped Child handle (avoids PID reuse).
                    let _ = child.kill();
                    let _ = child.wait();
                    bail!("command timed out after {timeout_sec}s and was killed");
                }
                thread::sleep(poll_delay);
                poll_delay = (poll_delay * 2).min(Duration::from_millis(25));
            }
            Err(e) => bail!("failed to wait on process: {e}"),
        }
    };

    let mut result = String::new();
    if let Some(handle) = stdout_handle {
        if let Ok(bytes) = handle.join() {
            result.push_str(&String::from_utf8_lossy(&bytes));
        }
    }
    if let Some(handle) = stderr_handle {
        if let Ok(bytes) = handle.join() {
            if !bytes.is_empty() {
                result.push_str(&String::from_utf8_lossy(&bytes));
            }
        }
    }
    if !status.success() {
        if let Some(code) = status.code() {
            result.push_str(&format!("\nexit code: {code}"));
        }
        result.push_str(&failure_hint);
    }
    if result.is_empty() {
        result = "(command produced no output)".into();
    }
    if result.len() > MAX_OUTPUT_BYTES {
        truncate_utf8(&mut result, MAX_OUTPUT_BYTES);
        result.push_str("\n...(truncated)");
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_windows_shell_has_its_short_name() {
        assert_eq!(WindowsShell::Pwsh("pwsh.exe".into()).short_name(), "pwsh");
        assert_eq!(
            WindowsShell::WindowsPowerShell("powershell.exe".into()).short_name(),
            "powershell"
        );
        assert_eq!(WindowsShell::Cmd.short_name(), "cmd");
    }

    #[cfg(not(windows))]
    #[test]
    fn commands_run_in_sh_off_windows() {
        assert_eq!(shell_name(), "sh");
    }

    #[test]
    fn truncate_utf8_respects_char_boundary() {
        // 'é' is 2 bytes (0xC3 0xA9); placing it across the 5-byte boundary
        // would panic with String::truncate(5).
        let mut s = "aaaaé".to_string(); // 4 + 2 = 6 bytes
        truncate_utf8(&mut s, 5);
        assert_eq!(s, "aaaa");

        // 4-byte emoji straddling boundary
        let mut emoji = "ab😀cd".to_string(); // 2 + 4 + 2 = 8 bytes
        truncate_utf8(&mut emoji, 4);
        assert_eq!(emoji, "ab");
    }

    #[test]
    fn find_in_path_returns_the_first_directory_holding_the_file() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        std::fs::write(second.path().join("pwsh.exe"), "").unwrap();
        let path = std::env::join_paths([first.path(), second.path()]).unwrap();
        assert_eq!(
            find_in_path("pwsh.exe", Some(&path)),
            Some(second.path().join("pwsh.exe"))
        );

        std::fs::write(first.path().join("pwsh.exe"), "").unwrap();
        assert_eq!(
            find_in_path("pwsh.exe", Some(&path)),
            Some(first.path().join("pwsh.exe"))
        );
    }

    #[test]
    fn find_in_path_finds_nothing_without_the_file_a_path_or_with_only_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(find_in_path("pwsh.exe", Some(&path)), None);
        assert_eq!(find_in_path("pwsh.exe", None), None);

        // a folder that happens to be called pwsh.exe is not a shell
        std::fs::create_dir(dir.path().join("pwsh.exe")).unwrap();
        assert_eq!(find_in_path("pwsh.exe", Some(&path)), None);
    }

    use std::collections::HashMap;
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};

    fn env_of(pairs: &[(&str, &Path)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), v.as_os_str().to_os_string()))
            .collect();
        move |name| map.get(name).cloned()
    }

    fn touch(path: &Path) -> PathBuf {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
        path.to_path_buf()
    }

    #[test]
    fn pwsh_in_the_path_wins_over_the_install_folders() {
        let dir = tempfile::tempdir().unwrap();
        let in_path = touch(&dir.path().join("bin").join("pwsh.exe"));
        touch(&dir.path().join("pf/PowerShell/7/pwsh.exe"));
        let path = dir.path().join("bin");
        let pf = dir.path().join("pf");
        let env = env_of(&[("PATH", &path), ("ProgramW6432", &pf)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(in_path));
    }

    #[test]
    fn pwsh_is_found_in_program_files_when_it_is_not_in_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let installed = touch(&dir.path().join("pf/PowerShell/7/pwsh.exe"));
        let pf = dir.path().join("pf");
        let env = env_of(&[("ProgramW6432", &pf)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(installed));
    }

    #[test]
    fn the_highest_installed_version_wins_and_previews_come_last() {
        let dir = tempfile::tempdir().unwrap();
        touch(&dir.path().join("pf/PowerShell/7/pwsh.exe"));
        let newest = touch(&dir.path().join("pf/PowerShell/10/pwsh.exe"));
        touch(&dir.path().join("pf/PowerShell/11-preview/pwsh.exe"));
        touch(&dir.path().join("pf/PowerShell/Modules/pwsh.exe"));
        let pf = dir.path().join("pf");
        let env = env_of(&[("ProgramFiles", &pf)]);
        let locations = pwsh_install_locations(&env);
        assert_eq!(locations.first(), Some(&newest));
        assert!(locations
            .last()
            .unwrap()
            .to_string_lossy()
            .contains("11-preview"));
        assert!(!locations
            .iter()
            .any(|p| p.to_string_lossy().contains("Modules")));
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(newest));
    }

    #[test]
    fn a_preview_is_used_when_it_is_all_there_is() {
        let dir = tempfile::tempdir().unwrap();
        let preview = touch(&dir.path().join("pf/PowerShell/7-preview/pwsh.exe"));
        let pf = dir.path().join("pf");
        let env = env_of(&[("ProgramFiles", &pf)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(preview));
    }

    #[test]
    fn the_dotnet_tool_and_scoop_installs_are_found() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let tool = touch(&home.join(".dotnet/tools/pwsh.exe"));
        let env = env_of(&[("USERPROFILE", &home)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(tool));

        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let scoop = touch(&home.join("scoop/apps/pwsh/current/pwsh.exe"));
        let env = env_of(&[("USERPROFILE", &home)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Pwsh(scoop));
    }

    #[test]
    fn windows_powershell_is_next_and_a_32_bit_process_looks_in_sysnative() {
        let dir = tempfile::tempdir().unwrap();
        let system32 = touch(
            &dir.path()
                .join("win/System32/WindowsPowerShell/v1.0/powershell.exe"),
        );
        let sysnative = touch(
            &dir.path()
                .join("win/Sysnative/WindowsPowerShell/v1.0/powershell.exe"),
        );
        let windir = dir.path().join("win");
        let env = env_of(&[("windir", &windir)]);
        assert_eq!(
            detect_windows_shell(&env),
            WindowsShell::WindowsPowerShell(system32)
        );

        let wow = Path::new("AMD64");
        let env = env_of(&[("windir", &windir), ("PROCESSOR_ARCHITEW6432", wow)]);
        assert_eq!(
            detect_windows_shell(&env),
            WindowsShell::WindowsPowerShell(sysnative)
        );
    }

    #[test]
    fn cmd_is_the_last_resort() {
        let dir = tempfile::tempdir().unwrap();
        let windir = dir.path().join("win"); // no powershell.exe in it
        let env = env_of(&[("windir", &windir)]);
        assert_eq!(detect_windows_shell(&env), WindowsShell::Cmd);
        assert_eq!(detect_windows_shell(&env_of(&[])), WindowsShell::Cmd);
    }

    #[test]
    fn both_powershells_get_the_same_arguments_and_cmd_gets_c() {
        for shell in [
            WindowsShell::Pwsh(PathBuf::from(r"C:\pwsh.exe")),
            WindowsShell::WindowsPowerShell(PathBuf::from(r"C:\powershell.exe")),
        ] {
            let invocation = windows_shell_invocation(&shell, "echo hi");
            assert!(
                invocation.program.ends_with("pwsh.exe")
                    || invocation.program.ends_with("powershell.exe")
            );
            assert_eq!(
                &invocation.args[..4],
                ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]
            );
            let script = &invocation.args[4];
            assert!(script.starts_with("echo hi\n"), "{script}");
            assert!(script.contains("exit $LASTEXITCODE"), "{script}");
        }
        assert_eq!(
            windows_shell_invocation(&WindowsShell::Cmd, "echo hi & exit 3"),
            ShellInvocation {
                program: "cmd".into(),
                args: vec!["/C".into(), "echo hi & exit 3".into()],
            }
        );
    }

    #[test]
    fn a_failed_command_says_which_shell_ran_it() {
        let hint = windows_shell_hint(&WindowsShell::Pwsh(PathBuf::from("pwsh.exe")));
        assert!(
            hint.contains("PowerShell 7") && hint.contains("not in sh"),
            "{hint}"
        );
        assert!(windows_shell_hint(&WindowsShell::Cmd).contains("cmd"));
        assert!(
            windows_shell_hint(&WindowsShell::WindowsPowerShell(PathBuf::from("p")))
                .contains("5.1")
        );
    }
}
