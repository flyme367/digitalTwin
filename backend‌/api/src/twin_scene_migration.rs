//! Backfills existing DTPJ snapshots after the Twin V2 codec upgrade.

use std::{env, path::PathBuf, time::Duration};

use anyhow::{Context, bail, ensure};
use axum::body::Bytes;
use sqlx::mysql::MySqlPoolOptions;

use crate::{object_store, scene};

#[derive(sqlx::FromRow)]
struct SnapshotRow {
    id: String,
    draft_snapshot: Option<String>,
    published_snapshot: Option<String>,
    published_vault_snapshot: Option<String>,
}

struct Replacement {
    project_id: String,
    namespace: &'static str,
    previous_hash: String,
    next_hash: String,
}

pub(crate) async fn run_cli(args: &[String]) -> anyhow::Result<()> {
    let archive = match args {
        [flag, path] if flag == "--import-archive" => Some(PathBuf::from(path)),
        _ => None,
    };
    let apply = match args {
        [] => false,
        [arg] if arg == "--apply" => true,
        [flag, path] if flag == "--check" => {
            let bytes = tokio::fs::read(path).await.context("read DTPJ snapshot")?;
            ensure!(
                scene::migrate_dtpj_twin_scenes(&bytes)?.is_none(),
                "snapshot still contains legacy Twin scenes"
            );
            return Ok(());
        }
        [flag, _] if flag == "--import-archive" => true,
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "Usage: digitaltwin-api migrate-twin-v2 [--apply | --check <file>]\nWithout --apply, inspect draft and published snapshots without writing changes."
            );
            return Ok(());
        }
        _ => bail!("expected migrate-twin-v2 [--apply | --check <file>]"),
    };
    let mysql = MySqlPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&super::setting(
            "DATABASE_URL",
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED",
        ))
        .await
        .context("connect to MySQL")?;
    let data_dir = env::var_os("PROJECT_DATA_DIR").map_or_else(
        || PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data"),
        PathBuf::from,
    );
    let storage =
        object_store::ObjectStore::from_env(data_dir).context("configure object store")?;
    if let Some(directory) = archive {
        return import_archive(&mysql, &storage, &directory).await;
    }
    let rows: Vec<SnapshotRow> = sqlx::query_as(
        "SELECT id, draft_snapshot, published_snapshot, published_vault_snapshot FROM projects WHERE kind = 'project' ORDER BY id",
    )
    .fetch_all(&mysql)
    .await
    .context("list project snapshots")?;

    let mut scanned = 0;
    let mut errors = 0;
    let mut replacements = Vec::new();
    for row in &rows {
        for (namespace, hash) in [
            ("drafts", row.draft_snapshot.as_deref()),
            ("publications", row.published_snapshot.as_deref()),
            (
                "publications_vault",
                row.published_vault_snapshot.as_deref(),
            ),
        ] {
            let Some(hash) = hash else { continue };
            scanned += 1;
            let upgraded = async {
                let source = storage
                    .get_immutable(namespace, "dtpj", hash)
                    .await?
                    .context("referenced snapshot is missing")?;
                scene::migrate_dtpj_twin_scenes(&source).map_err(anyhow::Error::from)
            }
            .await;
            let bytes = match upgraded {
                Ok(Some(bytes)) => bytes,
                Ok(None) => continue,
                Err(err) => {
                    eprintln!("{} {namespace} {hash}: {err:#}", row.id);
                    errors += 1;
                    continue;
                }
            };
            let next_hash = if apply {
                storage
                    .put_immutable(
                        namespace,
                        "dtpj",
                        Bytes::from(bytes),
                        scene::FLATBUFFERS_CONTENT_TYPE,
                    )
                    .await
                    .with_context(|| {
                        format!("store upgraded {namespace} snapshot for {}", row.id)
                    })?
            } else {
                object_store::content_hash(&bytes)
            };
            println!("{}\t{namespace}\t{hash}\t{next_hash}", row.id);
            replacements.push(Replacement {
                project_id: row.id.clone(),
                namespace,
                previous_hash: hash.to_owned(),
                next_hash,
            });
        }
    }
    println!(
        "Projects: {}, snapshots scanned: {scanned}, upgrades: {}, errors: {errors}",
        rows.len(),
        replacements.len()
    );
    if apply && !replacements.is_empty() {
        let mut transaction = mysql.begin().await?;
        for replacement in &replacements {
            let statement = match replacement.namespace {
                "drafts" => {
                    "UPDATE projects SET draft_snapshot = ? WHERE id = ? AND draft_snapshot = ?"
                }
                "publications_vault" => {
                    "UPDATE projects SET published_vault_snapshot = ? WHERE id = ? AND published_vault_snapshot = ?"
                }
                _ => {
                    "UPDATE projects SET published_snapshot = ? WHERE id = ? AND published_snapshot = ?"
                }
            };
            let updated = sqlx::query(statement)
                .bind(&replacement.next_hash)
                .bind(&replacement.project_id)
                .bind(&replacement.previous_hash)
                .execute(&mut *transaction)
                .await?;
            ensure!(
                updated.rows_affected() == 1,
                "project {} changed during migration",
                replacement.project_id
            );
        }
        transaction.commit().await?;
        println!(
            "Updated {} snapshot references. The original immutable snapshots remain available.",
            replacements.len()
        );
    }
    ensure!(
        errors == 0,
        "{errors} referenced snapshots could not be scanned; see the report above"
    );
    Ok(())
}

async fn import_archive(
    mysql: &sqlx::MySqlPool,
    storage: &object_store::ObjectStore,
    directory: &std::path::Path,
) -> anyhow::Result<()> {
    let manifest = tokio::fs::read_to_string(directory.join("archive-replacements.tsv")).await?;
    let mut replacements = Vec::new();
    for line in manifest.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        ensure!(
            fields.len() == 4 && fields[2] == "NULL",
            "invalid archive manifest"
        );
        let project_id = uuid::Uuid::parse_str(fields[0])?.to_string();
        let namespace = match fields[1] {
            "drafts" => "drafts",
            "publications" => "publications",
            "publications_vault" => "publications_vault",
            _ => bail!("invalid snapshot namespace"),
        };
        let hash = fields[3];
        ensure!(
            hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid snapshot hash"
        );
        let bytes =
            tokio::fs::read(directory.join("archive-dtpj").join(format!("{hash}.dtpj"))).await?;
        ensure!(
            object_store::content_hash(&bytes) == hash,
            "archive hash mismatch"
        );
        ensure!(
            scene::migrate_dtpj_twin_scenes(&bytes)?.is_none(),
            "archive still needs migration"
        );
        let stored = storage
            .put_immutable(
                namespace,
                "dtpj",
                Bytes::from(bytes),
                scene::FLATBUFFERS_CONTENT_TYPE,
            )
            .await?;
        ensure!(stored == hash, "stored hash mismatch");
        replacements.push((project_id, namespace, stored));
    }
    let mut transaction = mysql.begin().await?;
    for (project_id, namespace, hash) in &replacements {
        let query = match *namespace {
            "drafts" => {
                "UPDATE projects SET draft_snapshot = ? WHERE id = ? AND deleted_at IS NOT NULL AND draft_snapshot IS NULL"
            }
            "publications_vault" => {
                "UPDATE projects SET published_vault_snapshot = ? WHERE id = ? AND deleted_at IS NOT NULL AND published_vault_snapshot IS NULL"
            }
            _ => {
                "UPDATE projects SET published_snapshot = ? WHERE id = ? AND deleted_at IS NOT NULL AND published_snapshot IS NULL"
            }
        };
        let result = sqlx::query(query)
            .bind(hash)
            .bind(project_id)
            .execute(&mut *transaction)
            .await?;
        ensure!(
            result.rows_affected() == 1,
            "archive project {project_id} changed during migration"
        );
    }
    transaction.commit().await?;
    println!("Imported {} archived V2 snapshots", replacements.len());
    Ok(())
}
