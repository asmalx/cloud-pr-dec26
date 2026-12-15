// node --import ./worker/test-support.mjs: resolves the Workers runtime module "cloudflare:workers" to a stub.
import { registerHooks } from "node:module";
const stub = "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
registerHooks({
  resolve: (specifier, context, next) => specifier === "cloudflare:workers"
    ? { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true }
    : next(specifier, context),
});
