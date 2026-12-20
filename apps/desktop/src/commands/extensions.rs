use crate::commands::extension_platform::{read_extension_manifest, ExtensionManifest};
use serde::Serialize;
use sidex_extensions::contributions::{parse_contributions, ContributionPoint};
use sidex_extensions::installer::{
    install_from_vsix as crate_install_from_vsix, uninstall as crate_uninstall,
};
use sidex_extensions::manifest::sanitize_ext_id;
use sidex_extensions::marketplace::{current_target_platform, MarketplaceClient};
use sidex_extensions::paths::user_extensions_dir;
use sidex_extensions::vsix::{install_package, unpack_vsix, validate_vsix};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::Mutex;

/// Shared marketplace client — one HTTP connection pool per process,
/// so searches don't re-do TCP+TLS handshakes on every keystroke.
/// The client also owns the in-process query cache, which was
/// previously wiped every call because a fresh client was constructed.
pub struct MarketplaceClientState {
    inner: Mutex<MarketplaceClient>,
}

impl Default for MarketplaceClientState {
    fn default() -> Self {
        Self::new()
    }
}

impl MarketplaceClientState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(MarketplaceClient::new()),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct InstalledExtension {
    pub id: String,
    pub name: String,
    pub version: String,
    pub path: String,
}

fn to_installed(
    manifest: &sidex_extensions::manifest::ExtensionManifest,
    path: &Path,
) -> InstalledExtension {
    InstalledExtension {
        id: manifest.canonical_id(),
        name: if manifest.display_name.is_empty() {
            manifest.name.clone()
        } else {
            manifest.display_name.clone()
        },
        version: manifest.version.clone(),
        path: path.to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub async fn install_extension(vsix_path: String) -> Result<InstalledExtension, String> {
    let vsix = Path::new(&vsix_path);
    if !vsix.exists() {
        return Err(format!("VSIX not found: {vsix_path}"));
    }

    let target_dir = user_extensions_dir();
    let installed =
        crate_install_from_vsix(vsix, &target_dir).map_err(|e| format!("install: {e:#}"))?;
    let safe_id = sanitize_ext_id(&installed.canonical_id()).map_err(|e| format!("{e:#}"))?;
    let ext_dir = target_dir.join(&safe_id);

    log::info!("installed extension {safe_id} to {}", ext_dir.display());
    Ok(to_installed(&installed, &ext_dir))
}

/// Ensures a marketplace download URL targets the current platform.
///
/// This is the authoritative fallback for platform detection. The frontend
/// resolves `targetPlatform` at runtime from `navigator.userAgent` and a
/// WebGL-based architecture probe (see `index.html` / `public/sidex-env.js`),
/// which can be wrong in `WKWebView` - e.g. when `WEBGL_debug_renderer_info` is
/// disabled the architecture is misdetected, and when detection fails the
/// platform resolves to `UNKNOWN`. A wrong value causes the gallery to
/// select a version built for a different OS (e.g. `linux-x64` on macOS), and
/// the download URL it returns then carries `targetPlatform=linux-x64`.
///
/// `current_target_platform()` is resolved at *compile time* via `cfg!`, so it
/// is always correct for the host regardless of what the frontend detected.
/// This function:
///
/// - leaves the URL untouched when it already carries a matching
///   `targetPlatform`, or `universal`/`web` (an extension built for every platform),
/// - **replaces** a mismatched `targetPlatform` value with the current
///   platform (instead of trusting the frontend's selection), and
/// - appends `targetPlatform=<current>` when the URL has none.
fn ensure_target_platform(url: &str) -> String {
    let platform = current_target_platform();
    match extract_target_platform(url) {
        Some(existing) if existing == platform => url.to_string(),
        // `universal` and `web` name an extension built for every platform, not the wrong OS, so a
        // platform build of it does not exist and replacing the value gives a 404.
        Some("universal" | "web") => url.to_string(),
        Some(existing) => {
            log::info!(
                "replacing mismatched targetPlatform='{existing}' with '{platform}' in download url"
            );
            replace_target_platform(url, platform)
        }
        None => append_target_platform(url, platform),
    }
}

/// Extracts the value of the `targetPlatform` query parameter, if present.
fn extract_target_platform(url: &str) -> Option<&str> {
    let key = "targetPlatform=";
    let idx = url.find(key)?;
    let start = idx + key.len();
    let rest = &url[start..];
    // Value runs until the next query separator (`&`), fragment (`#`), or end.
    let end = rest.find(['&', '#']).unwrap_or(rest.len());
    Some(&rest[..end])
}

/// Replaces the value of an existing `targetPlatform` parameter.
fn replace_target_platform(url: &str, new_platform: &str) -> String {
    let key = "targetPlatform=";
    let Some(idx) = url.find(key) else {
        return append_target_platform(url, new_platform);
    };
    let start = idx + key.len();
    let rest = &url[start..];
    let end = rest.find(['&', '#']).unwrap_or(rest.len());
    let mut result = String::with_capacity(url.len() + new_platform.len());
    result.push_str(&url[..start]);
    result.push_str(new_platform);
    result.push_str(&rest[end..]);
    result
}

/// Appends a `targetPlatform` parameter to a URL that has none.
fn append_target_platform(url: &str, platform: &str) -> String {
    // Keep any fragment after the query string.
    let (base, fragment) = match url.find('#') {
        Some(idx) => (&url[..idx], &url[idx..]),
        None => (url, ""),
    };
    let sep = if base.contains('?') { '&' } else { '?' };
    format!("{base}{sep}targetPlatform={platform}{fragment}")
}

/// Rewrites the platform baked into an Open VSX VSIX URL.
///
/// For platform-specific builds the URL carries the platform both as a path
/// segment and in the filename, e.g.
/// `.../{platform}/{version}/file/{ns}.{name}-{version}@{platform}.vsix`.
/// Open VSX serves whatever platform the URL names and ignores the
/// `targetPlatform` query parameter, so to download the right platform we swap
/// the platform token. No-op when the URL has no `@{platform}.vsix` suffix or
/// already targets `new_platform`.
fn rewrite_vsix_platform(url: &str, new_platform: &str) -> String {
    let (path, query) = match url.find(['?', '#']) {
        Some(i) => url.split_at(i),
        None => (url, ""),
    };
    let Some(at_idx) = path.rfind('@') else {
        return url.to_string();
    };
    let after_at = &path[at_idx + 1..];
    let Some(vsix_idx) = after_at.find(".vsix") else {
        return url.to_string();
    };
    let old_platform = &after_at[..vsix_idx];
    if old_platform.is_empty() || old_platform == new_platform {
        return url.to_string();
    }
    let rewritten = path.replace(old_platform, new_platform);
    log::info!("rewrote vsix platform: {old_platform} -> {new_platform} ({rewritten})");
    format!("{rewritten}{query}")
}

/// Builds the platform-specific form of an Open VSX VSIX URL that names no
/// platform at all.
///
/// Such a URL, for example
/// `https://open-vsx.org/api/{ns}/{name}/{version}/file/{ns}.{name}-{version}.vsix`,
/// is served as the universal build, which for extensions that ship native
/// binaries inside a per-platform VSIX (rust-analyzer's `server/` folder) has no
/// binary. Open VSX serves the platform build at
/// `.../api/{ns}/{name}/{platform}/{version}/file/{ns}.{name}-{version}@{platform}.vsix`.
///
/// Returns `None` when the URL is not an Open VSX download URL of that shape or
/// already names a platform. The caller must fall back to the original URL,
/// because many extensions are universal and have no platform build.
fn add_platform_to_vsix_url(url: &str, platform: &str) -> Option<String> {
    let (prefix, tail) = url.split_once("/api/")?;
    let (tail, query) = match tail.find(['?', '#']) {
        Some(i) => tail.split_at(i),
        None => (tail, ""),
    };
    let parts: Vec<&str> = tail.split('/').collect();
    // [namespace, name, version, "file", "{namespace}.{name}-{version}.vsix"]
    let [namespace, name, version, "file", filename] = parts.as_slice() else {
        return None;
    };
    let stem = filename.strip_suffix(".vsix")?;
    if stem.contains('@') {
        return None;
    }
    Some(format!(
        "{prefix}/api/{namespace}/{name}/{platform}/{version}/file/{stem}@{platform}.vsix{query}"
    ))
}

/// Downloads the first URL that answers with success, in order. Returns the
/// last failure when none do.
async fn download_first_ok(urls: &[String]) -> Result<Vec<u8>, String> {
    let mut last_err = String::from("no download url");
    for url in urls {
        log::info!("downloading extension from {url}");
        match reqwest::get(url).await {
            Ok(resp) if resp.status().is_success() => {
                return resp
                    .bytes()
                    .await
                    .map(|b| b.to_vec())
                    .map_err(|e| format!("read body: {e}"));
            }
            Ok(resp) => {
                last_err = format!("download failed: HTTP {}", resp.status());
                log::warn!("{last_err} for {url}");
            }
            Err(e) => {
                last_err = format!("download: {e}");
                log::warn!("{last_err} for {url}");
            }
        }
    }
    Err(last_err)
}

#[tauri::command]
pub async fn install_extension_from_url(url: String) -> Result<InstalledExtension, String> {
    // Open VSX serves the platform named in the download URL path and ignores
    // the `targetPlatform` query parameter, so correct the platform here.
    let platform = current_target_platform();
    let url = rewrite_vsix_platform(&url, platform);
    // When the encoded URL names no platform, try the platform build first
    // (extensions with a bundled native binary only have it there) and fall
    // back to the URL as given for universal extensions.
    let mut candidates = Vec::new();
    if let Some(specific) = add_platform_to_vsix_url(&url, platform) {
        candidates.push(ensure_target_platform(&specific));
    }
    candidates.push(ensure_target_platform(&url));
    let bytes = download_first_ok(&candidates).await?;

    let tmp_path = std::env::temp_dir().join(format!("sidex-{}.vsix", uuid::Uuid::new_v4()));
    fs::write(&tmp_path, &bytes).map_err(|e| format!("write tempfile: {e}"))?;

    let result = (|| -> Result<InstalledExtension, String> {
        let pkg = unpack_vsix(&tmp_path).map_err(|e| format!("unpack vsix: {e:#}"))?;
        let validation = validate_vsix(&pkg);
        if !validation.valid {
            return Err(format!(
                "vsix validation failed: {}",
                validation.errors.join("; ")
            ));
        }
        let target_dir = user_extensions_dir();
        let installed =
            install_package(&pkg, &target_dir).map_err(|e| format!("install: {e:#}"))?;
        log::info!(
            "installed extension {} to {}",
            installed.manifest.canonical_id(),
            installed.install_dir.display()
        );
        Ok(to_installed(&installed.manifest, &installed.install_dir))
    })();

    let _ = fs::remove_file(&tmp_path);
    result
}

/// The name of the folder in `extensions_dir` that holds extension `id`. The installer names it after the id as
/// the manifest spells it (`KylinIDETeam.gitlens`), while the workbench reports ids in lower case, so a
/// case-sensitive file system (Linux, most macOS volumes) needs a lookup that ignores case.
fn installed_folder_name(extensions_dir: &Path, id: &str) -> Option<String> {
    if extensions_dir.join(id).is_dir() {
        return Some(id.to_string());
    }
    let wanted = id.to_lowercase();
    fs::read_dir(extensions_dir)
        .ok()?
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .find(|name| name.to_lowercase() == wanted)
}

#[tauri::command]
pub async fn uninstall_extension(extension_id: String) -> Result<(), String> {
    let safe_id = sanitize_ext_id(&extension_id).map_err(|e| format!("{e:#}"))?;
    let target_dir = user_extensions_dir();
    let Some(folder) = installed_folder_name(&target_dir, &safe_id) else {
        return Err(format!("not installed: {extension_id}"));
    };
    crate_uninstall(&folder, &target_dir).map_err(|e| format!("remove: {e:#}"))?;
    log::info!("uninstalled {extension_id}");
    Ok(())
}

#[tauri::command]
pub async fn list_installed_extensions(app: AppHandle) -> Result<Vec<InstalledExtension>, String> {
    let dir = user_extensions_dir();
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("readdir: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(ExtensionManifest {
            id,
            display_name,
            version,
            path,
            ..
        }) = read_extension_manifest(&app, &path)
        {
            out.push(InstalledExtension {
                id,
                name: display_name,
                version,
                path,
            });
        }
    }
    Ok(out)
}

#[derive(Debug, Serialize)]
pub struct MarketplaceResult {
    pub id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: String,
    pub publisher: String,
    pub install_count: u64,
    pub rating: f32,
    pub icon_url: Option<String>,
    pub download_url: String,
}

#[tauri::command]
pub async fn extension_search_marketplace(
    state: tauri::State<'_, Arc<MarketplaceClientState>>,
    query: String,
    page: u32,
) -> Result<Vec<MarketplaceResult>, String> {
    let mut client = state.inner.lock().await;
    let result = client
        .search(&query, page, 20)
        .await
        .map_err(|e| format!("marketplace search: {e}"))?;

    Ok(result
        .results
        .into_iter()
        .map(|ext| {
            let desc = if ext.short_description.is_empty() {
                ext.description.clone()
            } else {
                ext.short_description.clone()
            };
            MarketplaceResult {
                id: ext.id,
                name: ext.name,
                display_name: ext.display_name,
                description: desc,
                version: ext.version,
                publisher: ext.publisher.display_name,
                install_count: ext.install_count,
                rating: ext.rating,
                icon_url: ext.icon_url,
                download_url: ext.download_url,
            }
        })
        .collect())
}

#[derive(Debug, Serialize)]
pub struct ContributionInfo {
    pub kind: String,
    pub count: usize,
    pub details: Vec<String>,
}

fn summarize_point(point: &ContributionPoint) -> ContributionInfo {
    match point {
        ContributionPoint::Commands(v) => ContributionInfo {
            kind: "commands".into(),
            count: v.len(),
            details: v.iter().map(|c| c.title.clone()).collect(),
        },
        ContributionPoint::Languages(v) => ContributionInfo {
            kind: "languages".into(),
            count: v.len(),
            details: v.iter().map(|l| l.id.clone()).collect(),
        },
        ContributionPoint::Themes(v) => ContributionInfo {
            kind: "themes".into(),
            count: v.len(),
            details: v.iter().map(|t| t.label.clone()).collect(),
        },
        ContributionPoint::Grammars(v) => ContributionInfo {
            kind: "grammars".into(),
            count: v.len(),
            details: v.iter().map(|g| g.scope_name.clone()).collect(),
        },
        ContributionPoint::Keybindings(v) => ContributionInfo {
            kind: "keybindings".into(),
            count: v.len(),
            details: v.iter().map(|k| k.command.clone()).collect(),
        },
        ContributionPoint::Snippets(v) => ContributionInfo {
            kind: "snippets".into(),
            count: v.len(),
            details: v.iter().map(|s| s.path.clone()).collect(),
        },
        ContributionPoint::Debuggers(v) => ContributionInfo {
            kind: "debuggers".into(),
            count: v.len(),
            details: v.iter().map(|d| d.label.clone()).collect(),
        },
        ContributionPoint::Views(m) => ContributionInfo {
            kind: "views".into(),
            count: m.values().map(Vec::len).sum(),
            details: m.values().flatten().map(|v| v.id.clone()).collect(),
        },
        ContributionPoint::Configuration(v) => ContributionInfo {
            kind: "configuration".into(),
            count: v.len(),
            details: v.iter().filter_map(|c| c.title.clone()).collect(),
        },
        ContributionPoint::IconThemes(v) => ContributionInfo {
            kind: "iconThemes".into(),
            count: v.len(),
            details: v.iter().map(|t| t.label.clone()).collect(),
        },
        ContributionPoint::ViewsContainers(m) => ContributionInfo {
            kind: "viewsContainers".into(),
            count: m.values().map(Vec::len).sum(),
            details: m.values().flatten().map(|c| c.title.clone()).collect(),
        },
        ContributionPoint::Menus(m) => ContributionInfo {
            kind: "menus".into(),
            count: m.values().map(Vec::len).sum(),
            details: m.keys().cloned().collect(),
        },
        ContributionPoint::TaskDefinitions(v) => ContributionInfo {
            kind: "taskDefinitions".into(),
            count: v.len(),
            details: v.iter().map(|t| t.task_type.clone()).collect(),
        },
        ContributionPoint::ProblemMatchers(v) => ContributionInfo {
            kind: "problemMatchers".into(),
            count: v.len(),
            details: v.iter().map(|p| p.name.clone()).collect(),
        },
        ContributionPoint::Terminal(t) => ContributionInfo {
            kind: "terminal".into(),
            count: t.profiles.len(),
            details: t.profiles.iter().map(|p| p.title.clone()).collect(),
        },
    }
}

#[tauri::command]
pub async fn extension_get_contributions(
    extension_dir: String,
) -> Result<Vec<ContributionInfo>, String> {
    let pkg_path = Path::new(&extension_dir).join("package.json");
    let value: serde_json::Value = crate::commands::encoding::read_json_file(&pkg_path)?;

    let points = parse_contributions(&value);
    Ok(points.iter().map(summarize_point).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vsix_url(platform: &str) -> String {
        format!(
            "https://open-vsx.org/api/kilocode/kilo-code/{platform}/7.4.11/file/kilocode.kilo-code-7.4.11@{platform}.vsix"
        )
    }

    const PLATFORMLESS: &str =
        "https://open-vsx.org/api/rust-lang/rust-analyzer/0.4.3096/file/rust-lang.rust-analyzer-0.4.3096.vsix";

    #[test]
    fn keeps_a_universal_target_platform() {
        let url = "https://open-vsx.org/vscode/asset/ms-toolsai/jupyter-renderers/1.3.0/Microsoft.VisualStudio.Services.VSIXPackage?redirect=true&targetPlatform=universal";
        assert_eq!(ensure_target_platform(url), url);
        let web = url.replace("universal", "web");
        assert_eq!(ensure_target_platform(&web), web);
    }

    #[test]
    fn replaces_another_operating_systems_platform() {
        let other = if current_target_platform() == "linux-x64" {
            "darwin-arm64"
        } else {
            "linux-x64"
        };
        let url = format!("https://open-vsx.org/vscode/asset/a/b/1.0.0/x?targetPlatform={other}");
        let fixed = ensure_target_platform(&url);
        assert!(
            fixed.ends_with(&format!("targetPlatform={}", current_target_platform())),
            "{fixed}"
        );
    }

    #[test]
    fn adds_the_platform_to_a_platformless_url() {
        let specific =
            add_platform_to_vsix_url(PLATFORMLESS, "linux-x64").expect("should add platform");
        assert_eq!(
            specific,
            "https://open-vsx.org/api/rust-lang/rust-analyzer/linux-x64/0.4.3096/file/rust-lang.rust-analyzer-0.4.3096@linux-x64.vsix"
        );
    }

    #[test]
    fn keeps_the_query_when_adding_a_platform() {
        let url = format!("{PLATFORMLESS}?x=1");
        let specific = add_platform_to_vsix_url(&url, "linux-x64").expect("should add platform");
        assert!(specific.ends_with("@linux-x64.vsix?x=1"));
    }

    #[test]
    fn does_not_add_a_platform_when_one_is_present() {
        assert_eq!(
            add_platform_to_vsix_url(&vsix_url("alpine-arm64"), "linux-x64"),
            None
        );
    }

    #[test]
    fn does_not_add_a_platform_to_other_urls() {
        assert_eq!(
            add_platform_to_vsix_url("https://example.com/a.vsix", "linux-x64"),
            None
        );
    }

    #[test]
    fn rewrites_mismatched_platform() {
        let rewritten = rewrite_vsix_platform(&vsix_url("alpine-arm64"), "darwin-arm64");
        assert_eq!(rewritten, vsix_url("darwin-arm64"));
    }

    #[test]
    fn no_op_when_already_correct_platform() {
        let url = vsix_url("darwin-arm64");
        assert_eq!(rewrite_vsix_platform(&url, "darwin-arm64"), url);
    }

    #[test]
    fn no_op_when_no_at_platform_suffix() {
        assert_eq!(
            rewrite_vsix_platform(PLATFORMLESS, "darwin-arm64"),
            PLATFORMLESS
        );
    }

    fn scratch_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sidex-ext-folder-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn finds_the_folder_whatever_the_case_of_the_id() {
        let dir = scratch_dir("case");
        fs::create_dir(dir.join("KylinIDETeam.gitlens")).unwrap();
        fs::create_dir(dir.join("eamodio.gitlens")).unwrap();

        let found = installed_folder_name(&dir, "kylinideteam.gitlens").unwrap();
        // The exact name on a case-sensitive file system; on Windows the lookup may return the id as given.
        assert!(found.eq_ignore_ascii_case("KylinIDETeam.gitlens"));
        assert!(dir.join(&found).is_dir());
        assert_eq!(
            installed_folder_name(&dir, "eamodio.gitlens").unwrap(),
            "eamodio.gitlens"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reports_nothing_for_an_extension_that_is_not_installed() {
        let dir = scratch_dir("missing");
        fs::create_dir(dir.join("eamodio.gitlens")).unwrap();
        // A file with the same name is not an installed extension, and neither is another id.
        fs::write(dir.join("some.file"), b"x").unwrap();
        assert_eq!(installed_folder_name(&dir, "some.file"), None);
        assert_eq!(installed_folder_name(&dir, "eamodio.gitlen"), None);
        assert_eq!(
            installed_folder_name(&dir.join("nope"), "eamodio.gitlens"),
            None
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
