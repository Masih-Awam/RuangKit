use crate::AppState;
use axum::{
    body::Body,
    extract::State,
    http::{header, Request, StatusCode},
    middleware::Next,
    response::Response,
};
use secrecy::ExposeSecret;
use subtle::ConstantTimeEq;

use super::util::{make_traceparent, problem, valid_traceparent};
pub(crate) async fn trace_and_auth(
    State(state): State<AppState>,
    mut request: Request<Body>,
    next: Next,
) -> Response {
    let trace = request
        .headers()
        .get("traceparent")
        .and_then(|v| v.to_str().ok())
        .filter(|v| valid_traceparent(v))
        .map(str::to_owned)
        .unwrap_or_else(make_traceparent);
    if let Ok(value) = trace.parse() {
        request.headers_mut().insert("traceparent", value);
    }
    let path = request.uri().path();
    if path.starts_with("/api/v1/") {
        let candidate = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.strip_prefix("Bearer "))
            .unwrap_or("");
        if candidate.len() != state.config.token.expose_secret().len()
            || !bool::from(
                candidate
                    .as_bytes()
                    .ct_eq(state.config.token.expose_secret().as_bytes()),
            )
        {
            let mut response = problem(
                StatusCode::UNAUTHORIZED,
                "Unauthorized",
                "A valid Core bearer token is required.",
                &trace,
            );
            if let Ok(value) = trace.parse() {
                response.headers_mut().insert("traceparent", value);
            }
            return response;
        }
    }
    let mut response = next.run(request).await;
    if let Ok(value) = trace.parse() {
        response.headers_mut().insert("traceparent", value);
    }
    response
}
