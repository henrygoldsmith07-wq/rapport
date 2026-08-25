// Verifies next.config.ts emits the production security-header set. Runs as a
// CI step so a refactor that drops headers fails the pipeline, not an audit.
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

const failures = [];
for (const header of REQUIRED_HEADERS) {
  if (!source.includes(`"${header}"`) && !source.includes(`'${header}'`)) failures.push(`Missing security header: ${header}`);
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
