import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function dateien(verzeichnis) {
  return fs.readdirSync(verzeichnis, { withFileTypes: true }).flatMap((eintrag) => {
    const pfad = path.join(verzeichnis, eintrag.name);
    return eintrag.isDirectory() ? dateien(pfad) : [pfad];
  });
}

describe('Oberfläche ohne fremde Server (#13)', () => {
  it('lädt nichts von fremden Servern', () => {
    const verboten = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs'];
    for (const datei of [...dateien('ui/src'), 'ui/index.html']) {
      const inhalt = fs.readFileSync(datei, 'utf8');
      for (const host of verboten) {
        assert.equal(inhalt.includes(host), false, `${datei} enthält ${host}`);
      }
    }
  });

  it('bindet die Schriften lokal ein', () => {
    const main = fs.readFileSync('ui/src/main.js', 'utf8');
    assert.ok(main.includes("import './lib/fonts.css';"), 'fonts.css fehlt in main.js');
    const fonts = fs.readFileSync('ui/src/lib/fonts.css', 'utf8');
    assert.ok(fonts.includes('@fontsource/inter/files/'), 'Inter fehlt');
    assert.ok(fonts.includes('@fontsource/jetbrains-mono/files/'), 'JetBrains Mono fehlt');
  });

  it('lädt nur die Untergruppen latin und latin-ext, jede mit unicode-range', () => {
    const fonts = fs.readFileSync('ui/src/lib/fonts.css', 'utf8');
    const regeln = fonts.match(/@font-face\s*{[^}]*}/g) ?? [];
    assert.equal(regeln.length, 12, 'Inter 400/500/600/700 und JetBrains Mono 400/500, je latin und latin-ext');
    for (const regel of regeln) {
      assert.match(regel, /files\/[a-z-]+-latin(-ext)?-\d00-normal\.woff2/, regel);
      assert.match(regel, /unicode-range:/, regel);
    }
  });
});
