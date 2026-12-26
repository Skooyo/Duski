// Copies an SVG on screen as a PNG, for a paste into chat, mail or a document.

const MAX_PX = 8000;
let font: Promise<string> | undefined;

export async function copySvg(svg: SVGSVGElement, background: string, color: string): Promise<void> {
  const box = svg.viewBox.baseVal;
  const w = box?.width || svg.getBoundingClientRect().width;
  const h = box?.height || svg.getBoundingClientRect().height;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width', String(w));
  copy.setAttribute('height', String(h));
  copy.style.color = color; // for currentColor
  copy.style.maxWidth = 'none';
  let text = new XMLSerializer().serializeToString(copy);
  if (text.includes('Virgil')) {
    // An SVG shown as an image cannot use the page's fonts, so it carries its own.
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = `@font-face{font-family:Virgil;src:url(data:font/woff2;base64,${await (font ??= window.duski.invoke<string>('image:font'))})}`;
    copy.prepend(style);
    text = new XMLSerializer().serializeToString(copy);
  }
  await copyImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`, background, 16);
}

export async function copyImage(src: string, background: string, pad = 0): Promise<void> {
  const img = new Image();
  img.src = src;
  // In the document: its color scheme decides between the light and the dark colors inside a drawing.
  img.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none';
  document.body.append(img);
  try {
    await img.decode();
    await new Promise((r) => setTimeout(r, 100)); // decode() does not wait for a font inside the SVG
    const [w, h] = [img.naturalWidth + pad * 2, img.naturalHeight + pad * 2];
    const scale = Math.min(2, MAX_PX / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, pad * scale, pad * scale, img.naturalWidth * scale, img.naturalHeight * scale);
    await window.duski.invoke('image:copy', canvas.toDataURL('image/png'));
  } finally {
    img.remove();
  }
}

/** Runs a copy from a button and says the result on the button. */
export function copyFrom(button: HTMLButtonElement, copy: () => Promise<void>): void {
  const label = button.textContent!;
  if (button.disabled) return;
  button.disabled = true;
  copy()
    .then(
      () => (button.textContent = 'Copied'),
      (err) => (console.error('Could not copy the image:', err), (button.textContent = 'Could not copy')),
    )
    .finally(() => setTimeout(() => ((button.textContent = label), (button.disabled = false)), 1500));
}
