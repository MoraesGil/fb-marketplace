use crate::{Error, Result, err};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub fn now() -> i64 {
    Utc::now().timestamp()
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
pub fn check(ok: bool, msg: &'static str) -> Result<()> {
    if ok { Ok(()) } else { Err(err(msg)) }
}
pub fn fb_id(s: &str) -> bool {
    (5..=30).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}
pub fn decode<T: serde::de::DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| err("Dados inválidos."))
}
#[derive(Default, Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Fields {
    pub title: String,
    pub description: String,
    pub category: String,
    pub condition: String,
    pub price: f64,
    pub photos: Vec<String>,
    pub groups: Vec<String>,
}
impl Fields {
    pub fn validate(&self, ready: bool) -> Result<()> {
        check(
            self.title.chars().count() <= 100
                && self.description.chars().count() <= 5000
                && self.category.len() <= 160
                && self.condition.len() <= 80,
            "Verifique o tamanho do texto.",
        )?;
        check(
            self.price >= 0.0 && self.price <= 99999999.0,
            "Preço inválido.",
        )?;
        check(
            self.photos.len() <= 10
                && self.photos.iter().collect::<HashSet<_>>().len() == self.photos.len(),
            "Escolha até 10 fotos distintas.",
        )?;
        if ready {
            check(
                !self.title.trim().is_empty()
                    && !self.description.trim().is_empty()
                    && !self.category.trim().is_empty()
                    && !self.condition.trim().is_empty()
                    && self.price > 0.0
                    && !self.photos.is_empty(),
                "Informe foto, título, preço, descrição, categoria e condição.",
            )?;
        }
        Ok(())
    }
}
#[derive(Default, Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Item {
    pub id: String,
    pub product_id: String,
    pub index: u64,
    pub version: u64,
    pub facebook_id: String,
    pub url: String,
    pub status: String,
    pub message: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub fields: Fields,
    pub base: Option<Fields>,
    pub remote: Option<Fields>,
    pub uncertain: bool,
    pub last_read: i64,
}
impl Item {
    pub fn create(fields: Fields) -> Self {
        let id = uid();
        Self {
            id: id.clone(),
            product_id: id,
            index: 1,
            fields,
            ..Default::default()
        }
    }
    pub fn set(&mut self, status: &str, msg: &str) {
        self.version += 1;
        self.updated_at = Utc::now().to_rfc3339();
        self.status = status.into();
        self.message = msg.into()
    }
    fn live(&mut self, id: &str, fields: Fields) {
        self.facebook_id = id.into();
        self.url = format!("https://www.facebook.com/marketplace/item/{id}/");
        self.base = Some(fields.clone());
        self.fields = fields;
        self.remote = None;
        self.uncertain = false;
        self.last_read = now();
        self.set("published", "")
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub item: Option<Item>,
    pub started: i64,
}
impl Job {
    pub fn ai(&self) -> bool {
        self.kind == "suggest"
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Group {
    pub id: String,
    pub name: String,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Db {
    pub items: Vec<Item>,
    pub jobs: Vec<Job>,
    pub groups: Vec<Group>,
    pub limit: usize,
    pub last_sync: i64,
    pub last_message: String,
    pub media: HashMap<String, i64>,
}
impl Db {
    pub fn limit(&self) -> usize {
        if self.limit == 0 {
            20
        } else {
            self.limit.min(20)
        }
    }
    pub fn pos(&self, id: &str) -> Result<usize> {
        self.items
            .iter()
            .position(|i| i.id == id && i.status != "deleted")
            .ok_or_else(|| err("Anúncio não encontrado."))
    }
    fn queue(&mut self, k: &str, item: Option<Item>) {
        self.jobs.push(Job {
            id: uid(),
            kind: k.into(),
            item,
            started: 0,
        })
    }
    pub fn start(&mut self, p: usize, k: &str) {
        let i = &mut self.items[p];
        i.set(
            if k == "suggest" {
                "suggesting"
            } else {
                "queued"
            },
            "",
        );
        let item = i.clone();
        self.queue(k, Some(item))
    }
    pub fn validate(&self, f: &Fields, ready: bool, base: Option<&Fields>) -> Result<()> {
        f.validate(ready)?;
        check(
            f.photos.iter().all(|p| self.media.contains_key(p)),
            "Foto não encontrada.",
        )?;
        check(
            f.groups.len() <= self.limit()
                && f.groups.iter().collect::<HashSet<_>>().len() == f.groups.len(),
            "Limite de grupos excedido ou grupos repetidos.",
        )?;
        check(
            f.groups.iter().all(|g| {
                self.groups.iter().any(|x| x.id == *g) || base.is_some_and(|b| b.groups.contains(g))
            }),
            "Atualize a lista de grupos.",
        )
    }
    pub fn create(&mut self, f: Fields) -> Result<Item> {
        self.validate(&f, false, None)?;
        check(!f.photos.is_empty(), "Envie uma foto.")?;
        self.items.push(Item::create(f));
        let p = self.items.len() - 1;
        self.start(p, "suggest");
        Ok(self.items[p].clone())
    }
    pub fn action(&mut self, id: &str, k: &str, data: Value) -> Result<Item> {
        let p = self.pos(id)?;
        let i = &self.items[p];
        if data["version"].as_u64() != Some(i.version) {
            return Err(Error(
                axum::http::StatusCode::CONFLICT,
                "O anúncio mudou. Reabra antes de salvar.",
            ));
        }
        let live = !i.facebook_id.is_empty();
        check(
            !matches!(&*i.status, "working" | "queued") || i.status == "queued" && k == "cancel",
            "Aguarde a sincronização.",
        )?;
        check(
            !i.uncertain || k == "refresh" || k == "reconcile",
            "Resultado incerto. Verifique o anúncio no Facebook antes de continuar.",
        )?;
        check(
            i.status != "conflict" || matches!(k, "accept-remote" | "refresh"),
            "Confira a versão do Facebook antes de editar.",
        )?;
        if i.status == "suggesting" || k == "cancel" {
            self.jobs
                .retain(|j| !j.item.as_ref().is_some_and(|x| x.id == id));
        }
        let i = &self.items[p];
        match k {
            "edit" => {
                let f: Fields = decode(data)?;
                self.validate(&f, live, i.base.as_ref())?;
                if live {
                    let base = i
                        .base
                        .as_ref()
                        .ok_or_else(|| err("Atualize o anúncio antes de editar."))?;
                    check(
                        f.photos.starts_with(&base.photos),
                        "A edição permite acrescentar fotos mantendo a ordem atual.",
                    )?;
                    if f.groups != base.groups {
                        let mut no_groups = f.clone();
                        no_groups.groups = base.groups.clone();
                        check(
                            f.groups.len() > base.groups.len()
                                && base.groups.iter().all(|id| f.groups.contains(id))
                                && &no_groups == base,
                            "Salve novos grupos separadamente, sem remover grupos.",
                        )?;
                    }
                    if f.price != base.price {
                        check(
                            self.items
                                .iter()
                                .filter(|x| {
                                    x.product_id == i.product_id
                                        && x.id != i.id
                                        && x.status != "deleted"
                                        && x.fields.price > 0.0
                                })
                                .all(|x| (x.fields.price - f.price).abs() <= 10.0),
                            "Revise o preço das variantes. Diferença máxima de R$ 10.",
                        )?;
                    }
                }
                let suggest = !live && f.photos.iter().any(|m| !i.fields.photos.contains(m));
                self.items[p].fields = f;
                if live {
                    self.start(p, "edit")
                } else if suggest {
                    self.start(p, "suggest")
                } else {
                    self.items[p].set("draft", "")
                }
            }
            "approve" => {
                check(
                    !live && i.status != "suggesting",
                    "Revise o rascunho antes de publicar.",
                )?;
                self.validate(&i.fields, true, None)?;
                self.start(p, "publish")
            }
            "suggest" => {
                check(
                    !live && !i.fields.photos.is_empty(),
                    "A sugestão requer um rascunho com fotos.",
                )?;
                self.start(p, k)
            }
            "delete" if !live => self.items[p].set("deleted", ""),
            "delete" | "refresh" | "renew" => {
                check(live, "Esta ação requer um anúncio publicado.")?;
                self.start(p, k)
            }
            "accept-remote" => {
                let f = i
                    .remote
                    .clone()
                    .ok_or_else(|| err("Nenhuma versão para aceitar."))?;
                let fb = i.facebook_id.clone();
                self.items[p].live(&fb, f)
            }
            "cancel" => {
                check(i.status == "queued", "A tarefa já começou.")?;
                if let Some(b) = i.base.clone() {
                    let fb = i.facebook_id.clone();
                    self.items[p].live(&fb, b)
                } else if live {
                    self.items[p].set(
                        "error",
                        "Importação cancelada. Atualize para consultar o anúncio.",
                    )
                } else {
                    self.items[p].set("draft", "")
                }
            }
            "retry" => {
                check(i.status == "error", "Confira o estado atual.")?;
                if live {
                    self.start(p, "refresh")
                } else {
                    self.items[p].set("draft", "Revise e aprove novamente.")
                }
            }
            "reconcile" => {
                let fb = data["facebook_id"].as_str().unwrap_or("");
                check(
                    i.uncertain
                        && !live
                        && fb_id(fb)
                        && !self.items.iter().any(|a| a.facebook_id == fb),
                    "Informe o ID de um anúncio ainda não vinculado.",
                )?;
                self.items[p].facebook_id = fb.into();
                self.start(p, "refresh")
            }
            _ => return Err(err("Ação inválida.")),
        }
        Ok(self.items[p].clone())
    }
    pub fn sync(&mut self, k: &str, data: Value) -> Result<()> {
        check(self.jobs.len() < 100, "Fila cheia.")?;
        if k == "sync" && data.get("facebook_id").is_some() {
            let fb = data["facebook_id"].as_str().unwrap_or("");
            check(fb_id(fb), "ID do Facebook inválido.")?;
            check(
                !self
                    .jobs
                    .iter()
                    .any(|j| j.item.as_ref().is_some_and(|i| i.facebook_id == fb)),
                "Consulta em andamento.",
            )?;
            if let Some(p) = self.items.iter().position(|i| i.facebook_id == fb) {
                check(self.items[p].status != "deleted", "Item excluído.")?;
                self.start(p, "refresh")
            } else {
                let mut i = Item::create(Fields::default());
                i.facebook_id = fb.into();
                if let Some(id) = data["parent_id"].as_str() {
                    let parent = &self.items[self.pos(id)?];
                    check(parent.base.is_some(), "Vincule a um anúncio já importado.")?;
                    i.product_id = parent.product_id.clone();
                    i.index = self
                        .items
                        .iter()
                        .filter(|a| a.product_id == i.product_id)
                        .map(|a| a.index)
                        .max()
                        .unwrap_or(0)
                        + 1
                }
                self.items.push(i);
                self.start(self.items.len() - 1, "refresh")
            }
        } else if !self.jobs.iter().any(|j| j.kind == k) {
            self.queue(k, None)
        }
        Ok(())
    }
    pub fn expire(&mut self) {
        let expired: Vec<_> = self
            .jobs
            .iter()
            .filter(|j| j.started > 0 && now() - j.started > 900)
            .cloned()
            .collect();
        for j in expired {
            self.fail(&j, "Tempo esgotado. Confira o resultado no Facebook.");
            self.jobs.retain(|x| x.id != j.id)
        }
    }
    fn fail(&mut self, j: &Job, msg: &str) {
        if let Some(i) = &j.item
            && let Ok(p) = self.pos(&i.id)
        {
            let it = &mut self.items[p];
            it.uncertain |= matches!(j.kind.as_str(), "publish" | "edit" | "renew" | "delete");
            it.set(if j.ai() { "draft" } else { "error" }, msg)
        }
    }
    pub fn take(&mut self, ai: bool) -> Option<Job> {
        self.expire();
        if self.jobs.iter().any(|j| j.ai() == ai && j.started != 0) {
            return None;
        }
        if !ai
            && !self.jobs.iter().any(|j| !j.ai())
            && now() - self.last_sync > 120
            && let Some((p, _)) = self
                .items
                .iter()
                .enumerate()
                .filter(|(_, i)| i.status == "published" && now() - i.last_read > 900)
                .min_by_key(|(_, i)| i.last_read)
        {
            self.start(p, "refresh");
            self.last_sync = now()
        }
        let j = self
            .jobs
            .iter_mut()
            .find(|j| j.ai() == ai && j.started == 0)?;
        j.started = now();
        if let Some(i) = &j.item
            && !ai
            && let Some(actual) = self.items.iter_mut().find(|x| x.id == i.id)
        {
            actual.set("working", "")
        }
        Some(j.clone())
    }
    pub fn finish(&mut self, ai: bool, data: Value) -> Result<Value> {
        let p = self
            .jobs
            .iter()
            .position(|j| {
                j.ai() == ai && j.started > 0 && Some(j.id.as_str()) == data["id"].as_str()
            })
            .ok_or_else(|| err("Tarefa expirada ou já concluída."))?;
        let j = self.jobs.remove(p);
        if data["ok"] != true {
            let msg = data["error"]
                .as_str()
                .filter(|s| s.len() < 220 && !s.contains("://"))
                .unwrap_or("Não foi possível concluir. Confira a conexão.");
            if j.kind == "publish" && data["not_submitted"] == true {
                if let Some(p) = j.item.as_ref().and_then(|it| self.pos(&it.id).ok()) {
                    self.items[p].set("draft", msg);
                }
            } else {
                self.fail(&j, msg);
            }
            return Ok(json!({"ok":true}));
        }
        let local = j.item.as_ref().and_then(|i| self.pos(&i.id).ok());
        match j.kind.as_str() {
            "suggest" => {
                let Some(p) = local else {
                    return Err(err("Rascunho ausente."));
                };
                let s: Fields = decode(data["suggestion"].clone())?;
                s.validate(false)?;
                let i = &mut self.items[p];
                let f = &mut i.fields;
                if f.title.is_empty() {
                    f.title = s.title
                }
                if f.description.is_empty() {
                    f.description = s.description
                }
                if f.category.is_empty() {
                    f.category = s.category
                }
                if f.condition.is_empty() {
                    f.condition = s.condition
                }
                if f.price == 0.0 {
                    f.price = s.price
                }
                i.set("draft", "Revise a sugestão antes de publicar.")
            }
            "groups" => {
                let groups: Vec<Group> = decode(data["groups"].clone())?;
                check(
                    groups.iter().all(|g| {
                        !g.id.is_empty()
                            && !g.name.is_empty()
                            && g.id.len() < 200
                            && g.name.len() < 300
                    }),
                    "Lista de grupos inválida.",
                )?;
                self.groups = groups;
                self.limit = data["limit"].as_u64().unwrap_or(20).clamp(1, 20) as usize
            }
            "renew" => {
                let p = local.ok_or_else(|| err("Item ausente."))?;
                self.items[p].last_read = now();
                self.items[p].set("published", "Renovação confirmada pelo Facebook.");
            }
            "delete" => {
                let p = local.ok_or_else(|| err("Item ausente."))?;
                self.items[p].set("deleted", "")
            }
            _ => {
                let rows = data["items"]
                    .as_array()
                    .ok_or_else(|| err("Faltou confirmação do Facebook."))?;
                check(
                    j.kind == "sync" || rows.len() == 1,
                    "Confirmação incompleta.",
                )?;
                for row in rows {
                    let id = row["facebook_id"].as_str().unwrap_or("");
                    check(fb_id(id), "ID remoto inválido.")?;
                    if let Some(i) = &j.item {
                        check(
                            i.facebook_id.is_empty() || i.facebook_id == id,
                            "O anúncio mudou.",
                        )?
                    }
                    let found = self.items.iter().position(|i| i.facebook_id == id);
                    if let (Some(x), Some(y)) = (found, local) {
                        check(x == y, "Este anúncio já existe.")?
                    }
                    let p = match local.or(found) {
                        Some(p) => p,
                        None => {
                            let i = Item::create(Fields::default());
                            self.items.push(i);
                            self.items.len() - 1
                        }
                    };
                    let i = &mut self.items[p];
                    if j.kind == "sync" && !i.status.is_empty() && i.status != "published" {
                        continue;
                    }
                    let mut f = i.fields.clone();
                    let mut m = json!(f);
                    for key in [
                        "title",
                        "price",
                        "category",
                        "description",
                        "condition",
                        "photos",
                        "groups",
                    ] {
                        if let Some(v) = row.get(key).filter(|v| !v.is_null()) {
                            if key == "photos" && v.as_array().is_some_and(Vec::is_empty) {
                                continue;
                            }
                            m[key] = v.clone();
                        }
                    }
                    f = decode(m)?;
                    f.validate(false)?;
                    check(
                        f.photos.iter().all(|s| self.media.contains_key(s)),
                        "Mídia inválida.",
                    )?;
                    if j.kind == "refresh"
                        && i.base.is_some()
                        && i.base.as_ref() != Some(&i.fields)
                        && i.fields != f
                    {
                        i.remote = Some(f);
                        i.uncertain = false;
                        i.set(
                            "conflict",
                            "O anúncio no Facebook é diferente. Revise antes de continuar.",
                        );
                        continue;
                    }
                    i.live(id, f);
                }
            }
        }
        Ok(json!({"ok":true}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn product() -> (Db, Item) {
        let mut db = Db::default();
        let photo = uid();
        db.media.insert(photo.clone(), now());
        let mut item = Item::create(Fields {
            photos: vec![photo],
            price: 150.0,
            title: "Caneca".into(),
            description: "Azul".into(),
            category: "Casa".into(),
            condition: "Novo".into(),
            ..Default::default()
        });
        item.set("draft", "");
        db.items.push(item.clone());
        (db, item)
    }
    #[test]
    fn no_submission_returns_to_draft_but_a_timeout_does_not() {
        let (mut db, i) = product();
        db.action(&i.id, "approve", json!({"version":1})).unwrap();
        let job = db.take(false).unwrap();
        db.finish(false, json!({"id":job.id,"ok":false,"not_submitted":true}))
            .unwrap();
        assert_eq!(db.items[0].status, "draft");
        db.action(&i.id, "approve", json!({"version":db.items[0].version}))
            .unwrap();
        db.take(false).unwrap();
        db.jobs[0].started = now() - 901;
        db.expire();
        assert!(db.items[0].uncertain);
        assert!(
            db.action(&i.id, "approve", json!({"version":db.items[0].version}))
                .is_err()
        );
        assert!(db.take(false).is_none());
    }
    #[test]
    fn preserve_user_fields_when_suggesting() {
        let (mut db, i) = product();
        db.start(0, "suggest");
        let job = db.take(true).unwrap();
        db.finish(true,json!({"id":job.id,"ok":true,"suggestion":{"title":"Outro","price":1,"description":"Outro","condition":"Usado"}})).unwrap();
        assert_eq!(db.items[0].fields, i.fields);
        assert_eq!(db.items[0].status, "draft");
    }
    #[test]
    fn remote_edits_require_review_if_local_changes_pending() {
        let (mut db, i) = product();
        db.items[0].live("10101", i.fields.clone());
        db.items[0].fields.title = "Alteração local".into();
        db.start(0, "refresh");
        let j = db.take(false).unwrap();
        db.finish(false,json!({"id":j.id,"ok":true,"items":[{"facebook_id":"10101","title":"Alteração remota"}]})).unwrap();
        assert_eq!(db.items[0].status, "conflict");
        let version = db.items[0].version;
        assert!(
            db.action(&i.id, "delete", json!({"version":version}))
                .is_err()
        );
        let accepted = db
            .action(&i.id, "accept-remote", json!({"version":version}))
            .unwrap();
        assert_eq!(accepted.fields.title, "Alteração remota");
        assert_eq!(accepted.fields.photos, i.fields.photos);
    }
    #[test]
    fn server_refuses_large_variant_price_changes() {
        let (mut db, i) = product();
        db.items[0].live("10101", i.fields.clone());
        let mut other = Item::create(i.fields.clone());
        other.product_id = i.product_id;
        other.index = 2;
        other.live("10102", i.fields);
        db.items.push(other);
        let mut payload = json!(db.items[0]);
        payload["price"] = json!(161);
        assert!(db.action(&i.id, "edit", payload.clone()).is_err());
        payload["price"] = json!(160);
        assert!(db.action(&i.id, "edit", payload).is_ok());
    }
}
