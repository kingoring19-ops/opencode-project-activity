# Installs Project Activity into the current user's OpenCode config directory.
$ErrorActionPreference = "Stop"
$dest = Join-Path $env:USERPROFILE ".config\opencode\plugins\project-activity"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item (Join-Path $PSScriptRoot "plugin.toml") $dest -Force
Copy-Item (Join-Path $PSScriptRoot "init.js") $dest -Force
Copy-Item (Join-Path $PSScriptRoot "locales") $dest -Recurse -Force
Copy-Item (Join-Path $PSScriptRoot "icons") $dest -Recurse -Force
Write-Host "Project Activity installed to $dest"
Write-Host "Reload OpenCode Desktop (or Settings -> Extensions -> Plugins -> Reload) and approve the plugin if prompted."
