// Claude's side of the inbox: encrypts #meal / #labs / #weight blocks for the app.
//
//   npx vite-node tools/inbox-send.ts <clone of health-data> <file with the blocks>
//
// Writes inbox/<time>-<random>.enc into the clone and prints its path; commit and push it.
// Needs only inbox/key.json's public key, never the passphrase.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { INBOX_KEY_PATH, sealInbox, type InboxKeyFile } from '../src/lib/inbox';
import { parsePaste } from '../src/lib/paste';

const [repoDir, blocksFile] = process.argv.slice(2);
if (!repoDir || !blocksFile) {
  console.error('Usage: npx vite-node tools/inbox-send.ts <health-data dir> <blocks file>');
  process.exit(2);
}

const text = readFileSync(blocksFile, 'utf8');
const parsed = parsePaste(text);
if (parsed.errors.length) {
  console.error(parsed.errors.join('\n'));
  process.exit(1);
}

const keyFile = JSON.parse(readFileSync(join(repoDir, INBOX_KEY_PATH), 'utf8')) as InboxKeyFile;
const sentAt = Date.now();
const stamp = new Date(sentAt).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const rand = Math.random().toString(36).slice(2, 8);
const path = `inbox/${stamp}-${rand}.enc`;
mkdirSync(join(repoDir, 'inbox'), { recursive: true });
writeFileSync(join(repoDir, path), await sealInbox(keyFile.publicJwk, { v: 1, sentAt, text }, path));
console.log(
  `${path}: ${parsed.meals.length} meals, ${parsed.labs.length} labs, ${parsed.weights.length} weigh-ins, ${parsed.removals.length} removals`
);
