//! Loads the bundled shell integration scripts into a shell as it starts, the way
//! VS Code does. The terminal relies on the markers these scripts print for
//! sticky scroll, command decorations and command navigation.

use std::path::Path;

/// Arguments and environment that make a shell load its integration script.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Injection {
    pub args: Vec<String>,
    pub env: Vec<(&'static str, String)>,
}

/// Returns `None` when the shell is not supported, or was started with
/// arguments that the injection would change the meaning of.
///
/// `zsh_dir` is the directory holding the integration scripts under their zsh
/// startup file names, and is only needed for zsh.
pub(crate) fn injection(
    shell: &str,
    args: &[String],
    scripts: &Path,
    zsh_dir: Option<&Path>,
) -> Option<Injection> {
    // Split on both separators so a Windows path is read correctly on any host.
    let name = shell.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);

    let is_login = |arg: &String| matches!(arg.as_str(), "-l" | "--login");
    let login = args.iter().any(is_login);
    let only_login_or_interactive = args.iter().all(|arg| is_login(arg) || arg == "-i");
    // Git Bash and PowerShell 5.1 do not accept the `\\?\` prefix.
    let script = |file: &str| {
        let path = scripts.join(file).to_string_lossy().into_owned();
        path.strip_prefix(r"\\?\")
            .map(str::to_string)
            .unwrap_or(path)
    };

    let mut env = vec![("VSCODE_INJECTION", "1".to_string())];
    let args = match name {
        "bash" if only_login_or_interactive => {
            // `--init-file` does not work with a login shell, so the script
            // reads the login files itself when told to.
            if login {
                env.push(("VSCODE_SHELL_LOGIN", "1".to_string()));
            }
            vec![
                "--init-file".to_string(),
                script("shellIntegration-bash.sh").replace('\\', "/"),
                "-i".to_string(),
            ]
        }
        "zsh" if only_login_or_interactive => {
            env.push(("ZDOTDIR", zsh_dir?.to_string_lossy().into_owned()));
            args.to_vec()
        }
        "fish" if only_login_or_interactive => {
            let mut out = args.to_vec();
            out.push("--init-command".to_string());
            out.push(format!(r#"source "{}""#, script("shellIntegration.fish")));
            out
        }
        "pwsh" | "powershell"
            if args
                .iter()
                .all(|arg| is_login(arg) || arg.eq_ignore_ascii_case("-nologo")) =>
        {
            let path = script("shellIntegration.ps1").replace('\'', "''");
            let mut out = args.to_vec();
            out.push("-noexit".to_string());
            out.push("-command".to_string());
            out.push(format!("try {{ . '{path}' }} catch {{}}"));
            out
        }
        _ => return None,
    };

    Some(Injection { args, env })
}

/// Copies the zsh scripts to the names zsh looks for in `ZDOTDIR`.
pub(crate) fn prepare_zsh_dir(scripts: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(target)?;
    for (source, name) in [
        ("shellIntegration-rc.zsh", ".zshrc"),
        ("shellIntegration-env.zsh", ".zshenv"),
        ("shellIntegration-profile.zsh", ".zprofile"),
        ("shellIntegration-login.zsh", ".zlogin"),
    ] {
        std::fs::copy(scripts.join(source), target.join(name))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(shell: &str, args: &[&str]) -> Option<Injection> {
        let args: Vec<String> = args.iter().map(ToString::to_string).collect();
        injection(shell, &args, Path::new("/s"), Some(Path::new("/z")))
    }

    fn has_env(injection: &Injection, key: &str) -> bool {
        injection.env.iter().any(|(k, _)| *k == key)
    }

    #[test]
    fn bash_login_is_passed_through_the_environment() {
        let got = run("/bin/bash", &["-l"]).unwrap();
        assert_eq!(got.args[0], "--init-file");
        assert!(got.args[1].ends_with("shellIntegration-bash.sh"));
        assert!(!got.args.contains(&"-l".to_string()));
        assert!(has_env(&got, "VSCODE_SHELL_LOGIN"));
    }

    #[test]
    fn git_bash_on_windows_is_recognised() {
        let got = run(r"C:\Program Files\Git\bin\bash.exe", &["--login", "-i"]).unwrap();
        assert!(!got.args[1].contains('\\'));
        assert!(has_env(&got, "VSCODE_SHELL_LOGIN"));
    }

    #[test]
    fn powershell_dot_sources_the_script() {
        let got = run(r"C:\Program Files\PowerShell\7\pwsh.exe", &[]).unwrap();
        assert_eq!(got.args[..2], ["-noexit", "-command"]);
        assert!(got.args[2].contains("shellIntegration.ps1"));
    }

    #[test]
    fn zsh_uses_the_prepared_directory() {
        let got = run("zsh", &["-l"]).unwrap();
        assert_eq!(got.args, ["-l"]);
        assert!(got.env.contains(&("ZDOTDIR", "/z".to_string())));
    }

    #[test]
    fn fish_keeps_its_arguments() {
        let got = run("fish", &["-l"]).unwrap();
        assert_eq!(got.args[..2], ["-l", "--init-command"]);
    }

    #[test]
    fn unsupported_shells_and_commands_are_left_alone() {
        assert_eq!(run("cmd.exe", &[]), None);
        assert_eq!(run("bash", &["-c", "make"]), None);
        assert_eq!(run("pwsh", &["-File", "x.ps1"]), None);
    }
}
