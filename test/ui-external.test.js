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
    assert.ok(main.includes('@fontsource/inter'), 'Inter fehlt');
    assert.ok(main.includes('@fontsource/jetbrains-mono'), 'JetBrains Mono fehlt');
  });
});
