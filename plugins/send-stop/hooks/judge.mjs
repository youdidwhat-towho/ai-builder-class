// The judging half of the send stop, on its own thread, so a judgement that
// hangs can be cut off and refused instead of being waited out and let through.
import { parentPort, workerData } from "node:worker_threads";

const { decide } = await import("../lib/rules.mjs");
parentPort.postMessage(await decide(workerData.payload, undefined, { kit: workerData.kit }));
