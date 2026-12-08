import { spawn } from "node:child_process";
import { join } from "node:path";
import { AppError } from "./providers.ts";
import type { SecretStore } from "./store.ts";

const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

function transform(value: string, operation: "Protect" | "Unprotect"): Promise<string> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$purpose = [Text.Encoding]::UTF8.GetBytes('ContextLens local settings v1')
$result = [Security.Cryptography.ProtectedData]::${operation}($data, $purpose, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Write([Convert]::ToBase64String($result))
`;
  const command = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const failure = () => reject(new AppError("Windows 암호화 저장소를 사용할 수 없어요."));
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(10_000),
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", chunk => chunks.push(chunk));
    child.on("error", failure);
    child.stdin.on("error", failure);
    child.on("close", code => {
      const result = Buffer.concat(chunks).toString("ascii").trim();
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) { failure(); return; }
      resolve(result);
    });
    child.stdin.end(value);
  });
}

export const windowsSecrets: SecretStore = {
  protect: value => transform(Buffer.from(value, "utf8").toString("base64"), "Protect"),
  async unprotect(value) { return Buffer.from(await transform(value, "Unprotect"), "base64").toString("utf8"); },
};
