// Loaded before both the isolated cover process and its nested WASM worker.
// The caller supplies installed local training bytes, never a lang URL.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {syncBuiltinESMExports} from "node:module";
const blocked=()=>{throw Error("Offline cover observation only");};
globalThis.fetch=blocked;
http.get=blocked;http.request=blocked;https.get=blocked;https.request=blocked;
net.Socket.prototype.connect=blocked;
syncBuiltinESMExports();
