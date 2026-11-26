<#
.SYNOPSIS
  Open or close Windows Firewall for the Defuse Zero LAN server.

.DESCRIPTION
  on      Temporarily DISABLES the inbound "node.exe" Block rules (it does not delete them) and adds an
          inbound Allow rule for the game port, limited to your local subnet.
  off     Removes the Allow rule and RE-ENABLES exactly the block rules that "on" disabled.
  status  Read-only: shows the network category, the block rules, the allow rule and whether the port is listening.

  "on" and "off" need administrator rights; the script asks for them through a UAC prompt.
  If IT manages the firewall (Group Policy / Intune) it may ignore or reset local changes.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\lan-firewall.ps1 on
  powershell -ExecutionPolicy Bypass -File scripts\lan-firewall.ps1 off
  powershell -ExecutionPolicy Bypass -File scripts\lan-firewall.ps1 status -Port 3000
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('on', 'off', 'status')]
  [string]$Action = 'status',
  [int]$Port = 3000,
  [switch]$Elevated   # internal: set when the script relaunched itself as administrator
)

$ErrorActionPreference = 'Stop'
$RuleName  = 'Defuse Zero'
$StateFile = Join-Path $PSScriptRoot '.lan-firewall-state.json'

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-NodeBlockRules {
  Get-NetFirewallRule -DisplayName 'node.exe' -ErrorAction SilentlyContinue |
    Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' }
}

function Get-SavedNames {
  if (Test-Path $StateFile) { @((Get-Content $StateFile -Raw | ConvertFrom-Json).disabled) } else { @() }
}

function Show-Status {
  Write-Host ''
  Write-Host 'Network profile(s):'
  Get-NetConnectionProfile | ForEach-Object { Write-Host ('  {0} ({1}) = {2}' -f $_.Name, $_.InterfaceAlias, $_.NetworkCategory) }

  Write-Host ''
  Write-Host 'Inbound "node.exe" Block rules:'
  $blocks = @(Get-NodeBlockRules)
  if ($blocks.Count -eq 0) { Write-Host '  none' }
  foreach ($r in $blocks) { Write-Host ('  {0}  enabled={1}  profile={2}' -f $r.Name, $r.Enabled, $r.Profile) }

  Write-Host ''
  $allow = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
  if ($allow) {
    $addr = ($allow | Get-NetFirewallAddressFilter).RemoteAddress
    Write-Host ('Allow rule "{0}": enabled={1}, remote={2}, profile={3}' -f $RuleName, $allow.Enabled, $addr, $allow.Profile)
  } else {
    Write-Host ('Allow rule "{0}": not present' -f $RuleName)
  }

  $listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  Write-Host ('Port {0}: {1}' -f $Port, $(if ($listening) { 'a server is listening' } else { 'nothing listening (start it with: npm run host)' }))

  $inactive = @(Get-SavedNames)
  if ($inactive.Count -gt 0) { Write-Host ('Pending restore: {0} block rule(s) disabled by this script - run "off" to restore.' -f $inactive.Count) }
  Write-Host ''
}

function Enable-LanAccess {
  # Remember (and merge with any previous run) which block rules we turn off, so "off" restores exactly those.
  $saved  = @(Get-SavedNames)
  $active = @(Get-NodeBlockRules | Where-Object { $_.Enabled.ToString() -eq 'True' })
  $names  = @($saved + ($active | ForEach-Object { $_.Name }) | Select-Object -Unique)
  if ($names.Count -gt 0) {
    @{ disabled = $names } | ConvertTo-Json | Set-Content -Path $StateFile -Encoding UTF8
  }
  foreach ($r in $active) {
    Disable-NetFirewallRule -Name $r.Name
    Write-Host ('Disabled block rule {0}' -f $r.Name)
  }

  if (Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $RuleName
  }
  New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Protocol TCP -LocalPort $Port `
    -Profile Any -RemoteAddress LocalSubnet -Action Allow | Out-Null
  Write-Host ('Added inbound Allow rule "{0}": TCP {1}, local subnet only.' -f $RuleName, $Port)

  Write-Host ''
  Write-Host 'Players can now open:'
  Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    ForEach-Object { Write-Host ('  http://{0}:{1}   ({2})' -f $_.IPAddress, $Port, $_.InterfaceAlias) }
  Write-Host 'Run "off" after the event to restore the original rules.'
}

function Disable-LanAccess {
  if (Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $RuleName
    Write-Host ('Removed Allow rule "{0}".' -f $RuleName)
  } else {
    Write-Host ('Allow rule "{0}" was not present.' -f $RuleName)
  }
  foreach ($name in (Get-SavedNames)) {
    $r = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if ($r) {
      Enable-NetFirewallRule -Name $name
      Write-Host ('Re-enabled block rule {0}' -f $name)
    } else {
      Write-Host ('Block rule {0} no longer exists; skipped.' -f $name)
    }
  }
  if (Test-Path $StateFile) { Remove-Item $StateFile -Force }
  Write-Host 'Firewall restored.'
}

if ($Action -eq 'status') { Show-Status; exit 0 }

if (-not (Test-Admin)) {
  Write-Host 'Administrator rights are needed - approve the UAC prompt...'
  $relaunch = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $PSCommandPath), $Action, '-Port', "$Port", '-Elevated')
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $relaunch -Wait
  Write-Host ('Done. Check with: powershell -File "{0}" status' -f $PSCommandPath)
  exit 0
}

try {
  if ($Action -eq 'on') { Enable-LanAccess } else { Disable-LanAccess }
} catch {
  Write-Host ('ERROR: {0}' -f $_.Exception.Message) -ForegroundColor Red
  Write-Host 'If IT manages the firewall by policy, local changes may be blocked.'
} finally {
  if ($Elevated) { Read-Host 'Press Enter to close' | Out-Null }
}
