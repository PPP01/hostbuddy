// Wert der Option »Neue Gruppe …«; kann kein Gruppenname sein, weil Steuerzeichen verboten sind.
export const NEW_GROUP = '\u0000neu';

export function groupPayload(choice, newName) {
  return choice === NEW_GROUP ? { newGroup: newName.trim() } : { group: choice };
}
