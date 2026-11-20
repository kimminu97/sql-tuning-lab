# Build an isolated Windows x64 distribution. Each run keeps its own output directory.
[CmdletBinding()]
param([switch]$Zip)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$frontend = Join-Path $root 'frontend'
$api = Join-Path $root 'backend/SqlTuningLab.Api'
$packageName = 'SQL-Tuning-Lab-win-x64'

function Invoke-BuildTool {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Executable $($Arguments[0]) failed (exit $LASTEXITCODE)."
    }
}

function Assert-PackageFile([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-Item -LiteralPath $Path).Length -eq 0) {
        throw "Required package file is missing or empty: $Path"
    }
}

try {
    if ($env:OS -ne 'Windows_NT') { throw 'Use Windows to build this package.' }
    $dotnet = (Get-Command 'dotnet.exe' -CommandType Application | Select-Object -First 1).Source
    $node = (Get-Command 'node.exe' -CommandType Application | Select-Object -First 1).Source
    $npm = (Get-Command 'npm.cmd' -CommandType Application | Select-Object -First 1).Source
    $sdkVersion = & $dotnet --version
    if ($LASTEXITCODE -ne 0 -or $sdkVersion -notmatch '^10\.') { throw 'A .NET 10 SDK is required.' }
    Write-Host ".NET SDK $sdkVersion"
    Invoke-BuildTool $node @('--version')
    Invoke-BuildTool $npm @('--version')

    $buildId = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
    $output = Join-Path $root "release/$buildId"
    $package = Join-Path $output $packageName
    $webRoot = Join-Path $package 'wwwroot'
    $assets = Join-Path $webRoot 'assets'
    New-Item -ItemType Directory -Path $webRoot | Out-Null

    Push-Location -LiteralPath $frontend
    try {
        Invoke-BuildTool $npm @('ci', '--no-audit', '--no-fund')
        Invoke-BuildTool $npm @('run', 'build', '--', '--outDir', $webRoot, '--no-emptyOutDir')
    } finally {
        Pop-Location
    }

    Invoke-BuildTool $dotnet @('publish', (Join-Path $api 'SqlTuningLab.Api.csproj'), '-c', 'Release',
        '-r', 'win-x64', '--self-contained', 'true', '-o', $package, '-p:WindowsLocalPackage=true',
        '-p:PublishSingleFile=false', '-p:PublishTrimmed=false', '-p:PublishAot=false', '-p:DebugType=None',
        '-p:IsTransformWebConfigDisabled=true')

    $appName = 'SQL Tuning Lab.exe'
    $appHost = Join-Path $package 'SqlTuningLab.Api.exe'
    Assert-PackageFile $appHost
    Rename-Item -LiteralPath $appHost -NewName $appName

    $licensePath = Join-Path $package 'licenses'
    New-Item -ItemType Directory -Path $licensePath | Out-Null
    $restore = Get-Content -LiteralPath (Join-Path $api 'obj/project.assets.json') -Raw | ConvertFrom-Json
    foreach ($pack in 'Microsoft.NETCore.App.Runtime.win-x64', 'Microsoft.AspNetCore.App.Runtime.win-x64') {
        $dependency = $restore.project.frameworks.'net10.0'.downloadDependencies | Where-Object name -eq $pack
        if (!$dependency -or $dependency.version -notmatch '^\[([^,]+), \1\]$') {
            throw "Cannot identify the restored version of $pack."
        }
        $folder = foreach ($cache in $restore.packageFolders.PSObject.Properties.Name) {
            $candidate = Join-Path $cache ($pack.ToLowerInvariant() + '/' + $Matches[1])
            if (Test-Path -LiteralPath $candidate -PathType Container) { $candidate; break }
        }
        if (!$folder) { throw "Cannot find the restored files for $pack." }
        foreach ($notice in 'LICENSE.txt', 'THIRD-PARTY-NOTICES.TXT') {
            $source = Join-Path $folder $notice
            Assert-PackageFile $source
            Copy-Item -LiteralPath $source -Destination (Join-Path $licensePath "$pack-$notice")
        }
    }

    foreach ($module in 'react', 'react-dom', 'scheduler', 'monaco-editor', 'tailwindcss', 'vite') {
        $modulePath = Join-Path $frontend "node_modules/$module"
        $notices = @(Get-ChildItem -LiteralPath $modulePath -File | Where-Object Name -Match '^(LICENSE|ThirdPartyNotices)(\..+)?$')
        if (!$notices) { throw "Missing license for bundled frontend dependency $module." }
        foreach ($notice in $notices) {
            Copy-Item -LiteralPath $notice.FullName -Destination (Join-Path $licensePath "$module-$($notice.Name)")
        }
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'licenses/SqlScriptDOM-LICENSE.txt') -Destination $licensePath

    foreach ($file in $appName, 'SqlTuningLab.Api.dll', 'SqlTuningLab.Api.deps.json', 'SqlTuningLab.Api.runtimeconfig.json',
        'SqlTuningLab.Core.dll', 'Microsoft.SqlServer.TransactSql.ScriptDom.dll', 'coreclr.dll', 'hostfxr.dll',
        'hostpolicy.dll', 'Microsoft.AspNetCore.Server.Kestrel.Core.dll', 'wwwroot/index.html') {
        Assert-PackageFile (Join-Path $package $file)
    }

    # Fail closed if the static build starts including arbitrary public files or maps.
    $staticEntries = Get-ChildItem -LiteralPath $webRoot -Force
    $assetEntries = Get-ChildItem -LiteralPath $assets -Force
    if (($staticEntries | Where-Object Name -NotIn @('index.html', 'assets')) -or
        ($assetEntries | Where-Object { $_.PSIsContainer -or $_.Name -notmatch '^[\w.-]+-[\w-]{8}\.(js|css|ttf)$' })) {
        throw 'Unexpected file in wwwroot. Review the frontend output before packaging.'
    }
    $index = Get-Content -LiteralPath (Join-Path $webRoot 'index.html') -Raw
    foreach ($extension in 'js', 'css') {
        if ($index -notmatch ('["'']/assets/(index-[\w-]+\.' + $extension + ')["'']')) {
            throw "index.html does not reference a local $extension asset."
        }
        Assert-PackageFile (Join-Path $assets $Matches[1])
    }

    $unexpected = Get-ChildItem -LiteralPath $package -Recurse -Force -File | Where-Object {
        $_.Extension -match '^\.(sql|sqlplan|pdb|cs|ts|tsx|map|log|config|pem|pfx|key|env)$' -or
        $_.Name -match '^(appsettings|credentials|connectionstrings|secrets)\b|^\.env|^\.git'
    }
    if ($unexpected) { throw 'Unexpected source, configuration, fixture or debug files in the package.' }

    if ($Zip) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zipPath = Join-Path $output "$packageName.zip"
        [IO.Compression.ZipFile]::CreateFromDirectory($package, $zipPath, [IO.Compression.CompressionLevel]::Optimal, $true)
        Assert-PackageFile $zipPath
        Write-Host "ZIP: $zipPath"
    }
    Write-Host "Package: $package"
    Write-Host "Run: $(Join-Path $package $appName)"
} catch {
    Write-Error "Windows packaging failed. $_" -ErrorAction Continue
    exit 1
}
