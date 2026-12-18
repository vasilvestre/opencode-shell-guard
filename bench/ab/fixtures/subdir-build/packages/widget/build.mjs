import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const version = readFileSync('VERSION', 'utf8').trim();
mkdirSync('dist', { recursive: true });
writeFileSync('dist/result.txt', `widget-${version}\n`);
