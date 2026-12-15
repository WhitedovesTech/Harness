use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fmt,
    fs::{self, File, Metadata},
    io::{BufReader, Read},
    path::{Path, PathBuf},
};

#[derive(Debug)]
pub enum IntegrityError {
    Read(PathBuf),
    Signature,
    Manifest,
    Version,
    Path(PathBuf),
    FileSet(PathBuf),
    Hash(PathBuf),
}

impl fmt::Display for IntegrityError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let category = match self {
            Self::Read(_) => "read",
            Self::Signature => "signature",
            Self::Manifest => "manifest",
            Self::Version => "version",
            Self::Path(_) => "path",
            Self::FileSet(_) => "file set",
            Self::Hash(_) => "hash",
        };
        let path = match self {
            Self::Read(path) | Self::Path(path) | Self::FileSet(path) | Self::Hash(path) => {
                Some(path)
            }
            _ => None,
        };
        if let Some(path) = path.filter(|path| {
            !path.as_os_str().is_empty()
                && path
                    .components()
                    .all(|c| matches!(c, std::path::Component::Normal(_)))
                && path
                    .to_str()
                    .is_some_and(|s| !s.chars().any(char::is_control))
        }) {
            write!(f, "{category}: {}", path.display())
        } else {
            write!(f, "{category}")
        }
    }
}
impl std::error::Error for IntegrityError {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    app_version: String,
    files: Vec<ManifestFile>,
}
#[derive(Deserialize)]
struct ManifestFile {
    path: String,
    sha256: String,
}

fn metadata(root: &Path, relative: &Path) -> Result<Metadata, IntegrityError> {
    let meta = fs::symlink_metadata(root.join(relative))
        .map_err(|_| IntegrityError::Read(relative.into()))?;
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = false;
    if meta.file_type().is_symlink() || reparse {
        return Err(IntegrityError::Path(relative.into()));
    }
    Ok(meta)
}

fn collect(
    root: &Path,
    relative: &Path,
    files: &mut BTreeMap<String, PathBuf>,
    seen: &mut HashSet<String>,
) -> Result<(), IntegrityError> {
    let meta = metadata(root, relative)?;
    let name = relative
        .to_str()
        .ok_or_else(|| IntegrityError::Path(relative.into()))?
        .replace('\\', "/");
    if !seen.insert(name.to_lowercase()) {
        return Err(IntegrityError::Path(relative.into()));
    }
    if meta.is_dir() {
        for entry in
            fs::read_dir(root.join(relative)).map_err(|_| IntegrityError::Read(relative.into()))?
        {
            let entry = entry.map_err(|_| IntegrityError::Read(relative.into()))?;
            collect(root, &relative.join(entry.file_name()), files, seen)?;
        }
    } else if meta.is_file() {
        files.insert(name, relative.into());
    } else {
        return Err(IntegrityError::Path(relative.into()));
    }
    Ok(())
}

fn read_capped(root: &Path, relative: &str, cap: u64) -> Result<Vec<u8>, IntegrityError> {
    let path = Path::new(relative);
    if !metadata(root, path)?.is_file() {
        return Err(IntegrityError::Path(path.into()));
    }
    let mut bytes = Vec::new();
    File::open(root.join(path))
        .map_err(|_| IntegrityError::Read(path.into()))?
        .take(cap + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| IntegrityError::Read(path.into()))?;
    if bytes.len() as u64 > cap {
        return Err(IntegrityError::Read(path.into()));
    }
    Ok(bytes)
}

pub fn verify(resource_dir: &Path, pubkey: &str, version: &str) -> Result<(), IntegrityError> {
    // Reject redirected ancestors before accessing the manifest or covered files.
    for dir in ["server", "node"] {
        if !metadata(resource_dir, Path::new(dir))?.is_dir() {
            return Err(IntegrityError::Path(dir.into()));
        }
    }
    let bytes = read_capped(resource_dir, "server/integrity.json", 4 * 1024 * 1024)?;
    let signature = read_capped(resource_dir, "server/integrity.json.sig", 16 * 1024)?;
    let decode = |value: &[u8]| -> Result<String, IntegrityError> {
        String::from_utf8(
            STANDARD
                .decode(value)
                .map_err(|_| IntegrityError::Signature)?,
        )
        .map_err(|_| IntegrityError::Signature)
    };
    let key = minisign_verify::PublicKey::decode(&decode(pubkey.trim().as_bytes())?)
        .map_err(|_| IntegrityError::Signature)?;
    let sig_text = std::str::from_utf8(&signature).map_err(|_| IntegrityError::Signature)?;
    let sig = minisign_verify::Signature::decode(&decode(sig_text.trim().as_bytes())?)
        .map_err(|_| IntegrityError::Signature)?;
    key.verify(&bytes, &sig, false)
        .map_err(|_| IntegrityError::Signature)?;
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| IntegrityError::Manifest)?;
    if manifest.schema_version != 1 {
        return Err(IntegrityError::Manifest);
    }
    if version != env!("CARGO_PKG_VERSION") || manifest.app_version != version {
        return Err(IntegrityError::Version);
    }
    let mut expected = BTreeMap::new();
    let mut folded = HashSet::new();
    for file in manifest.files {
        let path = &file.path;
        if path.contains('\\')
            || path.contains(':')
            || path
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || !(path.starts_with("server/dist/") || path == "node/node.exe")
            || !folded.insert(path.to_lowercase())
            || file.sha256.len() != 64
            || !file
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(IntegrityError::Path(path.into()));
        }
        expected.insert(path.clone(), file.sha256);
    }
    if !expected.contains_key("node/node.exe")
        || !metadata(resource_dir, Path::new("node/node.exe"))?.is_file()
    {
        return Err(IntegrityError::FileSet("node/node.exe".into()));
    }
    let mut actual = BTreeMap::new();
    let mut seen = HashSet::new();
    collect(
        resource_dir,
        Path::new("server/dist"),
        &mut actual,
        &mut seen,
    )?;
    collect(
        resource_dir,
        Path::new("node/node.exe"),
        &mut actual,
        &mut seen,
    )?;
    if let Some(path) = expected
        .keys()
        .find(|p| !actual.contains_key(*p))
        .or_else(|| actual.keys().find(|p| !expected.contains_key(*p)))
    {
        return Err(IntegrityError::FileSet(path.into()));
    }
    for (name, relative) in actual {
        let mut file = BufReader::new(
            File::open(resource_dir.join(&relative))
                .map_err(|_| IntegrityError::Read(relative.clone()))?,
        );
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(|_| IntegrityError::Read(relative.clone()))?;
        if format!("{:x}", hash.finalize()) != expected[&name] {
            return Err(IntegrityError::Hash(relative));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use minisign::KeyPair;
    use serde_json::json;

    fn public(key: &KeyPair) -> String {
        STANDARD.encode(key.pk.to_box().unwrap().to_string())
    }
    fn signed(root: &Path, key: &KeyPair, value: serde_json::Value) {
        let bytes = serde_json::to_vec(&value).unwrap();
        let signature = minisign::sign(Some(&key.pk), &key.sk, &bytes[..], None, None).unwrap();
        fs::write(root.join("server/integrity.json"), &bytes).unwrap();
        fs::write(
            root.join("server/integrity.json.sig"),
            STANDARD.encode(signature.to_string()),
        )
        .unwrap();
    }
    fn digest(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }
    #[test]
    fn verifies_signed_contents_and_rejects_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("server/dist")).unwrap();
        fs::create_dir_all(root.join("node")).unwrap();
        fs::write(root.join("server/dist/chunk.js"), b"chunk").unwrap();
        fs::write(root.join("node/node.exe"), b"node").unwrap();
        let key = KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
        let other = KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
        let version = env!("CARGO_PKG_VERSION");
        let manifest = json!({"schemaVersion":1,"appVersion":version,"files":[
            {"path":"server/dist/chunk.js","sha256":digest(b"chunk")},
            {"path":"node/node.exe","sha256":digest(b"node")}
        ]});
        signed(root, &key, manifest.clone());
        assert!(verify(root, &public(&key), version).is_ok());
        assert!(matches!(
            verify(root, &public(&other), version),
            Err(IntegrityError::Signature)
        ));
        assert!(matches!(
            verify(root, &public(&key), "wrong"),
            Err(IntegrityError::Version)
        ));
        fs::write(root.join("server/dist/chunk.js"), b"changed").unwrap();
        assert!(matches!(
            verify(root, &public(&key), version),
            Err(IntegrityError::Hash(_))
        ));
        fs::write(root.join("server/dist/chunk.js"), b"chunk").unwrap();
        fs::write(root.join("server/dist/extra"), b"extra").unwrap();
        assert!(matches!(
            verify(root, &public(&key), version),
            Err(IntegrityError::FileSet(_))
        ));
        fs::remove_file(root.join("server/dist/extra")).unwrap();
        fs::remove_file(root.join("server/dist/chunk.js")).unwrap();
        assert!(matches!(
            verify(root, &public(&key), version),
            Err(IntegrityError::FileSet(_))
        ));
        let mut wrong_version = manifest.clone();
        wrong_version["appVersion"] = "wrong".into();
        signed(root, &key, wrong_version);
        assert!(matches!(
            verify(root, &public(&key), version),
            Err(IntegrityError::Version)
        ));
        let mut traversal = manifest;
        traversal["files"][0]["path"] = "server/dist/../escape".into();
        signed(root, &key, traversal);
        assert!(matches!(
            verify(root, &public(&key), version),
            Err(IntegrityError::Path(_))
        ));
    }
}
