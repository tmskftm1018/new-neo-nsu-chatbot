// Run after npm run build. Only generated documents and bundled sample responses.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { utils, write } from "cfb";

const build = (file) => fileURLToPath(new URL("../build/" + file, import.meta.url));
async function smokeServer(mode) {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const temp = await mkdtemp(join(tmpdir(), "new-neo-smoke-"));
  if (mode === "local") {
    const entry = { boardId:2, id:9, modified:"v1", title:"자료", posted:"2026-12-01", pinned:false, number:1 };
    await writeFile(join(temp,"nsu-notices.json"), JSON.stringify({listings:[{boardId:2,entries:[entry],total:1,pages:1}],details:{}}));
    await writeFile(join(temp,"nsu-body-index.json"), JSON.stringify({version:1,rows:{"2:9":{modified:"v1",text:"",image:true,ocr:"점자 대여 장비"}}}));
  }
  const proc = spawn(process.execPath, [build(mode + "-server.mjs")], {
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: temp,
      TMP: temp,
      APPDATA: temp,
      CONTEXTLENS_LOCAL_PROFILE: temp,
      CONTEXTLENS_LOCAL_PORT: String(port),
      CONTEXTLENS_WEB_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = once(proc, "exit");
  const signal = AbortSignal.timeout(15000);
  try {
    await Promise.race([
      once(proc.stdout, "data", { signal }).then(([msg]) => assert.ok(String(msg).includes(origin))),
      exit.then(() => {
        throw new Error("Stopped before ready");
      }),
    ]);
    const home = await fetch(origin + "/", { signal, redirect: "error" });
    assert.ok(home.ok && (await home.text()).includes("New Neo"));
    const cookie = home.headers.get("set-cookie").split(";")[0];
    const post = (action, args = [], auth = cookie) =>
      fetch(origin + "/api/" + action, {
        method: "POST",
        headers: { origin, cookie: auth, "content-type": "application/json" },
        body: JSON.stringify(args),
        signal,
        redirect: "error",
      });
    const call = async (action, ...args) => {
      const response = await post(action, args);
      const data = await response.json();
      assert.ok(response.ok && data.ok, action + " " + (data.message ?? response.status));
      return data.value;
    };
    assert.equal((await post("history", [], "")).ok, false);
    assert.deepEqual(await call("history"), []);
    assert.equal((await call("sample", "campus")).result.kind, "campus-info");
    const item = await call("sample", "notice");
    assert.equal(item.result.kind, "notice");
    assert.equal(await call("progress"), null);
    assert.equal((await call("history")).length, 2);
    await call("remove", item.id);
    assert.equal((await call("history")).length, 1);
    if (mode === "web") assert.equal((await post("settings")).status, 404);
    else {
      const [row] = await call("campus-status");
      assert.equal(row.indexedBodies,1);
      assert.equal(row.indexedImages,1);
      assert.equal(row.remainingImages,0);
      for (const task of ["images", "bodies"]) assert.equal((await call("refresh-campus",task))[0].indexedImages,1);
      console.log("local OK · public body index, OCR queue and incremental refresh");
    }
    console.log(mode + " OK · home, session isolation, 2 sample flows, progress, history");
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await exit;
  }
}
async function smokeWorker(type, files) {
  const cf = utils.cfb_new();
  for (const [path, xml] of Object.entries(files)) utils.cfb_add(cf, path, Buffer.from(xml));
  const input = Uint8Array.from(write(cf, { type: "buffer", fileType: "zip", compression: true }));
  const worker = new Worker(build("hangul-worker.mjs"), { workerData: { type, input } });
  try {
    const [result] = await once(worker, "message", { signal: AbortSignal.timeout(10000) });
    assert.equal(result.blocks[0]?.text, "신청 안내");
    console.log(type + " OK · bundled document worker");
  } finally {
    await worker.terminate();
  }
}
await smokeWorker("docx", {
  "word/document.xml":
    '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>신청 안내</w:t></w:r></w:p></w:body></w:document>',
});
await smokeWorker("xlsx", {
  "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="일정" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml":
    '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>신청 안내</t></is></c></row></sheetData></worksheet>',
});
await smokeServer("local");
await smokeServer("web");
