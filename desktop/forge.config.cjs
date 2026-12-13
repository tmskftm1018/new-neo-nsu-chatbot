const { version } = require("./package.json");
const { updateDesktopShortcut } = require("./update-desktop-shortcut.cjs");

const thumbprint = process.env.CONTEXTLENS_SIGN_CERT_SHA1?.replace(/\s/g, "");
const certificateStore = process.env.CONTEXTLENS_SIGN_STORE ?? "CurrentUser";
if (thumbprint !== undefined && !/^[a-f0-9]{40}$/i.test(thumbprint)) throw new Error("CONTEXTLENS_SIGN_CERT_SHA1 must be a 40-digit certificate thumbprint.");
if (thumbprint && !["CurrentUser", "LocalMachine"].includes(certificateStore)) throw new Error("CONTEXTLENS_SIGN_STORE must be CurrentUser or LocalMachine.");

const certificateArgs = thumbprint ? ["/sha1", thumbprint, ...(certificateStore === "LocalMachine" ? ["/sm"] : [])] : [];
const timestampServer = "http://timestamp.digicert.com";
const windowsSign = thumbprint ? { automaticallySelectCertificate: false, hashes: ["sha256"], signWithParams: certificateArgs, timestampServer } : undefined;
const setupSignature = thumbprint ? [...certificateArgs, "/fd", "sha256", "/tr", timestampServer, "/td", "sha256"].join(" ") : undefined;

module.exports = {
  buildIdentifier: version,
  packagerConfig: {
    asar: windowsSign ? { unpack: "**/*.{exe,dll,node}" } : true,
    ...(windowsSign && { windowsSign }),
    ...(process.env.CONTEXTLENS_ELECTRON_ZIP_DIR && { electronZipDir: process.env.CONTEXTLENS_ELECTRON_ZIP_DIR }),
    ignore: [/^\/src(?:\/|$)/, /^\/out(?:\/|$)/, /^\/test(?:\/|$)/, /^\/\./, /^\/build\/local-server\.mjs$/,
      /^\/(?:build\.mjs|update-desktop-shortcut\.cjs|vite\.config\.ts|tsconfig\.json|BUILD_PROMPT\.md)$/],
  },
  makers: [{ name: "@electron-forge/maker-squirrel", config: { name: "ContextLens", setupExe: "ContextLens-Setup-x64.exe", ...(setupSignature && { signWithParams: setupSignature }) } }],
  hooks: {
    postMake(_forgeConfig, results) {
      if (results.some(result => result.platform === "win32" && result.arch === "x64")) {
        try { updateDesktopShortcut(version); }
        catch (error) { console.warn("Desktop shortcut could not be updated:", error.message); }
      }
      return results;
    },
  },
};
