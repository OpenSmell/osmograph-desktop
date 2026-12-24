// OpenPOM model bridge — calls the Python OpenPOM predictor via subprocess.

use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};

#[derive(Debug, Serialize, Deserialize)]
pub struct OpenPOMPredictRequest {
    pub smiles: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OpenPOMPrediction {
    pub label: String,
    pub confidence: f64,
    pub uncertainty: [f64; 2],
    pub distance_to_domain: f64,
    pub in_domain: bool,
    pub refusal_reason: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OpenPOMPredictResponse {
    pub smiles: String,
    pub predictions: Vec<OpenPOMPrediction>,
    pub top_prediction: Option<OpenPOMPrediction>,
    pub domain_status: String,
    pub domain_reason: Option<String>,
    pub distance_to_domain: f64,
}

/// Find the OpenPOM Python script. Looks in several locations relative to
/// the executable.
fn openpom_script_path() -> Option<String> {
    // Check alongside the executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [
                dir.join("openpom_model.py"),
                dir.join("openpom").join("openpom_model.py"),
                dir.parent().unwrap_or(dir).join("src-tauri").join("src").join("openpom_model.py"),
            ] {
                if candidate.exists() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

/// Run the OpenPOM Python predictor and return the parsed response.
pub fn predict_odors(smiles: &str) -> Result<OpenPOMPredictResponse, String> {
    let script = openpom_script_path().ok_or_else(|| {
        "OpenPOM model script not found. Expected openpom_model.py next to the executable."
    })?;

    let output = Command::new("python3")
        .arg(&script)
        .arg("predict")
        .arg(smiles)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run OpenPOM model: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("OpenPOM model failed: {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(&stdout).map_err(|e| format!("Failed to parse OpenPOM output: {}", e))
}

#[tauri::command]
pub fn openpom_predict(smiles: String) -> Result<OpenPOMPredictResponse, String> {
    predict_odors(&smiles)
}
