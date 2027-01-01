//! Portable Local IR library export/import primitives. Raw code bytes remain
//! inside Core response/file privileges; metadata views stay unchanged.

use super::ir::{
    create_ir_remote_with_type, upsert_ir_code_with_climate, ClimateIrState,
};
use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IrTransferCommand {
    pub command_name: String,
    pub profile: String,
    pub encoding_format: String,
    pub raw_code: String,
    pub head: Option<String>,
    pub climate_state: Option<ClimateIrState>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IrTransferRemote {
    pub name: String,
    pub remote_type: Option<String>,
    pub commands: Vec<IrTransferCommand>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IrImportMode {
    Reject,
    Skip,
    Overwrite,
}

impl IrImportMode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "reject" => Some(Self::Reject),
            "skip" => Some(Self::Skip),
            "overwrite" => Some(Self::Overwrite),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reject => "reject",
            Self::Skip => "skip",
            Self::Overwrite => "overwrite",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct IrImportConflict {
    pub remote: String,
    pub command: Option<String>,
    pub kind: String,
}

#[derive(Clone, Debug, Default)]
pub struct IrImportSummary {
    pub created_remotes: usize,
    pub reused_remotes: usize,
    pub created_commands: usize,
    pub updated_commands: usize,
    pub skipped_commands: usize,
    pub conflicts: Vec<IrImportConflict>,
}

fn remote_id_by_name(
    db: &Connection,
    device_id: &str,
    name: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT id FROM tuya_ir_remotes WHERE device_id=?1 AND name=?2",
        params![device_id, name],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn code_id_by_name(
    db: &Connection,
    remote_id: &str,
    command_name: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT id FROM tuya_ir_codes WHERE remote_id=?1 AND command_name=?2",
        params![remote_id, command_name],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn export_ir_library(
    db: &Connection,
    device_id: &str,
    remote_selection: Option<&[String]>,
    command_selection: Option<&[String]>,
) -> Result<Vec<IrTransferRemote>, String> {
    ensure_active_device(db, device_id)?;
    let remotes = list_ir_remotes(db, device_id)?;
    let selected_remotes: Vec<IrRemoteView> = match remote_selection {
        Some(names) => {
            if names.is_empty() {
                return Err("Selected IR remote list must not be empty".into());
            }
            for name in names {
                if !remotes.iter().any(|remote| remote.name == *name) {
                    return Err(format!("Selected IR remote not found: {name}"));
                }
            }
            remotes
                .iter()
                .filter(|remote| names.iter().any(|name| name == &remote.name))
                .cloned()
                .collect()
        }
        None => remotes,
    };
    let commands_filter = match command_selection {
        Some([]) => {
            return Err("Selected IR command list must not be empty".into());
        }
        other => other,
    };
    let mut found_commands = BTreeSet::new();
    let mut output = Vec::new();
    for remote in selected_remotes {
        let mut commands = Vec::new();
        let sql = "SELECT command_name,profile,encoding_format,raw_code,head,climate_state_json FROM tuya_ir_codes WHERE remote_id=?1 ORDER BY command_name,id";
        let mut statement = db.prepare(sql).map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([&remote.id], |row| {
                let climate_json: Option<String> = row.get(5)?;
                let climate_state = climate_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
                Ok(IrTransferCommand {
                    command_name: row.get(0)?,
                    profile: row.get(1)?,
                    encoding_format: row.get(2)?,
                    raw_code: row.get(3)?,
                    head: row.get(4)?,
                    climate_state,
                })
            })
            .map_err(|error| error.to_string())?;
        for command in rows {
            let command = command.map_err(|error| error.to_string())?;
            if let Some(names) = commands_filter {
                if !names.iter().any(|name| name == &command.command_name) {
                    continue;
                }
                found_commands.insert(command.command_name.clone());
            }
            commands.push(command);
        }
        if commands_filter.is_some() && commands.is_empty() {
            continue;
        }
        output.push(IrTransferRemote {
            name: remote.name,
            remote_type: Some(remote.remote_type),
            commands,
        });
    }
    if let Some(names) = commands_filter {
        let missing: Vec<&str> = names
            .iter()
            .filter(|name| !found_commands.contains(name.as_str()))
            .map(String::as_str)
            .collect();
        if !missing.is_empty() {
            return Err(format!(
                "Selected IR command(s) not found: {}",
                missing.join(", ")
            ));
        }
    }
    Ok(output)
}

fn validate_input(remotes: &[IrTransferRemote]) -> Result<(), String> {
    if remotes.len() as i64 > MAX_IR_REMOTES_PER_DEVICE {
        return Err("IR import exceeds remote limit".into());
    }
    let mut remote_names = BTreeSet::new();
    for remote in remotes {
        if !valid_ir_name(&remote.name) {
            return Err("Invalid IR remote name".into());
        }
        if !remote_names.insert(remote.name.as_str()) {
            return Err(format!(
                "Duplicate IR remote name in import: {}",
                remote.name
            ));
        }
        if remote.commands.len() as i64 > MAX_IR_CODES_PER_REMOTE {
            return Err("IR import exceeds command limit for remote".into());
        }
        let mut command_names = BTreeSet::new();
        for command in &remote.commands {
            validate_code_fields(
                &command.command_name,
                &command.encoding_format,
                &command.raw_code,
                &command.profile,
            )?;
            if command
                .head
                .as_deref()
                .is_some_and(|value| value.len() > 1024 || value.chars().any(char::is_control))
            {
                return Err("Invalid IR head value".into());
            }
            if !command_names.insert(command.command_name.as_str()) {
                return Err(format!(
                    "Duplicate IR command name in import: {}",
                    command.command_name
                ));
            }
        }
    }
    Ok(())
}

fn plan_import(
    db: &Connection,
    device_id: &str,
    remotes: &[IrTransferRemote],
    mode: IrImportMode,
) -> Result<(IrImportSummary, Vec<bool>), String> {
    validate_input(remotes)?;
    ensure_active_device(db, device_id)?;
    let existing_remotes: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_ir_remotes WHERE device_id=?1",
            [device_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let mut summary = IrImportSummary::default();
    let mut remote_exists_flags = Vec::with_capacity(remotes.len());
    let mut new_remotes = 0i64;
    for remote in remotes {
        let existing_remote = remote_id_by_name(db, device_id, &remote.name)?;
        let exists = existing_remote.is_some();
        remote_exists_flags.push(exists);
        if exists {
            summary.reused_remotes += 1;
        } else {
            new_remotes += 1;
            summary.created_remotes += 1;
        }
        if exists {
            summary.conflicts.push(IrImportConflict {
                remote: remote.name.clone(),
                command: None,
                kind: "remote".into(),
            });
        }
        if let Some(remote_id) = existing_remote.as_deref() {
            let existing_codes: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM tuya_ir_codes WHERE remote_id=?1",
                    [remote_id],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            let new_for_remote = remote
                .commands
                .iter()
                .filter(|command| {
                    code_id_by_name(db, remote_id, &command.command_name)
                        .ok()
                        .flatten()
                        .is_none()
                })
                .count() as i64;
            if existing_codes + new_for_remote > MAX_IR_CODES_PER_REMOTE {
                return Err("IR import exceeds command limit for remote".into());
            }
        }
        for command in &remote.commands {
            let existing_code = match existing_remote.as_deref() {
                Some(remote_id) => code_id_by_name(db, remote_id, &command.command_name)?,
                None => None,
            };
            if existing_code.is_some() {
                summary.conflicts.push(IrImportConflict {
                    remote: remote.name.clone(),
                    command: Some(command.command_name.clone()),
                    kind: "command".into(),
                });
                match mode {
                    IrImportMode::Reject => {}
                    IrImportMode::Skip => summary.skipped_commands += 1,
                    IrImportMode::Overwrite => summary.updated_commands += 1,
                }
            } else {
                summary.created_commands += 1;
            }
        }
    }
    if existing_remotes + new_remotes > MAX_IR_REMOTES_PER_DEVICE {
        return Err("IR import exceeds remote limit for device".into());
    }
    Ok((summary, remote_exists_flags))
}

pub fn preview_ir_import(
    db: &Connection,
    device_id: &str,
    remotes: &[IrTransferRemote],
    mode: IrImportMode,
) -> Result<IrImportSummary, String> {
    let (summary, _) = plan_import(db, device_id, remotes, mode)?;
    Ok(summary)
}

pub fn import_ir_library(
    db: &Connection,
    device_id: &str,
    remotes: &[IrTransferRemote],
    mode: IrImportMode,
) -> Result<IrImportSummary, String> {
    let (summary, remote_exists_flags) = plan_import(db, device_id, remotes, mode)?;
    if mode == IrImportMode::Reject && !summary.conflicts.is_empty() {
        return Err(
            "TUYA_IR_IMPORT_CONFLICT: import conflicts with existing library entries".into(),
        );
    }
    if remotes.is_empty() {
        return Ok(summary);
    }
    db.execute_batch("SAVEPOINT ir_import")
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<(), String> {
        for (remote, existed) in remotes.iter().zip(remote_exists_flags.iter().copied()) {
            let remote_id = if existed {
                remote_id_by_name(db, device_id, &remote.name)?
                    .ok_or_else(|| "IR remote disappeared during import".to_owned())?
            } else {
                create_ir_remote_with_type(
                    db,
                    device_id,
                    &remote.name,
                    remote.remote_type.as_deref().unwrap_or("generic"),
                )?
                .id
            };
            for command in &remote.commands {
                let existing = code_id_by_name(db, &remote_id, &command.command_name)?;
                if existing.is_some() && mode == IrImportMode::Skip {
                    continue;
                }
                upsert_ir_code_with_climate(
                    db,
                    &remote_id,
                    &command.command_name,
                    &command.encoding_format,
                    &command.raw_code,
                    command.head.as_deref(),
                    &command.profile,
                    existing.is_some() && mode == IrImportMode::Overwrite,
                    command.climate_state.as_ref(),
                )?;
            }
        }
        Ok(())
    })();
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE ir_import")
                .map_err(|error| error.to_string())?;
            Ok(summary)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO ir_import; RELEASE ir_import");
            Err(error)
        }
    }
}
