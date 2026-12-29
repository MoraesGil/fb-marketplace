//! Local client. All writes go through the same versioned server queue as the web app.
use anyhow::{Context, Result, ensure};
use reqwest::blocking::{Client, multipart};
use serde_json::{Value, json};
use std::{env, fs, io, io::Read, path::PathBuf};
fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let verb = args.next().unwrap_or_default();
    if verb.is_empty() || verb == "help" {
        println!(
            "vitrine feed | groups | sync [ID_FACEBOOK [ID_PRODUTO]] | draft FOTO... | upload FOTO... | edit ID VERSÃO | approve|delete|refresh|renew|cancel|suggest|accept-remote ID VERSÃO | price VALOR... \nOs comandos draft e edit aceitam dados JSON pela entrada padrão. Use {{}} para um rascunho por foto. Só aprove após revisão."
        );
        return Ok(());
    }
    if verb == "price" {
        let mut amounts = args
            .map(|a| a.replace(',', ".").parse::<f64>())
            .collect::<Result<Vec<_>, _>>()?;
        ensure!(
            !amounts.is_empty() && amounts.iter().all(|x| x.is_finite() && *x > 0.0),
            "Informe preços comparáveis em reais."
        );
        amounts.sort_by(f64::total_cmp);
        let n = amounts.len();
        let median = (amounts[n / 2] + amounts[(n - 1) / 2]) / 2.0;
        println!(
            "{}",
            json!({"amostra":n,"mediana":median,"anuncio_sugerido":(median*1.1).round(),"confianca_por_amostra":if n<4{"baixa"}else if n<8{"média"}else{"alta"}})
        );
        return Ok(());
    }
    let token = env::var("MARKETPLACE_TOKEN")
        .ok()
        .or_else(|| {
            fs::read_to_string(".env")
                .ok()?
                .lines()
                .find_map(|l| l.strip_prefix("MARKETPLACE_TOKEN=").map(String::from))
        })
        .context("Configure a chave da Vitrine.")?;
    let http = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(60))
        .build()?;
    let url = "http://127.0.0.1:38471/api";
    let get = || -> Result<Value> {
        Ok(http
            .get(format!("{url}/feed"))
            .bearer_auth(&token)
            .send()?
            .error_for_status()?
            .json()?)
    };
    if verb == "feed" {
        println!("{}", get()?);
        return Ok(());
    }
    let input = || -> Result<Value> {
        let mut s = String::new();
        io::stdin().take(65536).read_to_string(&mut s)?;
        if s.trim().is_empty() {
            return Ok(json!({}));
        }
        let v: Value = serde_json::from_str(&s)?;
        ensure!(v.is_object());
        Ok(v)
    };
    let (path, body) = match &*verb {
        "draft" | "upload" => {
            let mut data = if verb == "draft" { input()? } else { json!({}) };
            let mut ids = vec![];
            for arg in args {
                let photo = PathBuf::from(arg);
                ensure!(photo.is_file() && photo.metadata()?.len() <= 15728640);
                let part = multipart::Part::bytes(fs::read(photo)?).file_name("produto");
                let reply: Value = http
                    .post(format!("{url}/media"))
                    .bearer_auth(&token)
                    .multipart(multipart::Form::new().part("file", part))
                    .send()?
                    .error_for_status()?
                    .json()?;
                ids.push(reply["id"].clone());
            }
            ensure!(!ids.is_empty());
            if verb == "upload" {
                println!("{}", json!(ids));
                return Ok(());
            }
            data["photos"] = json!(ids);
            ("items".into(), data)
        }
        "groups" | "sync" => (
            verb.clone(),
            args.next()
                .map(|id| json!({"facebook_id":id,"parent_id":args.next()}))
                .unwrap_or(json!({})),
        ),
        "edit" | "approve" | "delete" | "refresh" | "renew" | "cancel" | "suggest"
        | "accept-remote" => {
            let id = uuid::Uuid::parse_str(&args.next().context("Informe ID")?)?.to_string();
            let version: u64 = args.next().context("Informe versão")?.parse()?;
            if verb == "edit" {
                let patch = input()?;
                let feed = get()?;
                let mut current = feed["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|i| i["id"] == id)
                    .context("Item ausente")?
                    .clone();
                ensure!(current["version"] == version, "Releia a versão corrente.");
                for k in [
                    "title",
                    "description",
                    "price",
                    "category",
                    "condition",
                    "photos",
                    "groups",
                ] {
                    if let Some(v) = patch.get(k) {
                        current[k] = v.clone()
                    }
                }
                (format!("items/{id}"), current)
            } else {
                (format!("items/{id}/{verb}"), json!({"version":version}))
            }
        }
        _ => anyhow::bail!("Use vitrine help."),
    };
    let req = if verb == "edit" {
        http.put(format!("{url}/{path}"))
    } else {
        http.post(format!("{url}/{path}"))
    };
    let res = req.bearer_auth(token).json(&body).send()?;
    let status = res.status();
    let v: Value = res.json()?;
    ensure!(
        status.is_success(),
        "{}",
        v["error"].as_str().unwrap_or("Falha na API.")
    );
    println!("{}", v);
    Ok(())
}
