// A stand-in for the Claude service, so the real Claude Code program runs with no sign-in.
//   node stand-in.mjs <plan.json> <log.jsonl>     prints its port
// plan.json: { "calls": [{ "name": "PowerShell", "input": {...} }, ...] }
// It asks for one tool call at a time, in order, and writes down what comes back and when.
import http from "node:http";
import fs from "node:fs";
const [, , PLAN, LOG] = process.argv;
const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + "\n");
const textOf = (c) => (typeof c === "string" ? c : (c || []).map((b) => b.text ?? (b.type === "tool_result" ? textOf(b.content) : "")).join("\n"));
http
  .createServer((q, r) => {
    let b = "";
    q.on("data", (d) => (b += d));
    q.on("end", () => {
      if (!q.url.startsWith("/v1/messages") || q.url.includes("count_tokens")) {
        r.writeHead(200, { "content-type": "application/json" });
        return r.end(JSON.stringify({ input_tokens: 1, data: [] }));
      }
      const at = Date.now();
      let j = {};
      try {
        j = JSON.parse(b);
      } catch {}
      const main = (j.tools || []).length > 3;
      const { calls } = JSON.parse(fs.readFileSync(PLAN, "utf8"));
      const results = (j.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((x) => x.type === "tool_result");
      const lastUser = [...(j.messages || [])].reverse().find((m) => m.role === "user");
      let blocks = [{ type: "text", text: "done" }];
      let stop = "end_turn";
      if (main) {
        log({ at, n: results.length, tools: j.tools.map((t) => t.name), got: results.length ? textOf(results.at(-1).content) : null, error: results.at(-1)?.is_error || false, seen: lastUser ? textOf(lastUser.content) : "" });
        const next = calls[results.length];
        if (next) {
          stop = "tool_use";
          blocks = [{ type: "tool_use", id: `toolu_${Date.now()}_${results.length}`, name: next.name, input: next.input }];
        }
      }
      const usage = { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 20 };
      const msg = { id: "msg_" + Date.now(), type: "message", role: "assistant", model: j.model || "x", content: blocks, stop_reason: stop, stop_sequence: null, usage };
      if (!j.stream) {
        r.writeHead(200, { "content-type": "application/json" });
        return r.end(JSON.stringify(msg));
      }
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
      if (main) log({ answered: Date.now(), n: results.length });
    });
  })
  .listen(0, "127.0.0.1", function () {
    console.log(this.address().port);
  });
