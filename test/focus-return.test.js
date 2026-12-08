import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickFocusReturn, rememberFocusReturn, takeFocusReturn } from '../ui/src/lib/focusReturn.js';
import { createOpenings } from '../ui/src/lib/openings.js';

const body = { isConnected: true };
const el = (extra = {}) => ({ isConnected: true, ...extra });

describe('pickFocusReturn (#16, R9)', () => {
  it('nimmt das zuvor fokussierte Element, solange es im DOM steht', () => {
    const previous = el();
    assert.equal(pickFocusReturn([previous, el()], body), previous);
  });

  it('fällt auf den nächsten Kandidaten zurück, wenn der Fokus auf body lag', () => {
    const row = el();
    assert.equal(pickFocusReturn([body, row], body), row);
    assert.equal(pickFocusReturn([null, row], body), row);
  });

  it('überspringt Elemente, die nicht mehr im DOM stehen, und solche im Kontextmenü', () => {
    const gone = el({ isConnected: false });
    const inMenu = el({ closest: (sel) => (sel === '[data-context-menu]' ? {} : null) });
    const heading = el();
    assert.equal(pickFocusReturn([gone, inMenu, heading], body), heading);
  });

  it('ohne brauchbaren Kandidaten null', () => {
    assert.equal(pickFocusReturn([null, body, el({ isConnected: false })], body), null);
  });

  it('das gemerkte Element wird genau einmal herausgegeben', () => {
    const row = el();
    rememberFocusReturn(row);
    assert.equal(takeFocusReturn(), row);
    assert.equal(takeFocusReturn(), null);
  });
});

describe('createOpenings (#16, R10)', () => {
  it('nummeriert fortlaufend; nur die aktuelle Öffnung ist aktuell', () => {
    const o = createOpenings();
    const first = o.open();
    assert.equal(o.isCurrent(first), true);
    o.close();
    assert.equal(o.isCurrent(first), false);
    const second = o.open();
    assert.notEqual(second, first);
    // Ein spätes »fertig« der ersten Öffnung schließt die zweite nicht.
    assert.equal(o.isCurrent(first), false);
    assert.equal(o.isCurrent(second), true);
  });

  it('eine neue Öffnung ohne Schließen macht die vorige ungültig; unbekannte Nummern zählen nicht', () => {
    const o = createOpenings();
    const a = o.open();
    const b = o.open();
    assert.equal(o.isCurrent(a), false);
    assert.equal(o.isCurrent(b), true);
    assert.equal(o.isCurrent(undefined), false);
    o.close();
    assert.equal(o.isCurrent(0), false);
  });
});
