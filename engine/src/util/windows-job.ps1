# Keeps a program and everything it starts together on Windows, so that all of it can be stopped.
#
# Windows finds the children of a program only through their parent, and programs started from Git Bash
# lose that link. A "job" has no such gap: whatever a member starts is a member too, and when the last
# handle to the job closes, Windows ends every member. This script owns the only handle, so ending this
# script (or the platform, which closes its input) ends the program and everything it started.
#
# Input: one process id per line. Output: "ready", then "added" or "failed" for each id.
$ErrorActionPreference = 'Stop'

# The compiler behind Add-Type works in the temporary folder and fails when its path has letters outside
# the system's code page, as with a user name like "Ufuk Calisma" spelled in Turkish. Use a private plain one then.
$plain = $null
if ([IO.Path]::GetTempPath() -match '[^\x20-\x7e]') {
  $plain = Join-Path $env:SystemRoot ('Temp\aidp-' + [Guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($plain)
  $env:TEMP = $plain
  $env:TMP = $plain
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AidpJob {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref Extended info, uint length);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long ProcessTime, JobTime; public uint LimitFlags; public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic Limits; public IoCounters Io; public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  static IntPtr job;
  public static bool Open() {
    job = CreateJobObject(IntPtr.Zero, null);
    var info = new Extended();
    info.Limits.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    return job != IntPtr.Zero && SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(Extended)));
  }
  public static bool Add(uint pid) {
    IntPtr process = OpenProcess(0x0101, false, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    if (process == IntPtr.Zero) return false;
    bool ok = AssignProcessToJobObject(job, process);
    CloseHandle(process);
    return ok;
  }
}
'@
if ($plain) { try { [IO.Directory]::Delete($plain, $true) } catch { } }
if (-not [AidpJob]::Open()) { exit 1 }
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([AidpJob]::Add([uint32]$line)) { [Console]::Out.WriteLine('added') } else { [Console]::Out.WriteLine('failed') }
}
