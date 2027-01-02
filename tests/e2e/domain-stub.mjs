// Servidor descartável, só em loopback, no lugar do DNS do lojista e da API de domínios da Vercel na suíte de navegador.
// - GET  /dns?type=TXT|A|CNAME&name=<fqdn>      → { values: [...] }   (o que "o DNS" responde)
// - POST /__dns     { name, type, values }       → define a resposta do DNS
// - POST /__vercel  { mode, misconfigured, verified } → "ok" | "noauth" (401), estado de apontamento
// - POST /__reset                                → limpa tudo
// - DELETE /vercel/v9/projects/p/domains/<nome>       → remove o domínio "da Vercel"
// - GET  /__domains                              → domínios registrados "na Vercel" (com redirect)
// - /vercel/v10|v9|v6/...                        → o pedaço da API de domínios que lib/vercel/domains.ts usa
// Nada sai da máquina e nenhuma credencial real existe aqui.
import { createServer } from "node:http";

const port = Number(process.env.DOMAIN_STUB_PORT ?? 3198);
const CNAME = "cname.stub-vercel-dns.test.";
const IPV4 = "203.0.113.10";

let dns = new Map();
let settings = { mode: "ok", misconfigured: true, verified: true };
let domains = new Map();

const json = (response, status, body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const apexOf = (name) => name.split(".").slice(-2).join(".");

function readBody(request) {
  return new Promise((resolve) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => resolve(raw ? JSON.parse(raw) : {}));
  });
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const path = url.pathname;

  if (path === "/dns" && request.method === "GET") {
    const values = dns.get(`${url.searchParams.get("type")}:${(url.searchParams.get("name") ?? "").toLowerCase()}`) ?? [];
    return json(response, 200, { values });
  }
  if (path === "/__dns" && request.method === "POST") {
    const { name, type, values } = await readBody(request);
    dns.set(`${type}:${String(name).toLowerCase()}`, values ?? []);
    return json(response, 200, { ok: true });
  }
  if (path === "/__vercel" && request.method === "POST") {
    settings = { ...settings, ...(await readBody(request)) };
    return json(response, 200, settings);
  }
  if (path === "/__reset" && request.method === "POST") {
    dns = new Map();
    domains = new Map();
    settings = { mode: "ok", misconfigured: true, verified: true };
    return json(response, 200, { ok: true });
  }
  if (path === "/__domains" && request.method === "GET") return json(response, 200, Object.fromEntries(domains));

  const match = path.match(/^\/vercel\/(v\d+)\/(.*)$/);
  if (!match) return response.writeHead(404).end();
  if (settings.mode === "noauth") return json(response, 401, { error: { code: "forbidden", message: "Not authorized" } });
  const rest = match[2];

  const config = rest.match(/^domains\/([^/]+)\/config$/);
  if (config && request.method === "GET") {
    return json(response, 200, {
      misconfigured: settings.misconfigured,
      recommendedCNAME: [{ rank: 2, value: "outro.stub-vercel-dns.test." }, { rank: 1, value: CNAME }],
      recommendedIPv4: [{ rank: 1, value: [IPV4, "203.0.113.11"] }],
    });
  }
  if (/^projects\/[^/]+\/domains$/.test(rest) && request.method === "POST") {
    const { name, redirect } = await readBody(request);
    if (domains.has(name)) return json(response, 400, { error: { code: "domain_already_in_use" } });
    const info = { name, apexName: apexOf(name), projectId: "prj_stub", verified: settings.verified, ...(redirect ? { redirect } : {}) };
    domains.set(name, info);
    return json(response, 200, info);
  }
  const one = rest.match(/^projects\/[^/]+\/domains\/([^/]+)(\/verify)?$/);
  if (one) {
    const info = domains.get(decodeURIComponent(one[1]));
    if (!info) return json(response, 404, { error: { code: "not_found" } });
    if (request.method === "DELETE" && !one[2]) {
      domains.delete(decodeURIComponent(one[1]));
      return json(response, 200, {});
    }
    if (one[2]) info.verified = settings.verified;
    return json(response, 200, { ...info, verified: settings.verified });
  }
  return response.writeHead(404).end();
}).listen(port, "127.0.0.1");
