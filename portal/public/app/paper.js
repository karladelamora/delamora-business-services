// What every PDF made here shares: fonts, colors, wrapping and the logo's colored band.
const asset = async (path) => new Uint8Array(await (await fetch(path)).arrayBuffer());

export async function pdfTools(pdf) {
  const [{ rgb, fontkit }, ...files] = await Promise.all([
    import('/vendor/pdf.js'), asset('/fonts/pdf-inter-400.ttf'), asset('/fonts/pdf-inter-600.ttf'), asset('/fonts/pdf-jakarta-800.ttf'), asset('/img/logo-pdf.jpg'),
  ]);
  pdf.registerFontkit(fontkit);
  const [body, bold, head] = await Promise.all(files.slice(0, 3).map((f) => pdf.embedFont(f, { subset: false })));
  const pic = await pdf.embedJpg(files[3]);
  const hex = (s) => rgb(...[1, 3, 5].map((n) => parseInt(s.slice(n, n + 2), 16) / 255));
  const NAVY = hex('#0B2545'), TEXT = hex('#334155'), MUTED = hex('#5B6B80'), LINE = hex('#E2E8F0'), TINT = hex('#F0F8FD'), WHITE = hex('#FFFFFF');
  const covered = new Map();
  // Characters the fonts don't have would break the file, so they become '?'.
  const clean = (s, font) => {
    if (!covered.has(font)) covered.set(font, new Set(font.getCharacterSet()));
    const set = covered.get(font);
    return [...String(s).normalize('NFC')].map((c) => (set.has(c.codePointAt(0)) ? c : '?')).join('');
  };
  const text = (page, s, x, y, { font = body, size = 10, color = TEXT, right = false } = {}) => {
    const t = clean(s, font);
    page.drawText(t, { x: right ? x - font.widthOfTextAtSize(t, size) : x, y, font, size, color });
  };
  const wrap = (s, width, font = body, size = 10) => String(s).split('\n').flatMap((para) => {
    const out = []; let cur = '';
    for (let word of clean(para, font).split(' ')) {
      const fits = (t) => font.widthOfTextAtSize(t, size) <= width;
      if (fits(cur ? cur + ' ' + word : word)) { cur = cur ? cur + ' ' + word : word; continue; }
      if (cur) out.push(cur);
      while (!fits(word)) { let n = word.length - 1; while (n > 1 && !fits(word.slice(0, n))) n--; out.push(word.slice(0, n)); word = word.slice(n); }
      cur = word;
    }
    return [...out, cur];
  });
  const round = (page, x, y, w, h, r, color) => page.drawSvgPath(`M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`, { x, y: y + h, color });
  const capsules = (page, y, h) => {
    const W = page.getWidth(); let x = 0;
    for (const [part, color] of [[2, '#87CDE7'], [2.2, '#2FA5D5'], [1.4, '#F4772B'], [2.4, '#F8AF00'], [3, '#FDD34D']]) { const w = (part / 11) * W; page.drawRectangle({ x, y, width: w + 0.5, height: h, color: hex(color) }); x += w; }
  };
  return { body, bold, head, pic, hex, clean, text, wrap, round, capsules, NAVY, TEXT, MUTED, LINE, TINT, WHITE };
}
