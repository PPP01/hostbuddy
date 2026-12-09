// Eigener Symbolsatz: Linien-Symbole im 24er-Raster, 1,75 px Strich, runde Enden (Stil wird in Icon.svelte gesetzt).
// Das Symbol »settings« stammt von Lucide (ISC), siehe ui/THIRD_PARTY_NOTICES.md.

const p = (d) => ({ tag: 'path', attrs: { d } });
const rect = (x, y, width, height, rx) => ({ tag: 'rect', attrs: { x, y, width, height, rx } });
const circle = (cx, cy, r) => ({ tag: 'circle', attrs: { cx, cy, r } });

const FOLDER = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';

export const ICONS = {
  host: [rect(3, 4, 18, 7, 2), rect(3, 13, 18, 7, 2)],
  // Blitz: Kennzeichen »Einhängen bei Zugriff« (#15), neben dem Anker (login).
  onAccess: [p('M13 2 4 14h7l-1 8 9-12h-7z')],
  smb: [rect(3, 4, 18, 12, 2), p('M8 20h8M12 16v4')],
  folder: [p(FOLDER)],
  favorite: [p('M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z')],
  pinned: [p('M6 4h12v16l-6-4-6 4z')],
  // »Nicht gemerkt«: Stern aus »favorite« mit Schrägstrich; der Umriss setzt dort aus, wo der Strich ihn kreuzt.
  // Offene Linienzüge, daher nie füllen (fill="none"), auch wenn das Menü den gewählten Eintrag füllt.
  unmark: [
    'M10.4 6.7L12 3.5l2.6 5.3 5.9.9-3.6 3.5',
    'M14.5 18.2L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l2.2-.3',
    'M4 4l16 16',
  ].map((d) => ({ tag: 'path', attrs: { d, fill: 'none' } })),
  mount: [p('M12 4v10M8 10l4 4 4-4M4 19h16')],
  unmount: [p('M12 5l7 8H5z'), p('M5 18h14')],
  login: [p('M12 3v7'), p('M6.5 7a8 8 0 1 0 11 0')],
  code: [p('M8 8l-4 4 4 4M16 8l4 4-4 4')],
  files: [p(FOLDER)],
  remote: [p('M7 7h11l-3-3M17 17H6l3 3')],
  terminal: [rect(3, 4, 18, 16, 2), p('M7 9l3 3-3 3M12 15h5')],
  password: [circle(8, 15, 4), p('M11 12l8-8M16 7l2 2')],
  search: [circle(11, 11, 6), p('M20 20l-4.5-4.5')],
  recent: [circle(12, 12, 8), p('M12 8v4l3 2')],
  reload: [p('M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5')],
  settings: [
    p('M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z'),
    circle(12, 12, 3),
  ],
  add: [p('M12 5v14M5 12h14')],
  more: [circle(5, 12, 1), circle(12, 12, 1), circle(19, 12, 1)],
  overview: [rect(4, 4, 7, 7, 1.5), rect(13, 4, 7, 7, 1.5), rect(4, 13, 7, 7, 1.5), rect(13, 13, 7, 7, 1.5)],
  back: [p('M15 6l-6 6 6 6')],
  close: [p('M6 6l12 12M18 6L6 18')],
  chevronDown: [p('M7 10l5 5 5-5')],
  chevronRight: [p('M10 7l5 5-5 5')],
  // Pfeil nach rechts für »Öffnen« (Kombi, Kachel des SMB-Servers).
  forward: [p('M5 12h14M13 6l6 6-6 6')],
  error: [circle(12, 12, 9), p('M12 7v6M12 16.5v.01')],
  // Info-Knopf: blendet Hinweistexte ein und aus.
  info: [circle(12, 12, 9), p('M12 11v5.5M12 7.5v.01')],
  // Stift: Gruppen sortieren (Bearbeiten-Modus einschalten).
  edit: [p('M4 20h4L19 9l-4-4L4 16z'), p('M13.5 6.5l4 4')],
  drag: [circle(9, 6, 1), circle(15, 6, 1), circle(9, 12, 1), circle(15, 12, 1), circle(9, 18, 1), circle(15, 18, 1)],
  // Logo in der Kopfzeile (Kombi): zwei schmalere Einschübe als »host«.
  logo: [rect(4, 5, 16, 6, 1.5), rect(4, 13, 16, 6, 1.5)],
};
