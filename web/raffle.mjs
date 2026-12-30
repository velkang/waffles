// Loads the raffle script with the site's own code and public settings.
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const saved = new Map();
globalThis.localStorage ??= {
  getItem: (name) => saved.get(name) ?? null,
  setItem: (name, value) => saved.set(name, value),
};
const server = await createServer({
  root: fileURLToPath(new URL(".", import.meta.url)),
  configFile: false,
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const script = fileURLToPath(
    new URL("../jobs/scripts/raffle.ts", import.meta.url),
  );
  const { main } = await server.ssrLoadModule(`/@fs${script}`);
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
  process.exitCode = 1;
} finally {
  await server.close();
}
