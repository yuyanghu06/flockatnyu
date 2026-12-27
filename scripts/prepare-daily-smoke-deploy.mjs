import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const inputs = [
  'Dockerfile',
  'railway.json',
  'run.mjs',
  'web.mjs',
  'integrations.mjs',
  'services.mjs',
];

// The job uses Node's built-ins only. No checkout, environment files, evidence,
// provider responses or generated artifacts belong in its image.
export async function prepareDailySmokeDeployment() {
  const root = new URL('../deployment/daily-smoke/', import.meta.url);
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid smoke test directory.');
  const directory = await mkdtemp(join(tmpdir(), 'flock-daily-smoke-'));
  try {
    for (const file of inputs) {
      const source = new URL(file, root);
      if (!(await lstat(source)).isFile()) throw new Error('Invalid smoke test input.');
      await writeFile(join(directory, file), await readFile(source), { flag: 'wx' });
    }
    return { directory, files: inputs };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await prepareDailySmokeDeployment()));
}
