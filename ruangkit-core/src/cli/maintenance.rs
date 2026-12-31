pub(crate) async fn update_command(
    check_only: bool,
    override_url: Option<&str>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let configured = override_url
        .map(str::to_owned)
        .or_else(|| std::env::var("RUANGKIT_UPDATE_URL").ok());
    let update = tokio::select! {
        result = ruangkit_core::updater::check_release_update(configured.as_deref()) => result?,
        signal = tokio::signal::ctrl_c() => { signal?; return Err("update cancelled".into()); }
    };
    if check_only {
        println!(
            "Current: v{} | Latest: v{} | Update available: {} | Artifact: {}",
            update.current, update.latest, update.available, update.artifact
        );
        return Ok(());
    }
    let message = tokio::select! {
        result = ruangkit_core::updater::install_release_update(&update) => result?,
        signal = tokio::signal::ctrl_c() => { signal?; return Err("update cancelled".into()); }
    };
    println!("{message}");
    Ok(())
}

pub(crate) async fn healthcheck() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let bind = std::env::var("CORE_BIND_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("PORT")
        .or_else(|_| std::env::var("CORE_PORT"))
        .unwrap_or_else(|_| "8080".into());
    let cert = std::env::var("CORE_TLS_CERT").ok();
    let key = std::env::var("CORE_TLS_KEY").ok();
    let scheme = match (cert.is_some(), key.is_some()) {
        (true, true) => "https",
        (false, false) => "http",
        _ => return Err("CORE_TLS_CERT and CORE_TLS_KEY must be configured together".into()),
    };
    ruangkit_core::ensure_rustls_crypto_provider();
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()?
        .get(format!("{scheme}://{bind}:{port}/health"))
        .send()
        .await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("Core health endpoint returned {}", response.status()).into())
    }
}
