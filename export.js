// Diagram export: standalone SVG file, or PDF through the browser's print
// pipeline (pick "Save as PDF" in the dialog). Printing keeps the output
// vector and needs no extra library.

let exportId = 0;

/** Render `code` to a standalone SVG string with explicit pixel size. */
async function renderStandalone(mermaid, code) {
  const id = 'mermaid-export-' + ++exportId;
  try {
    const { svg } = await mermaid.render(id, code);
    // Parse as HTML: labels may hold HTML like <br> that strict XML rejects.
    const doc = new DOMParser().parseFromString(svg, 'text/html');
    const root = doc.querySelector('svg');
    if (!root) throw new Error('Renderer produced no SVG');
    // HTML parsing keeps xmlns as a plain attribute; XMLSerializer also emits
    // the namespace declaration, so leaving it in yields "xmlns redefined".
    root.removeAttribute('xmlns');
    const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const width = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(root.getAttribute('width')) || 800;
    const height = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(root.getAttribute('height')) || 600;
    // Mermaid emits width="100%" + max-width, which collapses outside a page.
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    root.style.removeProperty('max-width');
    const text = new XMLSerializer().serializeToString(root);
    return { svg: text, width, height };
  } finally {
    const orphan = document.getElementById(id);
    if (orphan) orphan.remove();
    const wrapper = document.getElementById('d' + id);
    if (wrapper) wrapper.remove();
  }
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function exportSvg(mermaid, code, baseName) {
  const { svg } = await renderStandalone(mermaid, code);
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n' + svg;
  download(new Blob([body], { type: 'image/svg+xml' }), baseName + '.svg');
}

/**
 * mode 'page': scale the diagram onto one A4 page, orientation from aspect.
 * mode 'fit':  page sized exactly to the diagram, no margins.
 */
export async function exportPdf(mermaid, code, baseName, mode) {
  const { svg, width, height } = await renderStandalone(mermaid, code);

  let pageCss;
  let svgCss;
  // The browser draws its optional headers/footers (title, URL, date, page
  // number — the "Headers and footers" print option) inside the page margin,
  // so both modes keep a margin big enough to hold them.
  const margin = 48; // px ≈ 12.7mm
  if (mode === 'fit') {
    const pad = 16;
    const w = width + (pad + margin) * 2;
    const h = height + (pad + margin) * 2;
    pageCss = `size: ${w}px ${h}px; margin: ${margin}px;`;
    svgCss = `display:block; margin:${pad}px; width:${width}px; height:${height}px;`;
  } else {
    const landscape = width > height;
    pageCss = `size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: ${margin}px;`;
    // 100vw/vh inside print = printable area; keep aspect, never overflow.
    svgCss = 'display:block; margin:auto; width:100%; height:100%; max-width:100vw; max-height:100vh;';
  }

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(baseName)}</title>
<style>
  @page { ${pageCss} }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { ${mode === 'fit' ? '' : 'height: 100vh; display: flex; align-items: center; justify-content: center;'} }
  svg { ${svgCss} }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
</style></head><body>${svg}</body></html>`;

  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0; visibility:hidden;';
  document.body.appendChild(frame);
  const fdoc = frame.contentDocument;
  fdoc.open();
  fdoc.write(html);
  fdoc.close();

  // Fit mode keeps native size; page mode needs preserveAspectRatio to scale.
  const fsvg = fdoc.querySelector('svg');
  if (fsvg && mode !== 'fit') {
    fsvg.removeAttribute('width');
    fsvg.removeAttribute('height');
    fsvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }

  await new Promise((r) => setTimeout(r, 50));
  const win = frame.contentWindow;
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup, { once: true });
  win.focus();
  win.print();
  // Some browsers block in print(); others return immediately without afterprint.
  setTimeout(() => { if (frame.isConnected) frame.remove(); }, 60000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
