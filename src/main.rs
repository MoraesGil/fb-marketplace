mod model;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use model::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{MySql, MySqlPool};
use std::{
    env,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
};
use subtle::ConstantTimeEq;
use tokio::{fs, process::Command};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::ServeDir,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
pub struct Error(StatusCode, &'static str);
fn err(s: &'static str) -> Error {
    Error(StatusCode::BAD_REQUEST, s)
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
fn internal<T>(_: T) -> Error {
    Error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Erro ao acessar o armazenamento.",
    )
}
#[derive(Clone)]
struct App {
    pool: MySqlPool,
    keys: Arc<[String; 3]>,
    dir: PathBuf,
    beats: Arc<[AtomicI64; 2]>,
    workers: Arc<tokio::sync::Semaphore>,
}
#[derive(Clone, Copy, PartialEq)]
enum Role {
    Owner,
    Bridge,
    Ai,
}
impl App {
    async fn read(&self) -> Result<Db> {
        let d: String = sqlx::query_scalar("SELECT body FROM state WHERE id=1")
            .fetch_one(&self.pool)
            .await
            .map_err(internal)?;
        serde_json::from_str(&d).map_err(internal)
    }
    async fn change<T: Send>(&self, f: impl FnOnce(&mut Db) -> Result<T> + Send) -> Result<T> {
        let mut tx = self.pool.begin().await.map_err(internal)?;
        let d: String =
            sqlx::query_scalar::<MySql, String>("SELECT body FROM state WHERE id=1 FOR UPDATE")
                .fetch_one(&mut *tx)
                .await
                .map_err(internal)?;
        let mut db: Db = serde_json::from_str(&d).map_err(internal)?;
        db.expire();
        let result = f(&mut db)?;
        let out = serde_json::to_string(&db).map_err(internal)?;
        if out != d {
            sqlx::query("UPDATE state SET body=? WHERE id=1")
                .bind(out)
                .execute(&mut *tx)
                .await
                .map_err(internal)?;
        }
        tx.commit().await.map_err(internal)?;
        Ok(result)
    }
}
async fn auth(State(app): State<App>, mut req: Request, next: Next) -> Result<Response> {
    let key = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    let denied = || Error(StatusCode::UNAUTHORIZED, "Acesso não autorizado.");
    let role = match app
        .keys
        .iter()
        .position(|s| s.as_bytes().ct_eq(key.as_bytes()).into())
    {
        Some(0) => Role::Owner,
        Some(1) => Role::Bridge,
        Some(2) => Role::Ai,
        _ => return Err(denied()),
    };
    let p = req.uri().path();
    if !(p.contains("/media/") && req.method() == Method::GET) {
        let wanted = if p.contains("/bridge/") {
            Role::Bridge
        } else if p.contains("/ai/") {
            Role::Ai
        } else {
            Role::Owner
        };
        if role != wanted {
            return Err(denied());
        }
    }
    req.extensions_mut().insert(role);
    Ok(next.run(req).await)
}
async fn feed(State(s): State<App>) -> Result<Json<Value>> {
    let mut d = s.read().await?;
    if d.jobs
        .iter()
        .any(|j| j.started > 0 && now() - j.started > 900)
    {
        s.change(|_| Ok(())).await?;
        d = s.read().await?
    }
    let online = |i: usize| now() - s.beats[i].load(Ordering::Relaxed) < 150;
    d.items.retain(|i| i.status != "deleted");
    d.items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(Json(
        json!({"items":d.items,"groups":d.groups,"limit":d.limit(),"ai_online":online(1),"bridge_online":online(0),"pending":d.jobs.len(),"last_message":d.last_message}),
    ))
}
async fn create(State(s): State<App>, Json(v): Json<Fields>) -> Result<Json<Item>> {
    s.change(move |d| d.create(v)).await.map(Json)
}
async fn edit(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Item>> {
    s.change(move |d| d.action(&id, "edit", v)).await.map(Json)
}
async fn action(
    State(s): State<App>,
    Path((id, k)): Path<(String, String)>,
    Json(v): Json<Value>,
) -> Result<Json<Item>> {
    s.change(move |d| d.action(&id, &k, v)).await.map(Json)
}
async fn enqueue(
    State(s): State<App>,
    axum::extract::OriginalUri(u): axum::extract::OriginalUri,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let k = if u.path().ends_with("groups") {
        "groups"
    } else {
        "sync"
    };
    s.change(move |d| {
        d.sync(k, v)?;
        d.last_message = "Consulta na fila.".into();
        Ok(Json(json!({"ok":true})))
    })
    .await
}
async fn next_job(
    State(s): State<App>,
    axum::Extension(role): axum::Extension<Role>,
) -> Result<Json<Value>> {
    let ai = role == Role::Ai;
    s.beats[ai as usize].store(now(), Ordering::Relaxed);
    s.change(|d| {
        let next = d.take(ai);
        if ai {
            let job = next.and_then(|j| {
                j.item
                    .map(|i| json!({"id":j.id,"item":{"photos":i.fields.photos}}))
            });
            return Ok(Json(json!({"job":job})));
        }
        Ok(Json(json!({"job":next})))
    })
    .await
}
async fn finish(
    State(s): State<App>,
    axum::Extension(role): axum::Extension<Role>,
    Json(mut v): Json<Value>,
) -> Result<Json<Value>> {
    let ai = role == Role::Ai;
    let d = s.read().await?;
    let job = d
        .jobs
        .iter()
        .find(|j| Some(j.id.as_str()) == v["id"].as_str() && j.started > 0 && j.ai() == ai)
        .ok_or_else(|| err("Tarefa não disponível."))?;
    let global = job.item.is_none();
    let mut media = vec![];
    if !ai
        && v["ok"] == true
        && let Some(rows) = v.get_mut("items").and_then(|x| x.as_array_mut())
    {
        check(rows.len() <= 20, "Importe até 20 itens por consulta.")?;
        for row in rows {
            if let Some(photos) = row.get_mut("photos").and_then(|f| f.as_array_mut()) {
                check(photos.len() <= 10, "Limite de fotos excedido.")?;
                for p in photos {
                    let raw = p.as_str().ok_or_else(|| err("Imagem inválida."))?;
                    if let Some((head, b64)) = raw.split_once(";base64,") {
                        check(head.starts_with("data:image/"), "Formato inválido.")?;
                        let id = image(
                            &s,
                            STANDARD.decode(b64).map_err(|_| err("Imagem inválida."))?,
                        )
                        .await?;
                        media.push(id.clone());
                        *p = json!(id)
                    } else {
                        check(
                            job.item
                                .as_ref()
                                .is_some_and(|i| i.fields.photos.iter().any(|x| x == raw)),
                            "Foto sem vínculo.",
                        )?
                    }
                }
            }
        }
    }
    s.change(move |db| {
        for id in media {
            db.media.insert(id, now());
        }
        if global {
            db.last_message = if v["ok"] == true {
                "Consulta concluída."
            } else {
                "Falha ao consultar o Marketplace. Confira a extensão."
            }
            .into();
        }
        db.finish(ai, v)
    })
    .await
    .map(Json)
}
async fn image(s: &App, b: Vec<u8>) -> Result<String> {
    check(b.len() <= 15 * 1024 * 1024, "Máximo de 15 MB por imagem.")?;
    let format = if b.starts_with(&[255, 216, 255]) {
        "jpeg"
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if b.get(4..8) == Some(b"ftyp") {
        "heic"
    } else {
        return Err(err("Use JPEG, HEIC, PNG ou WebP."));
    };
    let _permit = s.workers.acquire().await.map_err(internal)?;
    let temp = tempfile::tempdir().map_err(internal)?;
    fs::write(temp.path().join("source"), b)
        .await
        .map_err(internal)?;
    let mut c = Command::new("magick");
    c.current_dir(temp.path()).kill_on_drop(true).args([
        "-limit",
        "thread",
        "2",
        "-limit",
        "memory",
        "192MiB",
        "-limit",
        "map",
        "192MiB",
        "-limit",
        "disk",
        "0",
        "-limit",
        "width",
        "12000",
        "-limit",
        "height",
        "12000",
        &format!("{format}:source[0]"),
        "-auto-orient",
        "-resize",
        "2400x2400>",
        "-background",
        "white",
        "-alpha",
        "remove",
        "-colorspace",
        "sRGB",
        "-strip",
        "-quality",
        "92",
        "out.jpg",
    ]);
    let bad = || err("Não foi possível converter esta imagem.");
    let o = tokio::time::timeout(std::time::Duration::from_secs(30), c.output())
        .await
        .map_err(|_| bad())?
        .map_err(internal)?;
    if !o.status.success() {
        return Err(bad());
    }
    let jpg = fs::read(temp.path().join("out.jpg"))
        .await
        .map_err(internal)?;
    check(jpg.len() < 8 * 1024 * 1024, "Imagem muito grande.")?;
    let hash = Sha256::digest(&jpg);
    let id = Uuid::from_bytes(hash[..16].try_into().unwrap()).to_string();
    let file = tempfile::NamedTempFile::new_in(&s.dir).map_err(internal)?;
    fs::write(file.path(), &jpg).await.map_err(internal)?;
    file.persist(s.dir.join(&id)).map_err(internal)?;
    Ok(id)
}
async fn upload(State(s): State<App>, mut m: Multipart) -> Result<Json<Value>> {
    let f = m
        .next_field()
        .await
        .map_err(|_| err("Upload inválido."))?
        .ok_or_else(|| err("Envie uma foto."))?;
    let id = image(
        &s,
        f.bytes()
            .await
            .map_err(|_| err("Upload inválido."))?
            .to_vec(),
    )
    .await?;
    s.change(|d| {
        d.media.insert(id.clone(), now());
        Ok(())
    })
    .await?;
    Ok(Json(json!({"id":id})))
}
async fn media(
    State(s): State<App>,
    axum::Extension(role): axum::Extension<Role>,
    Path(id): Path<String>,
) -> Result<Response> {
    let d = s.read().await?;
    check(
        Uuid::parse_str(&id).is_ok() && d.media.contains_key(&id),
        "Foto indisponível.",
    )?;
    if role != Role::Owner {
        check(
            d.jobs.iter().any(|j| {
                j.started > 0
                    && now() - j.started <= 900
                    && j.ai() == (role == Role::Ai)
                    && j.item
                        .as_ref()
                        .is_some_and(|i| i.fields.photos.contains(&id))
            }),
            "Sem autorização.",
        )?;
    }
    Ok((
        [(header::CONTENT_TYPE, "image/jpeg")],
        fs::read(s.dir.join(id)).await.map_err(internal)?,
    )
        .into_response())
}
async fn headers(req: Request, next: Next) -> Response {
    let mut r = next.run(req).await;
    for (k, v) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        (
            "content-security-policy",
            "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ),
    ] {
        r.headers_mut().insert(k, HeaderValue::from_static(v));
    }
    r
}
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let pool = MySqlPool::connect(&env::var("DATABASE_URL")?).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS state (id INT PRIMARY KEY, body LONGTEXT NOT NULL) CHARACTER SET utf8mb4").execute(&pool).await?;
    sqlx::query("INSERT IGNORE INTO state VALUES (1,'{}')")
        .execute(&pool)
        .await?;
    let keys = [
        "MARKETPLACE_TOKEN",
        "MARKETPLACE_BRIDGE_TOKEN",
        "MARKETPLACE_AI_TOKEN",
    ]
    .map(|n| env::var(n).expect("Configure as chaves locais."));
    anyhow::ensure!(
        keys.iter().all(|k| k.len() >= 32)
            && keys[0] != keys[1]
            && keys[1] != keys[2]
            && keys[0] != keys[2]
    );
    let app = App {
        pool,
        keys: Arc::new(keys),
        dir: env::var("MEDIA_DIR")?.into(),
        beats: Default::default(),
        workers: Arc::new(tokio::sync::Semaphore::new(2)),
    };
    let api = Router::new()
        .route("/feed", get(feed))
        .route("/items", post(create))
        .route("/items/{id}", put(edit))
        .route("/items/{id}/{action}", post(action))
        .route("/media", post(upload))
        .route("/media/{id}", get(media))
        .route("/groups", post(enqueue))
        .route("/sync", post(enqueue))
        .route("/ai/next", post(next_job))
        .route("/ai/result", post(finish))
        .route("/bridge/next", post(next_job))
        .route("/bridge/result", post(finish))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .layer(DefaultBodyLimit::max(56 * 1024 * 1024))
        .layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::predicate(|v, _| {
                    v.as_bytes().starts_with(b"chrome-extension://")
                }))
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
        );
    let router = Router::new()
        .route("/health", get(|| async { "ok" }))
        .nest("/api", api)
        .fallback_service(ServeDir::new("web"))
        .layer(middleware::from_fn(headers))
        .with_state(app);
    axum::serve(tokio::net::TcpListener::bind("0.0.0.0:8080").await?, router).await?;
    Ok(())
}
