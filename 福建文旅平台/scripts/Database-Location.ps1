# Store the physical directory so packaged and Explorer launches use the same MySQL files.
function Resolve-DatabasePhysicalPath([string]$Path) {
    if (!('FujianTourism.PathIdentity' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Text;
using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;
namespace FujianTourism {
  public static class PathIdentity {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint size, uint flags);
  }
}
'@
    }
    $full=[IO.Path]::GetFullPath($Path)
    $existing=$full; $tail=[Collections.Generic.Stack[string]]::new()
    while (!(Test-Path -LiteralPath $existing -PathType Container)) {
        $parent=Split-Path -Parent $existing
        if (!$parent -or $parent -eq $existing) { throw '无法确认数据库目录的物理路径。' }
        $tail.Push((Split-Path -Leaf $existing)); $existing=$parent
    }
    $handle=[FujianTourism.PathIdentity]::CreateFileW($existing,0,7,[IntPtr]::Zero,3,0x02000000,[IntPtr]::Zero)
    try {
        if ($handle.IsInvalid) { throw '无法读取数据库目录的物理路径。' }
        $buffer=[Text.StringBuilder]::new(32768)
        $count=[FujianTourism.PathIdentity]::GetFinalPathNameByHandleW($handle,$buffer,$buffer.Capacity,0)
        if (!$count -or $count -ge $buffer.Capacity) { throw '无法解析数据库目录的物理路径。' }
        $resolved=$buffer.ToString()
        if ($resolved.StartsWith('\\?\UNC\')) { $resolved='\\'+$resolved.Substring(8) }
        elseif ($resolved.StartsWith('\\?\')) { $resolved=$resolved.Substring(4) }
        while ($tail.Count) { $resolved=Join-Path $resolved $tail.Pop() }
        return [IO.Path]::GetFullPath($resolved)
    } finally { $handle.Dispose() }
}

function Resolve-ProjectDatabaseLocation {
    param([string]$ProjectRoot,[string]$ConfiguredDataRoot,[string]$LocalApplicationData=$env:LOCALAPPDATA,[string]$ConfiguredRuntime)
    $hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($ProjectRoot))).Substring(0,12).ToLowerInvariant()
    $standard=Join-Path $LocalApplicationData "FujianTourismDev/$hash"
    $roots=[Collections.Generic.List[string]]::new(); $roots.Add([IO.Path]::GetFullPath($standard))
    $packages=Join-Path $LocalApplicationData 'Packages'
    $families=@()
    try { $families=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop | Select-Object -ExpandProperty PackageFamilyName) } catch { }
    foreach ($family in $families) {
        if ($family -notmatch '^OpenAI\.Codex_[a-zA-Z0-9]+$') { continue }
        $roots.Add([IO.Path]::GetFullPath((Join-Path (Join-Path $packages $family) "LocalCache/Local/FujianTourismDev/$hash")))
    }
    $candidate=if ($ConfiguredDataRoot) { [IO.Path]::GetFullPath($ConfiguredDataRoot) } else { Join-Path $standard 'mysql-data' }
    $projectData=Join-Path ([IO.Path]::GetFullPath($ProjectRoot)) 'database/mysql-data'
    if ($candidate -eq $projectData) {
        $physical=Resolve-DatabasePhysicalPath $candidate
        $expected=Join-Path (Resolve-DatabasePhysicalPath $ProjectRoot) 'database/mysql-data'
        if ($physical -ne $expected) { throw '项目数据库目录已被重定向，未启动。' }
        $runtime=if ($ConfiguredRuntime) { Resolve-DatabasePhysicalPath $ConfiguredRuntime } else { Resolve-DatabasePhysicalPath $standard }
        if ($runtime -notin $roots) { throw '数据库进程运行目录不在本用户的项目运行目录内。' }
        return @{DataRoot=$physical; Runtime=$runtime; LaunchDataRoot=(Join-Path $runtime 'project-mysql-data'); Marker=(Join-Path $physical '.fujian-database-ready')}
    }
    $inside={ param($value,$root) $value.StartsWith($root.TrimEnd('\','/')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) }
    if (!@($roots | Where-Object { & $inside $candidate $_ }).Count) { throw 'mysqlDataRoot必须位于本项目独立MySQL运行目录内。' }
    $physical=Resolve-DatabasePhysicalPath $candidate
    $physicalRoots=@($roots | ForEach-Object { Resolve-DatabasePhysicalPath $_ } | Select-Object -Unique)
    if (!@($roots | Where-Object { & $inside $physical $_ }).Count) { throw '数据库物理路径已离开本用户项目目录，未启动。' }
    $runtime=@($physicalRoots | Where-Object { & $inside $physical $_ } | Select-Object -First 1)
    if (!$runtime.Count) { throw '数据库物理目录超出本项目允许范围，未启动或迁移数据。' }
    return @{DataRoot=$physical; Runtime=$runtime[0]; LaunchDataRoot=$physical; Marker=(Join-Path $physical '.fujian-database-ready')}
}

function Assert-DatabaseLaunchPath($Location) {
    if ($Location.LaunchDataRoot -eq $Location.DataRoot) { return }
    $entry=Get-Item -LiteralPath $Location.LaunchDataRoot -Force -ErrorAction SilentlyContinue
    if (!$entry -or $entry.LinkType -ne 'Junction' -or (Resolve-DatabasePhysicalPath $Location.LaunchDataRoot) -ne $Location.DataRoot) {
        throw 'MySQL 的路径连接与项目数据库物理目录不一致。'
    }
}
