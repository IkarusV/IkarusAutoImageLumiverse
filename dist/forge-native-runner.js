// @bun
// src/forge-native-runner.ts
var CHUNK_CHARS = 512 * 1024;
var jobs = new Map;
var nextJob = 0;
var MODEL_KEYS = ["sd_model_checkpoint", "sd_vae", "forge_additional_modules", "forge_preset"];
function baseUrl(value) {
  const url = String(value ?? "").trim().replace(/\/+$/, "");
  if (!url)
    throw new Error("Forge preset has no backend URL");
  return url;
}
function apiUrl(base, path) {
  const root = base.endsWith("/sdapi/v1") ? base : `${base}/sdapi/v1`;
  return `${root}${path}`;
}
async function jsonRequest(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok)
    throw new Error(`Forge request failed (${response.status}): ${text.slice(0, 400)}`);
  if (!text.trim())
    return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
async function runForge(payload) {
  const base = baseUrl(payload.baseUrl);
  const body = payload.body;
  const patch = payload.patch && typeof payload.patch === "object" ? payload.patch : {};
  const wanted = String(payload.wanted ?? "").trim();
  const modelTimeoutMs = Math.max(15000, Number(payload.modelTimeoutMs) || 180000);
  const snapshotOptions = await jsonRequest(apiUrl(base, "/options"));
  const snapshot = {};
  for (const key of MODEL_KEYS)
    if (key in snapshotOptions)
      snapshot[key] = snapshotOptions[key];
  const postOptions = async (value) => {
    if (!Object.keys(value).length)
      return;
    await jsonRequest(apiUrl(base, "/options"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value)
    });
  };
  try {
    if (Object.keys(patch).length) {
      const changingModel = Boolean(wanted) && String(snapshot.sd_model_checkpoint ?? "") !== wanted;
      const needs = changingModel || patch.sd_vae !== undefined && patch.sd_vae !== snapshot.sd_vae || patch.forge_preset !== undefined && patch.forge_preset !== snapshot.forge_preset || patch.forge_additional_modules !== undefined && JSON.stringify(patch.forge_additional_modules) !== JSON.stringify(snapshot.forge_additional_modules);
      if (needs)
        await postOptions(patch);
    }
    if (wanted) {
      const started = Date.now();
      let last = "";
      while (Date.now() - started < modelTimeoutMs) {
        const options = await jsonRequest(apiUrl(base, "/options"));
        last = String(options.sd_model_checkpoint ?? "");
        if (last === wanted || last && (last.includes(wanted) || wanted.includes(last)))
          break;
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
      if (Date.now() - started >= modelTimeoutMs) {
        throw new Error(`Model did not load within ${Math.round(modelTimeoutMs / 1000)}s: asked for "${wanted}", server reports "${last}"`);
      }
    }
    const response = await jsonRequest(apiUrl(base, "/txt2img"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const image = Array.isArray(response?.images) ? response.images[0] : undefined;
    if (typeof image !== "string" || !image) {
      throw new Error(`Forge returned no image: ${JSON.stringify(response).slice(0, 300)}`);
    }
    return { base64: image, applied: patch };
  } finally {
    if (wanted && Object.keys(snapshot).length)
      await postOptions(snapshot);
  }
}
function newJobId() {
  nextJob = (nextJob + 1) % 1e6;
  return `ikarus-forge-${Date.now().toString(36)}-${nextJob.toString(36)}`;
}
function start() {
  return {
    async call(payload) {
      const message = payload && typeof payload === "object" ? payload : {};
      if (message.op === "start") {
        const id = newJobId();
        const job = { state: "running", startedAt: Date.now() };
        jobs.set(id, job);
        runForge(message).then((result) => {
          const image = typeof result.base64 === "string" ? result.base64 : "";
          const applied = result.applied && typeof result.applied === "object" ? result.applied : {};
          job.image = image;
          job.applied = applied;
          job.offset = 0;
          job.state = "done";
        }).catch((error) => {
          job.state = "error";
          job.error = String(error?.message ?? error);
        });
        return { jobId: id };
      }
      if (message.op === "status") {
        const id = String(message.jobId ?? "");
        const job = jobs.get(id);
        if (!job)
          return { state: "error", error: "Forge job not found" };
        if (job.state === "error") {
          jobs.delete(id);
          return { state: "error", error: job.error ?? "Forge generation failed" };
        }
        if (job.state === "done") {
          const image = job.image ?? "";
          const offset = job.offset ?? 0;
          const end = Math.min(image.length, offset + CHUNK_CHARS);
          const after = image.slice(offset, end);
          job.offset = end;
          const chunk = { index: offset, total: image.length, data: after, done: end >= image.length };
          if (chunk.done)
            jobs.delete(id);
          return { state: "done", done: true, chunk, applied: job.applied ?? {} };
        }
        return { state: "running" };
      }
      if (message.op === "cancel") {
        jobs.delete(String(message.jobId ?? ""));
        return { state: "cancelled" };
      }
      throw new Error("Unknown Forge runner operation");
    },
    stop() {
      jobs.clear();
    }
  };
}
export {
  start as default
};
