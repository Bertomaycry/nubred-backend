import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Local-only extraction trace. No-op unless NUBRED_EVAL=1 and eval/writer.js exists.
 * The writer is gitignored and is not part of a deploy.
 * @param {object} payload
 */
export async function recordEvalCall(payload) {
  if (process.env.NUBRED_EVAL !== "1") return;
  const url = pathToFileURL(join(process.cwd(), "eval", "writer.js")).href;
  try {
    const mod = await import(url);
    mod.recordCall(payload);
  } catch (err) {
    const missing =
      err?.code === "ERR_MODULE_NOT_FOUND" ||
      /cannot find module|eval[\\/]writer/i.test(err?.message ?? "");
    if (!missing) console.warn("Eval log skipped:", err.message);
  }
}
