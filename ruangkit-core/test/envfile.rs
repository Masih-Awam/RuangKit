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
