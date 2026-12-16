import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mailCredentialService, mailCredentialSlot } from "../shared/mail-credential.ts";

type Method = "IMAP" | "SMTP";
const windows = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$r = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class PhaethonMailPassword {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Info {
    public int size;
    public IntPtr parent;
    [MarshalAs(UnmanagedType.LPWStr)] public string message;
    [MarshalAs(UnmanagedType.LPWStr)] public string caption;
    public IntPtr banner;
  }
  [DllImport("credui.dll",CharSet=CharSet.Unicode)]
  static extern int CredUIPromptForCredentials(ref Info info,string target,IntPtr unused,int status,StringBuilder user,int users,StringBuilder pass,int passes,ref bool save,int flags);
  public static string Prompt(string server,string user,string protocol,long hwnd) {
    var info = new Info { size=Marshal.SizeOf(typeof(Info)),parent=new IntPtr(hwnd),caption="Phaethon mail connection",
      message="Enter the app-specific password for "+user+" on "+protocol+" "+server+"." };
    var username=new StringBuilder(user,337);
    var password=new StringBuilder(257);
    bool save=false;
    try {
      int status=CredUIPromptForCredentials(ref info,server,IntPtr.Zero,0,username,username.Capacity,password,password.Capacity,ref save,0x40082);
      if(status==1223) return null;
      if(status!=0 || !String.Equals(username.ToString(),user,StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException();
      return password.ToString();
    } finally { for(int i=0;i<password.Length;i++) password[i]='\0'; }
  }
}
'@
$secret = [PhaethonMailPassword]::Prompt($r.server,$r.user,$r.method,[long]$r.owner)
if ($null -ne $secret) { [Console]::Write($secret) }
`;

const mac = `on run argv
  set promptText to "Enter the app-specific password for " & item 1 of argv & " on " & item 2 of argv & " " & item 3 of argv & "."
  try
    set response to display dialog promptText default answer "" with title "Phaethon mail connection" with hidden answer buttons {"Cancel", "Connect"} default button "Connect" cancel button "Cancel"
    return text returned of response
  on error number -128
    return ""
  end try
end run`;

function mailPromptProgram(): string | undefined {
  const program = process.platform === "win32"
    ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : process.platform === "darwin" ? "/usr/bin/osascript"
      : process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) ? "/usr/bin/zenity" : undefined;
  return program && fs.existsSync(program) ? program : undefined;
}

export function mailPromptAvailable(): boolean { return Boolean(mailPromptProgram()); }

let pending = false;
export async function askMailCredential(user: string, server: string, method: Method, ticket: string, owner?: Buffer): Promise<boolean> {
  const program = mailPromptProgram();
  if (!program || pending || typeof user !== "string" || user.length > 200 || !/^[^\s\x00-\x1f]+$/.test(user) ||
    !/^[a-z0-9.-]{1,150}$/.test(server) || (method !== "IMAP" && method !== "SMTP") || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket))
    throw new Error("The secure mail credential prompt is unavailable.");
  pending = true;
  try {
    const args = process.platform === "win32"
      ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(windows, "utf16le").toString("base64")]
      : process.platform === "darwin" ? ["-e", mac, "--", user, method, server]
        : ["--password", "--title", `Phaethon ${method} app password · ${user} · ${server}`];
    const secret = await new Promise<string | null>((resolve, reject) => {
      const child = execFile(program, args, { timeout: 120_000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => {
        if (error) {
          if (process.platform === "linux" && error.code === 1) { resolve(null); return; }
          reject(new Error("The secure prompt couldn’t finish. Choose the account again or check whether the desktop helper is available."));
        } else resolve((process.platform === "win32" ? stdout : stdout.replace(/\r?\n$/, "")) || null);
      });
      child.stdin?.on("error", () => {});
      if (process.platform === "win32") {
        const hwnd = owner?.length === 8 ? owner.readBigUInt64LE() : owner?.length === 4 ? BigInt(owner.readUInt32LE()) : 0n;
        child.stdin?.end(JSON.stringify({ user, server, method, owner: hwnd.toString() }));
      } else child.stdin?.end();
    });
    if (!secret) return false;
    if (secret.length > 256 || /[\x00-\x1f\x7f]/.test(secret)) throw new Error("Use a provider-issued app password with up to 256 printable characters.");
    try {
      const { Entry } = await import("@napi-rs/keyring");
      const slot = new Entry(mailCredentialService, mailCredentialSlot);
      slot.setPassword(JSON.stringify({ ticket, secret }));
      // The core consumes the entry immediately. Expire it if that process exited during the prompt.
      setTimeout(() => {
        try { if (JSON.parse(slot.getPassword() ?? "null")?.ticket === ticket) slot.deletePassword(); }
        catch { /* The next request clears any stale entry before opening a prompt. */ }
      }, 120_000).unref();
    } catch { throw new Error("The system keychain couldn’t receive this app password."); }
    return true;
  } finally { pending = false; }
}
