# Windows Credential Manager helper for AgentHub launcher (PowerShell 5.1 / Windows).
# Generic credentials only. Used to snapshot/swap Antigravity's own OAuth entries
# (gemini:antigravity / gemini:antigravity-unified) and to store relay API keys.
# Secrets are never written to profiles.json or logs.

if (-not ('AgentHubCredStore' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentHubCredStore {
    private const uint CRED_TYPE_GENERIC = 1;
    private const uint CRED_PERSIST_LOCAL_MACHINE = 2;
    private const int ERROR_NOT_FOUND = 1168;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite([In] ref CREDENTIAL credential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern void CredFree(IntPtr buffer);

    public static bool Exists(string target) {
        IntPtr p;
        bool ok = CredRead(target, CRED_TYPE_GENERIC, 0, out p);
        if (ok) { CredFree(p); return true; }
        int err = Marshal.GetLastWin32Error();
        if (err == ERROR_NOT_FOUND) return false;
        throw new System.ComponentModel.Win32Exception(err, "CredRead failed for " + target);
    }

    public static byte[] Read(string target, out string userName, out string comment) {
        userName = null;
        comment = null;
        IntPtr p;
        if (!CredRead(target, CRED_TYPE_GENERIC, 0, out p)) {
            int err = Marshal.GetLastWin32Error();
            if (err == ERROR_NOT_FOUND) return null;
            throw new System.ComponentModel.Win32Exception(err, "CredRead failed for " + target);
        }
        try {
            CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            byte[] blob = new byte[c.CredentialBlobSize];
            if (c.CredentialBlobSize > 0 && c.CredentialBlob != IntPtr.Zero) {
                Marshal.Copy(c.CredentialBlob, blob, 0, blob.Length);
            }
            userName = c.UserName;
            comment = c.Comment;
            return blob;
        } finally {
            CredFree(p);
        }
    }

    public static void Write(string target, string userName, string comment, byte[] blob) {
        if (blob == null) blob = new byte[0];
        CREDENTIAL c = new CREDENTIAL();
        c.Flags = 0;
        c.Type = CRED_TYPE_GENERIC;
        c.TargetName = target;
        c.Comment = comment ?? "";
        c.UserName = userName ?? "";
        c.CredentialBlobSize = (uint)blob.Length;
        c.CredentialBlob = IntPtr.Zero;
        c.Persist = CRED_PERSIST_LOCAL_MACHINE;
        c.AttributeCount = 0;
        c.Attributes = IntPtr.Zero;
        c.TargetAlias = null;
        try {
            if (blob.Length > 0) {
                c.CredentialBlob = Marshal.AllocHGlobal(blob.Length);
                Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length);
            }
            if (!CredWrite(ref c, 0)) {
                int err = Marshal.GetLastWin32Error();
                throw new System.ComponentModel.Win32Exception(err, "CredWrite failed for " + target);
            }
        } finally {
            if (c.CredentialBlob != IntPtr.Zero) Marshal.FreeHGlobal(c.CredentialBlob);
        }
    }

    public static bool Remove(string target) {
        if (CredDelete(target, CRED_TYPE_GENERIC, 0)) return true;
        int err = Marshal.GetLastWin32Error();
        if (err == ERROR_NOT_FOUND) return false;
        throw new System.ComponentModel.Win32Exception(err, "CredDelete failed for " + target);
    }
}
'@
}

function Get-AgentHubCredential {
    param([Parameter(Mandatory=$true)][string]$Target)
    $u = $null; $c = $null
    $blob = [AgentHubCredStore]::Read($Target, [ref]$u, [ref]$c)
    if ($null -eq $blob) {
        return [pscustomobject]@{ Exists = $false; Target = $Target; UserName = $null; Comment = $null; Blob = $null; Size = 0 }
    }
    return [pscustomobject]@{ Exists = $true; Target = $Target; UserName = $u; Comment = $c; Blob = $blob; Size = $blob.Length }
}

function Test-AgentHubCredential {
    param([Parameter(Mandatory=$true)][string]$Target)
    return [AgentHubCredStore]::Exists($Target)
}

function Set-AgentHubCredential {
    param(
        [Parameter(Mandatory=$true)][string]$Target,
        [Parameter(Mandatory=$true)][byte[]]$Blob,
        [string]$UserName = 'antigravity',
        [string]$Comment = 'AgentHub snapshot'
    )
    [AgentHubCredStore]::Write($Target, $UserName, $Comment, $Blob)
}

function Set-AgentHubCredentialText {
    param(
        [Parameter(Mandatory=$true)][string]$Target,
        [Parameter(Mandatory=$true)][string]$Secret,
        [string]$UserName = 'agent-hub',
        [string]$Comment = 'AgentHub secret'
    )
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Secret)
    [AgentHubCredStore]::Write($Target, $UserName, $Comment, $bytes)
}

function Get-AgentHubCredentialText {
    param([Parameter(Mandatory=$true)][string]$Target)
    $u = $null; $c = $null
    $blob = [AgentHubCredStore]::Read($Target, [ref]$u, [ref]$c)
    if ($null -eq $blob) { return $null }
    return [System.Text.Encoding]::UTF8.GetString($blob)
}

function Remove-AgentHubCredential {
    param([Parameter(Mandatory=$true)][string]$Target)
    return [AgentHubCredStore]::Remove($Target)
}
