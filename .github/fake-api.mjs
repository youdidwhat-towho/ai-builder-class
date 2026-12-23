// A stand-in for the Claude service, so the REAL Claude Code program can run in a throwaway home with no sign-in.
//
//   node fake-api.mjs <control.json> <log.jsonl>      prints its port
//
// control.json (read on every request, so a test can change it while a chat is open):
//   { "base": 30000, "perTurn": 5000, "say": "done" }
// What it answers:
//   DO:<base64 json {name,input}>:OD in the newest user message  -> that tool call once, then text
//   SAY:<base64 text>:YAS in the newest user message             -> that text
//   anything else                                                -> control.say
// The usage it reports is base + perTurn x (number of user prompts so far), so a chat fills up on schedule.
import http from "node:http";
import fs from "node:fs";
const [, , CTRL, LOG] = process.argv;
const b64 = (s) => Buffer.from(s, "base64").toString("utf8");
const control = () => { try { return JSON.parse(fs.readFileSync(CTRL, "utf8")); } catch { return {}; } };
const flat = (m) => (typeof m.content === "string" ? m.content : (m.content || []).map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? "[[RESULT]]" + JSON.stringify(b.content) : "")).join("\n"));
let n = 0;
http.createServer((q, r) => {
  let b = "";
  q.on("data", (d) => (b += d));
  q.on("end", () => {
    if (!q.url.startsWith("/v1/messages") || q.url.includes("count_tokens")) {
      r.writeHead(200, { "content-type": "application/json" });
      return r.end(JSON.stringify({ input_tokens: 1, data: [] }));
    }
    let j = {};
    try { j = JSON.parse(b); } catch { /* keep {} */ }
    const c = control();
    const msgs = j.messages || [];
    const sys = JSON.stringify(j.system || "");
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const last = lastUser ? flat(lastUser) : "";
    const main = (j.tools || []).length > 3;
    const compact = /summary of the conversation|create a detailed summary|<analysis>|CRITICAL: Respond with TEXT ONLY/i.test(last);
    const prompts = msgs.filter((m) => m.role === "user" && !flat(m).startsWith("[[RESULT]]")).length;
    if (c.errorAfterTool && last.includes("[[RESULT]]")) {
      r.writeHead(c.errorAfterTool, { "content-type": "application/json" });
      return r.end(JSON.stringify({ type: "error", error: { type: c.errorAfterTool === 429 ? "rate_limit_error" : "invalid_request_error", message: "made-up trouble" } }));
    }
    let blocks = [{ type: "text", text: c.say || "done" }], stop = "end_turn", kind = main ? "main" : "side";
    const ct = (j.tools || []).find((t) => /classif/i.test(t.name));
    if (compact) { kind = "compact"; blocks = [{ type: "text", text: "<summary>We worked on the tile page.</summary>" }]; }
    else if (ct) { kind = "classifier"; stop = "tool_use"; blocks = [{ type: "tool_use", id: "c" + n, name: ct.name, input: { thinking: "ok", shouldBlock: false, reason: "ok" } }]; }
    else if (main) {
      const does = [...last.matchAll(/DO:([A-Za-z0-9+\/=]+):OD/g)].map((m) => JSON.parse(b64(m[1])));
      const says = [...last.matchAll(/SAY:([A-Za-z0-9+\/=]+):YAS/g)].map((m) => b64(m[1]));
      if (does.length && !last.includes("[[RESULT]]")) {
        stop = "tool_use";
        blocks = does.map((x, i) => ({ type: "tool_use", id: `toolu_${Date.now()}_${n}_${i}`, name: x.name, input: x.input }));
      } else if (says.length) blocks = [{ type: "text", text: says.at(-1) }];
      else if (c.whenAsked && /SECOND BRAIN/.test(last)) blocks = [{ type: "text", text: c.whenAsked }];
    }
    const used = main || compact ? (c.fixed ?? (c.base ?? 20000) + (c.perTurn ?? 0) * prompts) : 500;
    n++;
    if (LOG) fs.appendFileSync(LOG, JSON.stringify({ n, kind, model: j.model, prompts, used, last: last.slice(-1500), sys: kind === "side" ? sys.slice(0, 160) : undefined, said: blocks.map((x) => x.text || x.name).join("|").slice(0, 200) }) + "\n");
    const usage = { input_tokens: 5, cache_read_input_tokens: used, cache_creation_input_tokens: 0, output_tokens: 20 };
    const msg = { id: "msg_" + Date.now() + n, type: "message", role: "assistant", model: j.model || "x", content: blocks, stop_reason: stop, stop_sequence: null, usage };
    if (!j.stream) { r.writeHead(200, { "content-type": "application/json" }); return r.end(JSON.stringify(msg)); }
    r.writeHead(200, { "content-type": "text/event-stream" });
    const e = (t, d) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    e("message_start", { message: { ...msg, content: [], stop_reason: null } });
    blocks.forEach((x, i) => {
      e("content_block_start", { index: i, content_block: x.type === "text" ? { type: "text", text: "" } : { ...x, input: {} } });
      e("content_block_delta", { index: i, delta: x.type === "text" ? { type: "text_delta", text: x.text } : { type: "input_json_delta", partial_json: JSON.stringify(x.input) } });
      e("content_block_stop", { index: i });
    });
    e("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
    e("message_stop", {});
    r.end();
  });
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
