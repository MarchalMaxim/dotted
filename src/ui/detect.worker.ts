import { detectBlanks } from '../detect/index.ts';

addEventListener('message', e => {
  const { id, page, texts } = e.data;
  let blanks = null;
  try { blanks = detectBlanks(page, texts); } catch { /* the page then simply has no suggestions */ }
  postMessage({ id, blanks });
});
