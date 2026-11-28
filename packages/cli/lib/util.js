export function die(msg) { console.error(msg); process.exit(1); }

/** Parse `--name value` and `--flag` arguments; the first bare word is the command. */
export function parseArgs(argv) {
  const args = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith("--")) {
      const [k, inline] = x.slice(2).split(/=(.*)/s);
      if (inline !== undefined) args[k] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) args[k] = argv[++i];
      else args[k] = true;
    } else rest.push(x);
  }
  return { command: rest[0], args };
}

/** A call to the console with the publish token; the JSON answer, or exit with its error. */
export async function request(url, { method = "GET", token, json, body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(json ? { "content-type": "application/json" } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    });
  } catch (e) { die(`Couldn't reach ${new URL(url).origin}: ${e.message}`); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) die(`${data.error || "Not signed in"}. Run \`sleeksky login\` to sign in again.`);
  if (!res.ok) die(`${method} ${new URL(url).pathname}: ${data.error || `HTTP ${res.status}`}`);
  return data;
}
