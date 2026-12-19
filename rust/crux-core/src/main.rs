// crux-core: kleiner Hintergrund-Helfer fuer den Crux Launcher.
//
// Aufgabe: SHA1-Hashes vieler Dateien parallel berechnen. Der Launcher nutzt
// das, um die Dateipruefung von Minecraft (Assets + Libraries) schneller zu
// machen. Ergebnisse werden als JSON-Datei zwischengespeichert; beim naechsten
// Lauf werden unveraenderte Dateien (gleiche Groesse + mtime) nicht neu gelesen.
use rayon::prelude::*;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

fn sha1_file(p: &Path) -> Option<String> {
    let mut f = fs::File::open(p).ok()?;
    let mut h = Sha1::new();
    let mut buf = [0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Some(format!("{:x}", h.finalize()))
}

fn normalize(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || args[0] != "hash-index" {
        eprintln!("usage: crux-core hash-index --root DIR [--root DIR] [--cache FILE] [--out FILE]");
        std::process::exit(2);
    }

    let mut roots: Vec<PathBuf> = Vec::new();
    let mut cache_file: Option<PathBuf> = None;
    let mut out_file: Option<PathBuf> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                if i + 1 < args.len() {
                    roots.push(PathBuf::from(&args[i + 1]));
                }
                i += 2;
            }
            "--cache" => {
                if i + 1 < args.len() {
                    cache_file = Some(PathBuf::from(&args[i + 1]));
                }
                i += 2;
            }
            "--out" => {
                if i + 1 < args.len() {
                    out_file = Some(PathBuf::from(&args[i + 1]));
                }
                i += 2;
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }
    if roots.is_empty() {
        eprintln!("no --root given");
        std::process::exit(2);
    }

    let started = Instant::now();

    // Alter Index (falls vorhanden): Pfad -> (Groesse, mtime, sha1)
    let mut old: HashMap<String, (u64, u64, String)> = HashMap::new();
    if let Some(cf) = &cache_file {
        if let Ok(text) = fs::read_to_string(cf) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(files) = v.get("files").and_then(|f| f.as_object()) {
                    for (k, e) in files {
                        let size = e.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
                        let mtime = e.get("mtime").and_then(|x| x.as_u64()).unwrap_or(0);
                        if let Some(sha) = e.get("sha1").and_then(|x| x.as_str()) {
                            old.insert(k.clone(), (size, mtime, sha.to_string()));
                        }
                    }
                }
            }
        }
    }

    // Dateien sammeln
    let mut todo: Vec<(String, PathBuf, u64, u64)> = Vec::new();
    for root in &roots {
        if !root.exists() {
            continue;
        }
        for entry in walkdir::WalkDir::new(root).follow_links(false) {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            todo.push((normalize(path), path.to_path_buf(), size, mtime));
        }
    }

    let total = todo.len();
    let mut reused = 0usize;

    let results: Vec<(String, u64, u64, Option<String>)> = todo
        .par_iter()
        .map(|(key, path, size, mtime)| {
            if let Some((osize, omtime, osha)) = old.get(key) {
                if *osize == *size && *omtime == *mtime && !osha.is_empty() {
                    return (key.clone(), *size, *mtime, Some(osha.clone()));
                }
            }
            (key.clone(), *size, *mtime, sha1_file(path))
        })
        .collect();

    let mut files = serde_json::Map::new();
    let mut hashed = 0usize;
    for (key, size, mtime, sha) in results {
        if let Some(sha) = sha {
            if !old.contains_key(&key) || old.get(&key).map(|v| v.2 != sha).unwrap_or(true) {
                hashed += 1;
            } else {
                reused += 1;
            }
            let mut e = serde_json::Map::new();
            e.insert("size".into(), serde_json::json!(size));
            e.insert("mtime".into(), serde_json::json!(mtime));
            e.insert("sha1".into(), serde_json::json!(sha));
            files.insert(key, serde_json::Value::Object(e));
        }
    }

    let doc = serde_json::json!({ "files": files });
    let text = serde_json::to_string(&doc).unwrap_or_else(|_| "{\"files\":{}}".to_string());
    match &out_file {
        Some(p) => {
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(e) = fs::write(p, &text) {
                eprintln!("write failed: {e}");
                std::process::exit(1);
            }
        }
        None => println!("{text}"),
    }

    eprintln!(
        "crux-core: {} Dateien, {} neu gehasht, {} aus Cache, {} ms",
        total,
        hashed,
        reused,
        started.elapsed().as_millis()
    );
}
