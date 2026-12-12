# Bangun inti Rust/WASM dan salin hasilnya ke src/wasm/.
# Jalankan dari folder proyek (root) : pwsh tools/build-wasm.ps1
# (di Windows gunakan powershell -ExecutionPolicy Bypass -File tools/build-wasm.ps1)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..\rust-core')
try {
    cargo build --release --target wasm32-unknown-unknown
    if ($LASTEXITCODE -ne 0) { throw "cargo build gagal ($LASTEXITCODE)" }
    $meta = cargo metadata --no-deps --format-version 1 | ConvertFrom-Json
    $src = Join-Path $meta.target_directory 'wasm32-unknown-unknown\release\solarium_core.wasm'
    $destDir = Join-Path $PSScriptRoot '..\src\wasm'
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    Copy-Item -Force $src (Join-Path $destDir 'solarium_core.wasm')
    $len = (Get-Item (Join-Path $destDir 'solarium_core.wasm')).Length
    Write-Output "OK -> src/wasm/solarium_core.wasm ($len byte)"
} finally {
    Pop-Location
}
