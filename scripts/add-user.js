// Create a user, or change an existing user's password:
//   npm run add-user -- <username>
// Asks for the password without echoing it. (Piped input works too, for
// scripts: the first line of stdin is the password.)
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setUserPassword } from '../src/auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'));
const username = process.argv[2];
if (!username) {
  console.error('Usage: npm run add-user -- <username>');
  process.exit(1);
}

let password;
if (process.stdin.isTTY) {
  password = await askHidden('Password: ');
  if ((await askHidden('Again: ')) !== password) {
    console.error('Passwords did not match.');
    process.exit(1);
  }
} else {
  password = await firstLine();
}

try {
  const { created, username: name } = await setUserPassword(dataDir, username, password);
  console.log(created ? `Created user "${name}".` : `Changed the password for "${name}" and logged out their sessions.`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write('\n');
          return resolve(value);
        }
        if (ch === '\u0003') {
          stdout.write('\n');
          process.exit(130);
        }
        value = ch === '\u007f' || ch === '\b' ? Array.from(value).slice(0, -1).join('') : value + ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function firstLine() {
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    rl.close();
    return line;
  }
  return '';
}
