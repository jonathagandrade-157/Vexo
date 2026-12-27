// Servidor descartável no lugar da API do Resend, só em loopback, para a
// suíte de navegador. Guarda em memória os e-mails "enviados" e os devolve
// em GET /__emails?to=<endereço>. Nenhum e-mail sai da máquina.
import { createServer } from "node:http";

const port = Number(process.env.RESEND_STUB_PORT ?? 3199);
const sent = [];

createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  if (request.method === "POST" && url.pathname === "/emails") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const email = JSON.parse(body || "{}");
      const to = Array.isArray(email.to) ? email.to : [email.to];
      sent.push({ to, subject: email.subject ?? "", text: email.text ?? "", html: email.html ?? "" });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: `stub-${sent.length}` }));
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/__emails") {
    const to = url.searchParams.get("to");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(sent.filter((email) => !to || email.to.includes(to))));
    return;
  }
  response.writeHead(404).end();
}).listen(port, "127.0.0.1");
