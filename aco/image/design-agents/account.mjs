// The registered computer owns the account. Only the host derives a Router bearer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeUtil from "node:util";

// The control plane permits an eleven-minute queue for some text models.
// Use the caller's deadline for these POSTs, without fetch's shorter wait
// for response headers. Do not follow redirects or replay a billed request.
export const chatTimeout = 12 * 60 * 1000;
export function routerFetch(url, options) {
  if (!url.endsWith("/v1/chat/completions") || options.method !== "POST")
    return fetch(url, options);
  const { method, headers, signal, body } = options;
  return new Promise((resolve, reject) => {
    const request = NodeHttps.request(url, { method, headers, signal }, (response) => {
      const status = response.statusCode;
      if (
        status < 200 ||
        status === 204 ||
        status === 205 ||
        (status >= 300 && status < 400) ||
        status > 599
      ) {
        response.resume();
        reject(Error("Invalid PAC Router response"));
        return;
      }
      resolve(new Response(response, { status }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

export function endpoint(env) {
  const { PAC_SERVER_ID: id, PAC_RUNTIME_TOKEN: token, PAC_CONTROL_PLANE_URL: base } = env;
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !token || new URL(base).protocol !== "https:")
    throw Error("Not enrolled");
  return {
    base: new URL(base).origin + "/api/runtime/llm/" + id,
    token: NodeCrypto.createHmac("sha256", token)
      .update("pac-llm-v1:" + id)
      .digest("hex"),
  };
}

export function account() {
  return endpoint(NodeUtil.parseEnv(NodeFS.readFileSync("/etc/pac/runtime.env", "utf8")));
}
