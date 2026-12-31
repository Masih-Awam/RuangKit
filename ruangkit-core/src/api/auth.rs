use crate::domain::PrincipalScope;
use crate::AppState;
use axum::{
    body::Body,
    extract::State,
    http::{header, Method, Request, StatusCode},
    middleware::Next,
    response::Response,
};

use super::util::{make_traceparent, problem, valid_traceparent};

#[derive(Clone, Debug)]
pub(crate) struct AuthContext {
    pub principal: String,
    pub scope: PrincipalScope,
}

#[derive(Clone, Debug)]
pub(crate) struct TraceContext {
    pub traceparent: String,
}

pub(crate) fn required_scope(method: &Method, path: &str) -> PrincipalScope {
    if method == Method::GET {
        if path.starts_with("/api/v1/commands/") {
            return PrincipalScope::Control;
        }
        if path == "/api/v1/state"
            || path == "/api/v1/logs"
            || path == "/api/v1/devices"
            || path.starts_with("/api/v1/devices/")
            || path == "/api/v1/adapters"
            || path == "/api/v1/capabilities"
            || path == "/api/v1/tuya/local/status"
            || path == "/api/v1/tuya/local/diagnostics"
            || path == "/api/v1/tuya/cloud/status"
            || path == "/api/v1/tuya/cloud/devices"
            || path == "/api/v1/tuya/cloud/diagnostics"
            || path == "/api/v1/tuya/cloud/usage"
            || path.starts_with("/api/v1/tuya/local/ir/operations")
            || path.starts_with("/api/v1/tuya/local/ir/remotes")
            || path.starts_with("/api/v1/tuya/local/ir/codes")
        {
            return PrincipalScope::Read;
        }
        return PrincipalScope::Admin;
    }
    if method == Method::POST
        && ((path.starts_with("/api/v1/devices/") && path.ends_with("/command"))
            || (path.starts_with("/api/v1/tuya/local/ir/codes/") && path.ends_with("/send"))
            || (path.starts_with("/api/v1/tuya/local/ir/operations/")
                && path.ends_with("/remediate")))
    {
        return PrincipalScope::Control;
    }
    PrincipalScope::Admin
}

async fn authenticate(state: &AppState, candidate: &str) -> Option<AuthContext> {
    if candidate.is_empty() || candidate.len() > 512 {
        return None;
    }
    if crate::security::token_matches(candidate, &state.config.token) {
        return Some(AuthContext {
            principal: "legacy-admin".into(),
            scope: PrincipalScope::Admin,
        });
    }
    if let Some(token) = &state.config.control_token {
        if crate::security::token_matches(candidate, token) {
            return Some(AuthContext {
                principal: "env-control".into(),
                scope: PrincipalScope::Control,
            });
        }
    }
    if let Some(token) = &state.config.read_token {
        if crate::security::token_matches(candidate, token) {
            return Some(AuthContext {
                principal: "env-read".into(),
                scope: PrincipalScope::Read,
            });
        }
    }
    let db = state.db.lock().await;
    crate::registry::verify_scoped_token(&db, candidate).map(|(id, scope)| AuthContext {
        principal: format!("token:{id}"),
        scope,
    })
}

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
    request.extensions_mut().insert(TraceContext {
        traceparent: trace.clone(),
    });
    let path = request.uri().path().to_owned();
    if path.starts_with("/api/v1/") {
        let candidate = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.strip_prefix("Bearer "))
            .unwrap_or("")
            .to_owned();
        let Some(auth) = authenticate(&state, &candidate).await else {
            let mut response = problem(
                StatusCode::UNAUTHORIZED,
                "Unauthorized",
                "A valid Core bearer token is required.",
                &trace,
            );
            if let Ok(value) = "Bearer".parse() {
                response
                    .headers_mut()
                    .insert(header::WWW_AUTHENTICATE, value);
            }
            if let Ok(value) = trace.parse() {
                response.headers_mut().insert("traceparent", value);
            }
            return response;
        };
        let required = required_scope(request.method(), &path);
        if !auth.scope.allows(required) {
            let mut response = problem(
                StatusCode::FORBIDDEN,
                "Forbidden",
                "The presented token scope does not permit this operation.",
                &trace,
            );
            if let Ok(value) = trace.parse() {
                response.headers_mut().insert("traceparent", value);
            }
            return response;
        }
        request.extensions_mut().insert(auth);
    }
    let mut response = next.run(request).await;
    if let Ok(value) = trace.parse() {
        response.headers_mut().insert("traceparent", value);
    }
    response
}
