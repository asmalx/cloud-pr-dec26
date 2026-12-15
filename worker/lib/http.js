export const json = (body, status = 200) => Response.json(body, { status });
export const deny = (status, error) => json({ error }, status);
export const unauthorized = () => new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Basic" } });
export const emails = list => (Array.isArray(list) ? list : []).map(e => String(e).trim().toLowerCase()).filter(Boolean);

const sameString = (a, b) => { // constant-time for equal lengths
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
// Technical user (Cloud Integration communication user analogue). Fails closed if the secrets are missing.
export const basicAuth = (req, env) =>
  Boolean(env.IFLOW_USER && env.IFLOW_PASS) &&
  sameString(req.headers.get("Authorization") ?? "", "Basic " + btoa(`${env.IFLOW_USER}:${env.IFLOW_PASS}`));
