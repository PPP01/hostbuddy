// Fortlaufende Nummer je Öffnung eines Dialogs (#16): Ein verspätetes »fertig« einer früheren Öffnung (z. B. ein
// Speichern, das nach Abbrechen und erneutem Öffnen für einen anderen Eintrag eintrifft) schließt nur den Dialog
// derselben Öffnung.
export function createOpenings() {
  let counter = 0;
  let current = 0;
  return {
    // Neue Öffnung: liefert ihre Nummer.
    open() {
      current = ++counter;
      return current;
    },
    // Die aktuelle Öffnung ist beendet.
    close() {
      current = 0;
    },
    // Gehört die Nummer zur gerade offenen Öffnung?
    isCurrent(no) {
      return current !== 0 && no === current;
    }
  };
}
