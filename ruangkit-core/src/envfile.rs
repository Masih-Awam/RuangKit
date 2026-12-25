use std::{collections::BTreeMap, env, fs, io::Write, path::PathBuf};
use tempfile::NamedTempFile;

pub fn path() -> PathBuf {
    env::var_os("RUANGKIT_ENV_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".env"))
}

pub fn read() -> BTreeMap<String, String> {
    let mut values = BTreeMap::new();
    if let Ok(text) = fs::read_to_string(path()) {
        for line in text.lines() {
            let clean = line.trim();
            if clean.is_empty() || clean.starts_with('#') {
                continue;
            }
            if let Some((key, value)) = clean.split_once('=') {
                let key = key.trim();
                if valid_key(key) {
                    values.insert(
                        key.to_owned(),
                        value.trim().trim_matches('"').trim_matches('\'').to_owned(),
                    );
                }
            }
        }
    }
    values
}

pub fn seed_process_env() {
    for (key, value) in read() {
        if env::var_os(&key).is_none() {
            unsafe {
                env::set_var(key, value);
            }
        }
    }
}

pub fn set_many(updates: &[(String, String)]) -> std::io::Result<()> {
    let file = path();
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut lines = fs::read_to_string(&file)
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for (key, value) in updates {
        if !valid_key(key) || value.contains(['\n', '\r', '\0']) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "invalid .env entry",
            ));
        }
        let prefix = format!("{key}=");
        if let Some(line) = lines
            .iter_mut()
            .find(|line| line.trim_start().starts_with(&prefix))
        {
            *line = format!("{key}={value}");
        } else {
            lines.push(format!("{key}={value}"));
        }
    }
    let parent = file
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let mut temporary = NamedTempFile::new_in(parent)?;
    temporary.write_all(lines.join("\n").as_bytes())?;
    temporary.write_all(b"\n")?;
    temporary.as_file().sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    temporary.persist(file).map_err(|e| e.error)?;
    Ok(())
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn dotenv_updates_are_atomic_and_reject_newlines() {
        let _lock = ENV_LOCK.lock().unwrap();
        let original_path = env::var_os("RUANGKIT_ENV_PATH");
        let dir = tempfile::tempdir().unwrap();
        unsafe {
            env::set_var("RUANGKIT_ENV_PATH", dir.path().join(".env"));
        }
        set_many(&[("CORE_NAME".into(), "Core".into())]).unwrap();
        assert_eq!(read().get("CORE_NAME").unwrap(), "Core");
        assert!(set_many(&[("CORE_NAME".into(), "bad\nVALUE".into())]).is_err());
        unsafe {
            match original_path {
                Some(value) => env::set_var("RUANGKIT_ENV_PATH", value),
                None => env::remove_var("RUANGKIT_ENV_PATH"),
            }
        }
    }

    #[test]
    fn native_service_environment_seed_loads_the_selected_dotenv() {
        let _lock = ENV_LOCK.lock().unwrap();
        let original_path = env::var_os("RUANGKIT_ENV_PATH");
        let original_name = env::var_os("CORE_NAME");
        let dir = tempfile::tempdir().unwrap();
        unsafe {
            env::set_var("RUANGKIT_ENV_PATH", dir.path().join("service.env"));
            env::remove_var("CORE_NAME");
        }
        set_many(&[("CORE_NAME".into(), "service-loaded".into())]).unwrap();
        seed_process_env();
        assert_eq!(env::var("CORE_NAME").unwrap(), "service-loaded");
        unsafe {
            match original_path {
                Some(value) => env::set_var("RUANGKIT_ENV_PATH", value),
                None => env::remove_var("RUANGKIT_ENV_PATH"),
            }
            match original_name {
                Some(value) => env::set_var("CORE_NAME", value),
                None => env::remove_var("CORE_NAME"),
            }
        }
    }
}
