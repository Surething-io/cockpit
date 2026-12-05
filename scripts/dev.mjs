// `npm run dev` entry. Sets the dev env in-process instead of with a
// `COCKPIT_ENV=dev node …` prefix: npm runs scripts through cmd.exe on Windows,
// which does not understand that syntax. Same pattern as bin/cockpit-dev.mjs.
// It must run before server.mjs is evaluated — server.mjs and next.config.mjs
// read COCKPIT_ENV at module load — hence the dynamic import.
process.env.COCKPIT_ENV = 'dev';
await import('../server.mjs');
