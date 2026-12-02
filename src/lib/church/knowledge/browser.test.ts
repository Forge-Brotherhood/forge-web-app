import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchLike } from "@/lib/church/reader/fetcher";
import { publicFetch } from "@/lib/church/reader/publicFetch";
import { browserRenderer } from "./browser";

// The browser guard (church-knowledge-phase1-plan.md §8): a church page whose scripts reach for a cloud
// metadata address, private addresses and this machine, directly and through a redirect, gets none of
// them, while its own data still draws. Needs the installed Chrome; skipped without it.

const PAGE = `<!doctype html><html><body><main id="m">Loading</main><img src="http://192.168.1.1/x.png">
<script>
  const tries = ["http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://localhost:3000/", "http://church.example/to-loopback"];
  Promise.all(tries.map((u) => fetch(u).then(() => "got " + u, () => "refused " + u))).then((r) => {
    try { new WebSocket("ws://10.0.0.2/"); } catch {}
    return fetch("/data.json").then((x) => x.json()).then((d) => { document.getElementById("m").textContent = d.text + " | " + r.join(" | "); });
  });
</script></body></html>`;

test("the browser reaches only public addresses, through the guard", async (t) => {
  const asked: string[] = [];
  const own: FetchLike = async (url, init) => {
    asked.push(url);
    if (url === "http://church.example/") return new Response(PAGE, { headers: { "content-type": "text/html" } });
    if (url === "http://church.example/data.json") return Response.json({ text: "Sunday worship at 10am" });
    if (url === "http://church.example/to-loopback") return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
    return publicFetch(url, init); // every other address goes through the real guard
  };
  // Nothing may reach the network: the guard refuses before Node's fetch is ever called.
  const realFetch = globalThis.fetch;
  const network: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    network.push(String(input));
    throw new Error("network");
  }) as typeof fetch;
  const r = browserRenderer(own);
  try {
    let got;
    try {
      got = await r.render("http://church.example/");
    } catch {
      got = null;
    }
    if (!got && !asked.length) return t.skip("no local Chrome");
    assert.ok(got);
    assert.match(got.html, /Sunday worship at 10am/);
    for (const u of ["http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://localhost:3000/", "http://church.example/to-loopback"]) assert.match(got.html, new RegExp(`refused ${u.replace(/[./]/g, "\\$&")}`));
    // Each address reached the guard and was refused there (not merely blocked by the browser).
    for (const u of ["http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://localhost:3000/", "http://127.0.0.1/secret"]) assert.ok(asked.includes(u), u);
    assert.ok(!asked.some((u) => u.includes("192.168.1.1")), "images are not loaded");
    assert.deepEqual(network, []);
  } finally {
    await r.close();
    globalThis.fetch = realFetch;
  }
});
