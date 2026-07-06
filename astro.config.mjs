// @ts-check
import { defineConfig } from 'astro/config';

// Fully static site: no adapter, no server-side code, no external requests.
// `npm run build` emits plain HTML/CSS/JS into dist/ that any static host
// (or `npm run preview`) can serve.
export default defineConfig({});
