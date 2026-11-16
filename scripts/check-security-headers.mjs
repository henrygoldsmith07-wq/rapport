// Verifies next.config.ts returns the production security-header set from its
// headers() function. Runs as a CI step so a refactor that drops a header from
// the returned array fails the pipeline, not an audit.
//
// The previous version grepped the whole file for each header name, so a dead
// constant left behind after `headers()` was emptied still passed. Reading the
// returned block is stronger than a raw substring check while staying runnable
// on the CI's plain Node without a TypeScript loader. A live response check
// belongs in e2e and is not attempted here.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const configPath = path.join(root, 'next.config.ts');
if (!existsSync(configPath)) {
  console.error('next.config.ts missing');
  process.exit(1);
}
const source = readFileSync(configPath, 'utf8');

const REQUIRED_HEADERS = [
  'Content-Security-Policy',
  'Referrer-Policy',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Permissions-Policy',
];

const REQUIRED_CSP_DIRECTIVES = ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'self'"];

const headerFunction = source.match(/headers\(\)\s*\{([\s\S]*?)\n\s*\},/);
if (!headerFunction) {
  console.error('next.config.ts has no headers() function returning a rule set');
  process.exit(1);
}
const returned = headerFunction[1];

const failures = [];
for (const header of REQUIRED_HEADERS) {
  if (!new RegExp(`\\{\\s*key:\\s*["']${header}["']`).test(returned)) {
    failures.push(`headers() does not return: ${header}`);
  }
}
for (const directive of REQUIRED_CSP_DIRECTIVES) {
  if (!source.includes(directive)) failures.push(`CSP missing directive: ${directive}`);
}
if (/poweredByHeader:\s*true/.test(source)) failures.push('X-Powered-By must stay disabled');

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('Security headers OK:', REQUIRED_HEADERS.join(', '));
