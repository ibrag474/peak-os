function fallbackCopy(code) {
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(range);
  try {
    const copied = document.execCommand('copy');
    if (copied) selection.removeAllRanges();
    return copied;
  } catch {
    return false;
  }
}

function highlightJson(code, source) {
  try {
    JSON.parse(source);
  } catch {
    return;
  }
  let offset = 0;
  const fragments = document.createDocumentFragment();
  for (const match of source.matchAll(/"[^"\n]+"(?=\s*:)/g)) {
    fragments.append(source.slice(offset, match.index));
    const key = document.createElement('span');
    key.className = 'json-key';
    key.textContent = match[0];
    fragments.append(key);
    offset = match.index + match[0].length;
  }
  fragments.append(source.slice(offset));
  code.replaceChildren(fragments);
}

for (const code of document.querySelectorAll('pre > code')) {
  const pre = code.parentElement;
  const source = code.textContent;
  highlightJson(code, source);
  const example = document.createElement('div');
  example.className = 'example';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy code';
  button.setAttribute('aria-live', 'polite');
  let reset;
  button.addEventListener('click', async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(source.trim());
      copied = true;
    } catch {
      copied = fallbackCopy(code);
    }
    button.textContent = copied ? 'Copied' : 'Press Ctrl+C';
    clearTimeout(reset);
    reset = setTimeout(() => {
      button.textContent = 'Copy code';
    }, 1800);
  });
  pre.before(example);
  example.append(pre, button);
}
