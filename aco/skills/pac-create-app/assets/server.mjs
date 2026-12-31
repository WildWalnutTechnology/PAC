import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

const page = NodeFS.readFileSync(new URL("./index.html", import.meta.url));
const host = process.argv.includes("--container") ? "0.0.0.0" : "127.0.0.1";
const server = NodeHttp.createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return response.writeHead(405, { Allow: "GET, HEAD" }).end();
  }
  if (request.url.split("?")[0] !== "/") return response.writeHead(404).end();
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Referrer-Policy": "no-referrer",
  });
  response.end(page);
});

server.listen(Number(process.env.PORT ?? 8080), host, () => {
  console.log(`http://${host}:${server.address().port}/`);
});
